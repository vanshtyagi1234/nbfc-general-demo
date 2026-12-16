#!/usr/bin/env node
// Checks a provisioned POC against the live API the way the page will use it.
//
//   node .claude/skills/datarakshaq-poc-building/scripts/poc-verify.mjs \
//        --spec pocs/<slug>/poc.json [--env staging|piivacy|local] [--origin <page origin>]
//        [--page-url <deployed page URL>] [--write-checks]
//
// Default checks are read-only or sign-in only (no consent is recorded):
//   cors        the API answers the page's Origin on the sign-in route
//   profiles    every profile opens by code from the page's origin, with purposes
//   cookies     the cookie banner config is published
//   otp         each demo principal signs in with OTP 123456 (then signs out)
//   operator    each operator signs in with OTP 123456
//   page        --page-url answers 200 and loads pocs/<slug>/config.js
// --write-checks adds one anonymous consent on the first anonymous profile and
// links it to the first demo principal (the Pending → Linked journey). It leaves
// that consent in the org, so run it before a rehearsal, not right before a demo.
//
// Exit 0 when every check passed; 1 otherwise. Each failure says what fixes it.

import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { ENVIRONMENTS, parseArgs, readJson, readJsonIfExists, repoRoot, createClient, ApiError } from "./lib/api.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const root = repoRoot(here)
const args = parseArgs(process.argv.slice(2))
if (!args.spec) { console.error("Usage: poc-verify.mjs --spec pocs/<slug>/poc.json [--env staging|piivacy|local]"); process.exit(2) }

const spec = readJson(resolve(root, args.spec))
const envName = args.env || spec.environment || "staging"
const env = ENVIRONMENTS[envName]
const state = readJsonIfExists(join(root, "pocs", spec.slug, "state.json"), {})[envName]
if (!state?.orgId) { console.error(`No ${envName} state for ${spec.slug}; run poc-provision.mjs first.`); process.exit(1) }
const orgId = state.orgId
const origin = args.origin || env.pageOrigins[0]
const OTP = "123456"

const results = []
const pass = (name, detail = "") => { results.push({ ok: true, name }); console.log(`PASS  ${name}${detail ? "  " + detail : ""}`) }
const fail = (name, detail, fix) => { results.push({ ok: false, name }); console.log(`FAIL  ${name}  ${detail}${fix ? "\n      fix: " + fix : ""}`) }

const api = createClient(env.api, { origin })

async function checkCors() {
  const res = await fetch(env.api + "/auth/otp/send", {
    method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
  })
  const allowed = res.headers.get("access-control-allow-origin")
  if (allowed === origin || allowed === "*") pass("cors", `${origin} may call sign-in`)
  else fail("cors", `sign-in does not allow ${origin} (got ${allowed || "no header"})`,
    `add ${origin} to ALLOWED_ORIGINS in the ${envName} API server's environment (server change; ask the platform owner, never SSH yourself)`)
}

async function checkProfiles() {
  for (const pr of spec.profiles) {
    const code = state.profiles?.[pr.key]?.code
    if (!code) { fail(`profile ${pr.key}`, "no code in state", "run poc-provision.mjs --only profiles"); continue }
    try {
      const res = await api.get(`/consent-profiles/${orgId}/by-code/${code}`)
      const d = res.body.data || {}
      const purposes = d.purposes || d.purposeCodes || []
      if (purposes.length >= pr.purposes.length) pass(`profile ${pr.key}`, `${code}: ${purposes.length} purposes`)
      else fail(`profile ${pr.key}`, `${code} lists ${purposes.length} of ${pr.purposes.length} purposes`,
        "a purpose is unpublished or the profile names an archived version; republish the profile")
    } catch (err) {
      fail(`profile ${pr.key}`, err.message,
        err.status === 403 ? `the org's Allowed Origins lacks ${origin}; re-run --only settings` : "check the profile is published")
    }
  }
}

async function checkCookies() {
  if (spec.cookieBanner === false) return
  try {
    await api.get(`/public/${orgId}/cookies/banner.json`)
    pass("cookies", "banner published")
  } catch (err) {
    fail("cookies", err.message, "re-run poc-provision.mjs --only cookieBanner")
  }
}

async function signIn(phone) {
  const send = await api.post("/auth/otp/send", { orgId, phone })
  const requestId = send.body.data?.requestId
  const verify = await api.post("/auth/otp/verify", { requestId, otp: OTP }, { expect: [200, 201, 400, 401] })
  return verify.body
}

