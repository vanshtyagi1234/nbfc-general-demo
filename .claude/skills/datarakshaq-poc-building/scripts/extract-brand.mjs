#!/usr/bin/env node
// Collects a client's brand from their public website, for a POC that looks like it.
//
//   node .claude/skills/datarakshaq-poc-building/scripts/extract-brand.mjs <website-url> --slug <slug>
//        [--logo <url of the logo you picked>] [--favicon <url>]
//
// Without --logo: prints candidates (logo images, colours by frequency, fonts,
// theme-color) as JSON for you to choose from. Look at them before choosing; the
// most frequent colour is often a neutral or a link blue, not the brand.
// With --logo / --favicon: downloads them to assets/<slug>/ (logo.<ext>, favicon.<ext>)
// so the POC serves its own copy (the org's logoUrl must be a stable public https URL).
//
// Reads only the home page and the stylesheets it links (same site, max 8, 1.5 MB each).

import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, extname } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs, repoRoot } from "./lib/api.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const root = repoRoot(here)
const args = parseArgs(process.argv.slice(2))
const site = args._[0]
if (!site || !/^https?:\/\//.test(site)) {
  console.error("Usage: extract-brand.mjs <https://client-site> --slug <slug> [--logo <url>] [--favicon <url>]")
  process.exit(2)
}
const UA = "Mozilla/5.0 (compatible; poc-brand-capture/1.0)"
const MAX_BYTES = 1_500_000

async function fetchText(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" })
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`)
  const text = await res.text()
  return { text: text.slice(0, MAX_BYTES), finalUrl: res.url }
}

function abs(href, base) {
  try { return new URL(href, base).toString() } catch { return null }
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, "i"))
  return m ? m[1] : null
}

const NEUTRAL = (hex) => {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16)
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  return max - min < 24 // greys, black, white
}

function normaliseHex(h) {
  h = h.toLowerCase()
  if (h.length === 4) h = "#" + h[1] + h[1] + h[2] + h[2] + h[3] + h[3]
  return h.length === 7 ? h.toUpperCase() : null
}

function rgbToHex(r, g, b) {
  return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Number(v))).toString(16).padStart(2, "0")).join("").toUpperCase()
}

async function download(url, slug, base) {
  const res = await fetch(url, { headers: { "User-Agent": UA } })
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`)
  const type = res.headers.get("content-type") || ""
  let ext = extname(new URL(url).pathname).toLowerCase()
  if (![".png", ".svg", ".jpg", ".jpeg", ".webp", ".ico", ".gif"].includes(ext)) {
    ext = type.includes("svg") ? ".svg" : type.includes("png") ? ".png" : type.includes("jpeg") ? ".jpg" : type.includes("webp") ? ".webp" : type.includes("icon") ? ".ico" : ".png"
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (ext === ".svg" && /<script|on\w+\s*=/i.test(buf.toString("utf8"))) {
    throw new Error("The SVG carries script or event handlers; pick a PNG instead.")
  }
  const rel = `assets/${slug}/${base}${ext}`
  mkdirSync(join(root, "assets", slug), { recursive: true })
  writeFileSync(join(root, rel), buf)
  return rel
}

async function main() {
  if (args.logo || args.favicon) {
    if (!args.slug) { console.error("--slug is required to save files"); process.exit(2) }
    const out = {}
    if (args.logo) out.logoPath = await download(args.logo, args.slug, "logo")
    if (args.favicon) out.faviconPath = await download(args.favicon, args.slug, "favicon")
    console.log(JSON.stringify(out, null, 2))
    return
  }

  const { text: html, finalUrl } = await fetchText(site)
  const origin = new URL(finalUrl).origin
  const tags = html.match(/<(img|link|meta)\b[^>]*>/gi) || []

  const logos = []
  const icons = []
  let themeColor = null
  let siteName = null
  for (const t of tags) {
    const lower = t.toLowerCase()
    if (lower.startsWith("<img")) {
      const src = attr(t, "src") || attr(t, "data-src")
      const hint = `${attr(t, "alt") || ""} ${attr(t, "class") || ""} ${attr(t, "id") || ""} ${src || ""}`.toLowerCase()
      if (src && /logo|brand/.test(hint)) logos.push({ url: abs(src, finalUrl), alt: attr(t, "alt") })
    } else if (lower.startsWith("<link")) {
      const rel = (attr(t, "rel") || "").toLowerCase()
      if (/icon/.test(rel)) icons.push({ rel, url: abs(attr(t, "href"), finalUrl), sizes: attr(t, "sizes") })
    } else if (lower.startsWith("<meta")) {
      const name = (attr(t, "name") || attr(t, "property") || "").toLowerCase()
      if (name === "theme-color") themeColor = attr(t, "content")
      if (name === "og:image") logos.push({ url: abs(attr(t, "content"), finalUrl), alt: "og:image (often a banner, not the logo)" })
      if (name === "og:site_name") siteName = attr(t, "content")
    }
  }

  // Inline <style> plus same-site stylesheets.
  let css = (html.match(/<style[^>]*>[\s\S]*?<\/style>/gi) || []).join("\n")
  const sheets = tags
    .filter((t) => /^<link/i.test(t) && /stylesheet/i.test(attr(t, "rel") || ""))
    .map((t) => abs(attr(t, "href"), finalUrl))
    .filter(Boolean)
  const fontCss = sheets.filter((u) => /fonts\.googleapis\.com/.test(u))
  for (const url of sheets.filter((u) => u.startsWith(origin)).slice(0, 8)) {
    try { css += "\n" + (await fetchText(url)).text } catch { /* a missing sheet is not fatal */ }
  }
  const styleAttrs = (html.match(/style\s*=\s*"[^"]*"/gi) || []).join("\n")
  const all = css + "\n" + styleAttrs

  const counts = new Map()
  for (const m of all.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)) {
    const h = normaliseHex(m[0]); if (h) counts.set(h, (counts.get(h) || 0) + 1)
  }
  for (const m of all.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)) {
    const h = rgbToHex(m[1], m[2], m[3]); counts.set(h, (counts.get(h) || 0) + 1)
  }
  const cssVars = [...all.matchAll(/--([\w-]*(?:primary|secondary|brand|accent|theme|main)[\w-]*)\s*:\s*([^;}{]+)/gi)]
    .slice(0, 30).map((m) => ({ name: "--" + m[1], value: m[2].trim() }))
  const colours = [...counts.entries()].sort((a, b) => b[1] - a[1])
  const fonts = [...new Set([...all.matchAll(/font-family\s*:\s*([^;}{]+)/gi)].map((m) => m[1].trim().replace(/!important/, "").trim()))].slice(0, 10)

  console.log(JSON.stringify({
    site: finalUrl,
    siteName,
    themeColor,
    logoCandidates: logos.filter((l) => l.url).slice(0, 10),
    iconCandidates: icons.filter((i) => i.url).slice(0, 6),
    brandCssVariables: cssVars,
    colours: {
      brandLike: colours.filter(([h]) => !NEUTRAL(h)).slice(0, 12).map(([hex, n]) => ({ hex, uses: n })),
      neutrals: colours.filter(([h]) => NEUTRAL(h)).slice(0, 6).map(([hex, n]) => ({ hex, uses: n })),
    },
    fonts,
    googleFontsCss: fontCss,
  }, null, 2))
}

main().catch((err) => { console.error("FAILED: " + err.message); process.exit(1) })
