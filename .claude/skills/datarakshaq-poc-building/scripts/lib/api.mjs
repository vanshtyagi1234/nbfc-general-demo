// Shared helpers for the POC scripts: environments, a small JSON HTTP client,
// spec/state file handling and the rules the platform derives on its own
// (profile code from name).
//
// Node 18+ (global fetch). No dependencies.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { randomBytes } from "node:crypto"

// Each deployment the skill can provision on. `pageOrigins` are the origins the
// POC page is served from; they go into the org's Allowed Origins and are the
// Origin the preflight sends.
export const ENVIRONMENTS = {
  staging: {
    api: "https://api.staging.datarakshaq.com/api/v1",
    consentUi: "https://consent.staging.datarakshaq.com",
    admin: "https://admin.staging.datarakshaq.com",
    platform: "https://platform.staging.datarakshaq.com",
    // GitLab Pages (e-sahamati/nbfc-demo) is the live deployment:
    // quicklend.staging.datarakshaq.com is its custom domain, the gitlab.io host
    // its default one. GitHub Pages (vanshtyagi1234.github.io) is a mirror.
    pageOrigins: [
      "https://quicklend.staging.datarakshaq.com",
      "https://nbfc-demo-8ada4c.gitlab.io",
      "https://staging.datarakshaq.com",
      "https://vanshtyagi1234.github.io",
      "http://localhost:8000",
    ],
  },
  // piivacy.in: a separate DataRakshaq deployment. Its API allows the
  // quicklend.piivacy.in origin (the same GitLab Pages project as quicklend.staging).
  // Use only when the user chooses it for a POC (rule 2 in SKILL.md).
  piivacy: {
    api: "https://api.piivacy.in/api/v1",
    consentUi: "https://consent.piivacy.in",
    admin: "https://admin.piivacy.in",
    platform: "https://platform.piivacy.in",
    pageOrigins: [
      "https://quicklend.piivacy.in",
      "https://quicklend.staging.datarakshaq.com",
      "https://nbfc-demo-8ada4c.gitlab.io",
      "https://vanshtyagi1234.github.io",
      "http://localhost:8000",
    ],
  },
  local: {
    api: "http://localhost:4000/api/v1",
    consentUi: "http://localhost:3000",
    admin: "http://localhost:3001",
    platform: "http://localhost:3002",
    pageOrigins: ["http://localhost:8000"],
  },
}

export function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith("--")) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith("--")) args[key] = true
      else { args[key] = next; i++ }
    } else args._.push(a)
  }
  return args
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"))
}

export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n")
}

export function readJsonIfExists(path, fallback) {
  return existsSync(path) ? readJson(path) : fallback
}

// The repo root is four levels above scripts/: <root>/.claude/skills/<skill>/scripts
export function repoRoot(scriptDir) {
  return resolve(scriptDir, "..", "..", "..", "..")
}

// Same rule as packages/shared/src/utils/consent-profile-name.ts in e-sahamati:
// the platform builds a profile's code from its English name.
export function profileCodeFromName(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

// Owner password meeting platformOrgCreateSchema: upper, lower, digit, special, >= 8.
export function generatePassword() {
  const body = randomBytes(12).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, 14)
  return `Poc-${body}9a!`
}

// First array of objects found in a response body: the list routes answer in
// several shapes (data: [...], data: { org: [...] }, data: { items: [...] }).
export function findList(body, preferredKeys = []) {
  const data = body && typeof body === "object" && "data" in body ? body.data : body
  if (Array.isArray(data)) return data
  if (data && typeof data === "object") {
    for (const k of preferredKeys) if (Array.isArray(data[k])) return data[k]
    for (const v of Object.values(data)) if (Array.isArray(v)) return v
  }
  return []
}

export class ApiError extends Error {
  constructor(method, path, status, body) {
    const detail = body && (body.error || body.message) ? `: ${body.error || body.message}` : ""
    super(`${method} ${path} -> ${status}${detail}`)
    this.status = status
    this.body = body
  }
}

// Minimal client. `origin` is sent as the Origin header when given (the
// browser-embed routes check it against the org's Allowed Origins).
export function createClient(apiBase, { token = null, origin = null, log = () => {} } = {}) {
  let bearer = token
  const writes = []

  async function request(method, path, body, { expect = [200, 201], headers = {} } = {}) {
    // Platform write limiter: 25 writes / minute. Stay under it.
    if (method !== "GET") {
      const now = Date.now()
      while (writes.length && now - writes[0] > 60_000) writes.shift()
      if (writes.length >= 22) {
        const wait = 60_000 - (now - writes[0]) + 500
        log(`  (pausing ${Math.ceil(wait / 1000)}s for the write rate limit)`)
        await new Promise((r) => setTimeout(r, wait))
      }
      writes.push(Date.now())
    }
    const h = { Accept: "application/json", ...headers }
    if (body !== undefined) h["Content-Type"] = "application/json"
    if (bearer) h.Authorization = `Bearer ${bearer}`
    if (origin) h.Origin = origin
    const res = await fetch(apiBase + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    let parsed
    try { parsed = text ? JSON.parse(text) : {} } catch { parsed = { raw: text.slice(0, 500) } }
    if (!expect.includes(res.status)) throw new ApiError(method, path, res.status, parsed)
    return { status: res.status, body: parsed, headers: res.headers }
  }

  return {
    request,
    get: (p, o) => request("GET", p, undefined, o),
    post: (p, b, o) => request("POST", p, b ?? {}, o),
    put: (p, b, o) => request("PUT", p, b ?? {}, o),
    patch: (p, b, o) => request("PATCH", p, b ?? {}, o),
    setToken: (t) => { bearer = t },
  }
}

export function requireEnv(name, hint) {
  const v = process.env[name]
  if (!v) {
    console.error(`Missing ${name}. ${hint}`)
    process.exit(2)
  }
  return v
}