async function checkOtp() {
  for (const p of spec.principals || []) {
    try {
      const body = await signIn(p.phone)
      const d = body.data || {}
      if (body.success && (d.token || d.recordSelectionRequired)) {
        pass(`otp ${p.phone}`, d.recordSelectionRequired ? "shared number: record picker shown" : `principal ${d.principalId}`)
        if (d.token) await api.post("/auth/principal/logout", {}, { expect: [200, 204], headers: { Authorization: `Bearer ${d.token}` } }).catch(() => {})
      } else {
        fail(`otp ${p.phone}`, body.error || "code refused",
          `either ${p.phone} is not a principal of ${orgId} (re-run --only principals), or the ${envName} API does not accept the demo code for this org: ` +
          `add ${orgId} to DEMO_OTP_ORG_ALLOWLIST in its environment and restart it (server change; ask the platform owner)`)
      }
    } catch (err) {
      fail(`otp ${p.phone}`, err.message, err.status === 429 ? "rate-limited; wait a minute" : "")
    }
  }
}

async function checkOperators() {
  for (const op of spec.operators || []) {
    try {
      const send = await api.post("/assisted-operators/otp/send", { orgId, phone: op.phone })
      const requestId = send.body.data?.requestId
      const v = await api.post("/assisted-operators/otp/verify", { orgId, phone: op.phone, requestId, otp: OTP }, { expect: [200, 201, 400, 401, 403] })
      if (v.body.success) pass(`operator ${op.phone}`, v.body.data?.mfaRequired ? "MFA asked" : "signed in")
      else fail(`operator ${op.phone}`, v.body.error || "refused",
        `operator auth mode must be mobile_otp (--only settings), the operator active (--only operators), and ${orgId} in DEMO_OTP_ORG_ALLOWLIST`)
    } catch (err) {
      fail(`operator ${op.phone}`, err.message, "")
    }
  }
}

async function checkPendingAndLink() {
  const pr = spec.profiles.find((p) => p.allowAnonymous)
  const person = (spec.principals || [])[0]
  if (!pr || !person) return
  const code = state.profiles[pr.key].code
  try {
    const grant = await api.post("/consent/pending/grant", {
      orgId, profileCode: code, noticeVersion: spec.notice.version,
      purposes: pr.purposes.map((purposeCode) => ({ purposeCode, granted: true })),
      // The consent screen's "I am 18 or older" tick (a self-declaration the
      // anonymous rail requires); this check stands in for that person.
      adultDeclaration: true,
    })
    const sessionId = grant.body.data?.sessionId
    pass("pending grant", `session ${sessionId}`)
    const body = await signIn(person.phone)
    const token = body.data?.token
    if (!token) { fail("pending link", "could not sign in to link", ""); return }
    await api.post("/consent/pending/link", { orgId, sessionId }, { headers: { Authorization: `Bearer ${token}` } })
    pass("pending link", `linked to ${person.phone}`)
    await api.post("/auth/principal/logout", {}, { expect: [200, 204], headers: { Authorization: `Bearer ${token}` } }).catch(() => {})
  } catch (err) {
    fail("pending grant/link", err.message, err instanceof ApiError && err.status === 403
      ? "anonymous consent off or origin not allowed; re-run --only settings" : "")
  }
}

async function checkPage() {
  if (!args["page-url"]) return
  try {
    const res = await fetch(args["page-url"], { redirect: "follow" })
    const html = await res.text()
    if (res.ok && html.includes(`pocs/${spec.slug}/config.js`)) pass("page", `${args["page-url"]} is live`)
    else fail("page", `HTTP ${res.status}${res.ok ? ", but it does not load pocs/" + spec.slug + "/config.js" : ""}`,
      "Pages publishes from main only and takes 1-2 minutes after the merge; re-check, then look at the GitLab pages job")
  } catch (err) {
    fail("page", err.message, "the host does not resolve or answer; check DNS / the Pages custom domain")
  }
}

console.log(`Verifying ${spec.slug} on ${envName}, org ${orgId}, as origin ${origin}\n`)
await checkCors()
await checkProfiles()
await checkCookies()
await checkOtp()
await checkOperators()
if (args["write-checks"]) await checkPendingAndLink()
await checkPage()

const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
