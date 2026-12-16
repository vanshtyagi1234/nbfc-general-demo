#!/usr/bin/env node
// Provision a DataRakshaq POC organisation from its spec, over the HTTP API only.
//
//   node .claude/skills/datarakshaq-poc-building/scripts/poc-provision.mjs \
//        --spec pocs/<slug>/poc.json [--env staging|piivacy|local] [--dry-run] [--only <step,...>]
//
// Credentials are never read from a file. The platform admin's come from the
// environment of THIS command only (the skill asks the user for them each run):
//   POC_PLATFORM_EMAIL, POC_PLATFORM_PASSWORD, and POC_PLATFORM_TOTP (a current
//   6-digit code) if that account has TOTP enrolled.
// The org owner's password is generated on first run and kept in
// .poc-secrets/<env>-<slug>.json (gitignored) so a re-run can sign in as owner.
//
// Re-runnable: every created id is written to pocs/<slug>/state.json under the
// environment, after each step. A re-run skips what exists and carries on.
// Writes pocs/<slug>/config.js for the page at the end.

import { dirname, join, resolve } from "node:path"
import { mkdirSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  ENVIRONMENTS, parseArgs, readJson, writeJson, readJsonIfExists, repoRoot,
  profileCodeFromName, generatePassword, findList, createClient, ApiError,
} from "./lib/api.mjs"
import { validateSpec } from "./lib/spec.mjs"
import { renderConfig } from "./lib/render-config.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const root = repoRoot(here)
const args = parseArgs(process.argv.slice(2))

if (!args.spec) {
  console.error("Usage: poc-provision.mjs --spec pocs/<slug>/poc.json [--env staging|piivacy|local] [--dry-run] [--only steps]")
  process.exit(2)
}

const specPath = resolve(root, args.spec)
const spec = readJson(specPath)
const envName = args.env || spec.environment || "staging"
const env = ENVIRONMENTS[envName]
if (!env) { console.error(`Unknown --env ${envName}; use ${Object.keys(ENVIRONMENTS).join(" or ")}`); process.exit(2) }

const problems = validateSpec(spec)
if (problems.length) {
  console.error("Spec problems (fix poc.json first):")
  for (const p of problems) console.error("  - " + p)
  process.exit(1)
}

const slug = spec.slug
const statePath = join(root, "pocs", slug, "state.json")
const secretPath = join(root, ".poc-secrets", `${envName}-${slug}.json`)
const allState = readJsonIfExists(statePath, {})
const state = allState[envName] || (allState[envName] = {})
const only = args.only ? new Set(String(args.only).split(",")) : null
const dryRun = Boolean(args["dry-run"])

const log = (...m) => console.log(...m)
const save = () => { if (!dryRun) writeJson(statePath, allState) }
const want = (step) => !only || only.has(step)

// ---------------------------------------------------------------------------

const STEPS = [
  "org", "settings", "dataFields", "thirdParties", "purposes", "notice",
  "profiles", "assisted", "principals", "operators", "cookieBanner", "config",
]

async function main() {
  log(`POC ${slug} on ${envName} (${env.api})${dryRun ? " [dry run: nothing is sent]" : ""}`)
  if (dryRun) return printPlan()

  const platform = createClient(env.api, { log })
  const admin = createClient(env.api, { log })

  // --- platform sign-in (only needed for org create / patch) --------------
  const needPlatform = want("org") && (!state.orgId || !state.orgPatched)
  if (needPlatform) {
    const email = process.env.POC_PLATFORM_EMAIL
    const password = process.env.POC_PLATFORM_PASSWORD
    if (!email || !password) {
      console.error("POC_PLATFORM_EMAIL and POC_PLATFORM_PASSWORD must be set for this command (ask the user; never store them).")
      process.exit(2)
    }
    await platformLogin(platform, email, password)
  }

  if (want("org")) await stepOrg(platform)
  if (!state.orgId) throw new Error("No orgId in state; run the org step first.")
  await ownerLogin(admin)

  if (want("settings")) await stepSettings(admin)
  if (want("dataFields")) await stepDataFields(admin)
  if (want("thirdParties")) await stepThirdParties(admin)
  if (want("purposes")) await stepPurposes(admin)
  if (want("notice")) await stepNotice(admin)
  if (want("profiles")) await stepProfiles(admin)
  if (want("assisted")) await stepAssisted(admin)
  if (want("principals")) await stepPrincipals(admin)
  if (want("operators")) await stepOperators(admin)
  if (want("cookieBanner")) await stepCookieBanner(admin)
  if (want("config")) stepConfig()

  log("\nDone. State: " + statePath.replace(root, ".") + "  Owner login: " + secretPath.replace(root, "."))
}

// ---------------------------------------------------------------------------

async function platformLogin(client, email, password) {
  const res = await client.post("/platform/auth/login", { email, password })
  const data = res.body.data || {}
  if (data.mfaRequired) {
    const code = process.env.POC_PLATFORM_TOTP
    if (!code) {
      console.error("This platform account has TOTP. Re-run with POC_PLATFORM_TOTP=<current 6-digit code>.")
      process.exit(2)
    }
    client.setToken(data.mfaToken)
    const v = await client.post("/platform/mfa/challenge/verify", { method: "totp", code })
    client.setToken(v.body.data?.token)
  } else {
    client.setToken(data.token)
  }
  log("✓ platform admin signed in")
}

async function stepOrg(platform) {
  const secrets = readJsonIfExists(secretPath, null)
  if (!state.orgId) {
    // Refuse to create a second org for the same registered name.
    const existing = findList((await platform.get("/master/organizations")).body)
      .find((o) => [o.registeredName, o.registered_name, o.name].includes(spec.org.registeredName))
    if (existing) {
      throw new Error(`An organisation named "${spec.org.registeredName}" already exists (${existing.id}). ` +
        `If it is this POC's, put "orgId": "${existing.id}" in ${statePath.replace(root, ".")} under "${envName}" ` +
        `and the owner's login in ${secretPath.replace(root, ".")}; otherwise change org.registeredName.`)
    }
    const ownerPassword = secrets?.ownerPassword || generatePassword()
    const o = spec.org
    const body = {
      orgName: o.orgName,
      registeredName: o.registeredName,
      registeredAddress: o.registeredAddress,
      industry: o.industry,
      ...(o.entityTypeCodes?.length ? { entityTypeCodes: o.entityTypeCodes } : {}),
      grievanceOfficerName: o.grievanceOfficer.name,
      grievanceOfficerEmail: o.grievanceOfficer.email,
      adminName: o.owner.name,
      adminEmail: o.owner.email,
      adminPassword: ownerPassword,
      subscriptionTier: o.subscriptionTier || "enterprise",
    }
    const res = await platform.post("/master/organizations", body)
    state.orgId = res.body.data.orgId
    writeJson(secretPath, { env: envName, orgId: state.orgId, ownerEmail: o.owner.email, ownerPassword })
    save()
    log(`✓ organisation created: ${state.orgId}`)
  } else {
    log(`• organisation exists: ${state.orgId}`)
  }
  if (!state.orgPatched && spec.org.dpo) {
    await platform.patch(`/master/organizations/${state.orgId}`, {
      dpoName: spec.org.dpo.name, dpoEmail: spec.org.dpo.email,
    })
    state.orgPatched = true
    save()
    log("✓ DPO contact set")
  }
}

async function ownerLogin(admin) {
  const secrets = readJsonIfExists(secretPath, null)
  if (!secrets?.ownerPassword) {
    throw new Error(`No owner login in ${secretPath.replace(root, ".")}. It is written when the org is created; ` +
      "if the org was made elsewhere, put { ownerEmail, ownerPassword } there.")
  }
  const res = await admin.post("/auth/admin/login", { email: secrets.ownerEmail, password: secrets.ownerPassword })
  const data = res.body.data || {}
  if (data.mfaRequired) throw new Error("The owner account asks for MFA; turn MFA enforcement off for this POC org.")
  admin.setToken(data.token)
  log(`✓ signed in as owner ${secrets.ownerEmail}`)
}

function pageOrigins() {
  return [...new Set([...(env.pageOrigins || []), ...(spec.extraAllowedOrigins || [])])]
}

async function stepSettings(admin) {
  const b = spec.brand || {}
  const g = spec.org.grievanceOfficer
  const body = {
    name: spec.org.orgName,
    grievanceOfficerName: g.name,
    grievanceOfficerEmail: g.email,
    ...(g.phone ? { grievanceOfficerPhone: g.phone } : {}),
    ...(b.primaryColor ? { primaryColor: b.primaryColor } : {}),
    ...(b.secondaryColor ? { secondaryColor: b.secondaryColor } : {}),
    ...(b.fontFamily ? { brandFontFamily: b.fontFamily } : {}),
    ...(logoUrl() ? { logoUrl: logoUrl() } : {}),
    allowedOrigins: pageOrigins(),
    anonymousConsentEnabled: true,
    ...(spec.operators?.length ? { assistedOperatorAuthMode: "mobile_otp" } : {}),
  }
  await admin.put("/admin/settings", body)
  state.settingsApplied = new Date().toISOString()
  save()
  log("✓ org settings: branding, grievance officer, allowed origins, anonymous consent" +
    (spec.operators?.length ? ", operator mobile OTP" : ""))
}

// The org logo must be a public https URL: the copy this repo publishes.
function logoUrl() {
  const b = spec.brand || {}
  if (b.logoUrl) return b.logoUrl
  if (b.logoPath && spec.publicBaseUrl && envName !== "local") {
    return spec.publicBaseUrl.replace(/\/+$/, "") + "/" + b.logoPath.replace(/^\/+/, "")
  }
  return null
}

async function stepDataFields(admin) {
  const res = await admin.get(`/data-fields/${state.orgId}`)
  const system = res.body.data?.system || []
  const org = res.body.data?.org || []
  state.dataFields = state.dataFields || {}
  for (const f of spec.dataFields) {
    if (state.dataFields[f.code]) continue
    const sys = system.find((s) => s.code === (f.systemCode || f.code))
    if (sys) { state.dataFields[f.code] = sys.id; log(`• data field ${f.code}: system ${sys.code}`); continue }
    const own = org.find((s) => s.code === f.code)
    if (own) { state.dataFields[f.code] = own.id; log(`• data field ${f.code}: exists`); continue }
    const created = await admin.post(`/data-fields/${state.orgId}`, {
      code: f.code, name: f.name, dataCategory: f.dataCategory,
      sensitivityLevel: f.sensitivityLevel || "medium", piiType: f.piiType || "direct",
      ...(f.description ? { description: f.description } : {}),
    })
    state.dataFields[f.code] = created.body.data.field.id
    log(`✓ data field ${f.code}`)
  }
  save()
}

async function stepThirdParties(admin) {
  if (!spec.thirdParties?.length) return
  const res = await admin.get("/admin/third-parties")
  const org = res.body.data?.org || []
  const masters = res.body.data?.availableMasters || []
  state.thirdParties = state.thirdParties || {}
  for (const tp of spec.thirdParties) {
    if (state.thirdParties[tp.tpCode]) continue
    const own = org.find((r) => r.tpCode === tp.tpCode)
    if (own) { state.thirdParties[tp.tpCode] = own.id; log(`• third party ${tp.tpCode}: exists`); continue }
    const master = masters.find((m) => m.tpCode === (tp.libraryCode || tp.tpCode))
    if (master && tp.libraryCode !== false) {
      const forked = await admin.post(`/admin/third-parties/fork/${master.id}`, {})
      state.thirdParties[tp.tpCode] = forked.body.data?.id || master.id
      log(`✓ third party ${tp.tpCode}: from the platform library`)
      continue
    }
    const created = await admin.post("/admin/third-parties", {
      orgId: state.orgId, tpCode: tp.tpCode, legalName: tp.legalName, displayName: tp.displayName,
      tpCategory: tp.tpCategory, countryCode: tp.countryCode || "IN",
      ...(tp.website ? { website: tp.website } : {}),
    })
    state.thirdParties[tp.tpCode] = created.body.data?.id || true
    log(`✓ third party ${tp.tpCode}`)
  }
  save()
}

async function stepPurposes(admin) {
  state.purposes = state.purposes || {}
  const list = findList((await admin.get(`/org/${state.orgId}/purposes`)).body, ["purposes", "items"])
  for (const p of spec.purposes) {
    let rec = state.purposes[p.code]
    if (rec?.status === "published") continue
    let id = rec?.id
    const existing = list.find((r) => r.code === p.code)
    if (!id && existing) id = existing.id
    if (!id) {
      const dataFields = p.dataFields.map((ref) => {
        const code = typeof ref === "string" ? ref : ref.code
        const fieldId = state.dataFields?.[code]
        if (!fieldId) throw new Error(`Purpose ${p.code}: data field ${code} has no id; run the dataFields step.`)
        return typeof ref === "string" ? fieldId : { id: fieldId, isOptional: Boolean(ref.optional) }
      })
      const body = {
        principalType: "customer",
        code: p.code, name: p.name, description: p.description,
        legalBasis: p.legalBasis, retentionPeriod: p.retentionPeriod,
        ...(p.retentionDays ? { retentionDays: p.retentionDays } : {}),
        isMandatory: Boolean(p.isMandatory),
        canWithdraw: p.canWithdraw !== false,
        ...(p.withdrawalConsequence ? { withdrawalConsequence: p.withdrawalConsequence } : {}),
        ...(p.s7SubClause ? { s7SubClause: p.s7SubClause } : {}),
        dataFields,
        thirdParties: p.thirdParties || [],
        defaultState: "denied",
      }
      const created = await admin.post(`/org/${state.orgId}/purposes`, body)
      id = created.body.data.id
      log(`✓ purpose ${p.code} (draft)`)
    }
    state.purposes[p.code] = { id, status: "draft" }
    save()
    const status = existing?.status
    if (status !== "published") {
      if (status !== "pending_review") {
        await admin.post(`/org/${state.orgId}/purposes/${id}/submit`, {})
      }
      const review = await admin.post(`/org/${state.orgId}/purposes/${id}/review`, {
        action: "approved", comment: `POC ${slug}: approved by the provisioning script`,
      })
      const ropa = review.body.data?.ropa
      state.purposes[p.code] = { id, status: "published", ...(ropa?.ropaId ? { ropaId: ropa.ropaId } : {}) }
      save()
      log(`✓ purpose ${p.code} published${ropa?.ropaId ? " (draft RoPA " + ropa.ropaId + ")" : ""}`)
    } else {
      state.purposes[p.code] = { id, status: "published" }
      save()
      log(`• purpose ${p.code}: already published`)
    }
  }
}

async function stepNotice(admin) {
  const n = spec.notice
  if (state.notice?.status === "published") return
  let id = state.notice?.id
  if (!id) {
    const list = findList((await admin.get("/admin/notices")).body, ["notices", "items"])
    const existing = list.find((r) => r.label === n.label && r.version === n.version)
    if (existing) id = existing.id
  }
  if (!id) {
    const created = await admin.post("/admin/notices", {
      version: n.version, content: n.content, category: "customer", label: n.label,
    })
    id = created.body.data.id
    log("✓ notice created")
  }
  state.notice = { id, status: "draft" }
  save()
  try {
    await admin.post(`/admin/notices/${id}/publish`, {})
  } catch (err) {
    if (!(err instanceof ApiError && /already published/i.test(err.message))) throw err
  }
  state.notice = { id, status: "published" }
  save()
  log("✓ notice published")
}

async function stepProfiles(admin) {
  state.profiles = state.profiles || {}
  if (!state.notice?.id) throw new Error("No notice id; run the notice step first.")
  const list = findList((await admin.get(`/consent-profiles/${state.orgId}?limit=100`)).body, ["profiles", "items"])
  for (const pr of spec.profiles) {
    const code = profileCodeFromName(pr.name)
    if (state.profiles[pr.key]?.status === "published") continue
    let id = state.profiles[pr.key]?.id
    const existing = list.find((r) => r.code === code)
    if (!id && existing) id = existing.id
    if (!id) {
      const created = await admin.post(`/consent-profiles/${state.orgId}`, {
        name: pr.name,
        ...(pr.description ? { description: pr.description } : {}),
        type: "consent",
        principalType: "customer",
        purposeCodes: pr.purposes,
        captureChannels: pr.captureChannels || ["web_sdk"],
        noticeId: state.notice.id,
        allowAnonymous: Boolean(pr.allowAnonymous),
      })
      id = created.body.data.id
      log(`✓ profile ${code} (draft)`)
    }
    state.profiles[pr.key] = { id, code, status: "draft" }
    save()
    if (existing?.status !== "published") {
      await admin.post(`/consent-profiles/${state.orgId}/${id}/publish`, {})
    }
    state.profiles[pr.key] = { id, code, status: "published" }
    save()
    log(`✓ profile ${code} published`)
  }
}

async function stepAssisted(admin) {
  const modes = [...new Set(spec.profiles.flatMap((p) => p.assistedModes || []))]
  if (!modes.length) return
  for (const mode of modes) {
    await admin.put(`/assisted-capture-modes/${state.orgId}/${mode}`, { enabled: true })
    log(`✓ assisted mode ${mode} enabled for the org`)
  }
  for (const pr of spec.profiles) {
    if (!pr.assistedModes?.length) continue
    const id = state.profiles?.[pr.key]?.id
    if (!id) throw new Error(`Profile ${pr.key} has no id; run the profiles step first.`)
    await admin.put(`/consent-profile-assisted-modes/${state.orgId}/${id}`, { modeCodes: pr.assistedModes })
    log(`✓ profile ${pr.key}: assisted modes ${pr.assistedModes.join(", ")}`)
  }
  state.assisted = modes
  save()
}

async function stepPrincipals(admin) {
  state.principals = state.principals || {}
  for (const p of spec.principals || []) {
    if (state.principals[p.phone]) continue
    try {
      const res = await admin.post("/admin/principals", {
        dataPrincipalType: "customer", name: p.name, phone: p.phone,
        ...(p.email ? { email: p.email } : {}),
        ...(p.dateOfBirth ? { dateOfBirth: p.dateOfBirth } : {}),
        ...(p.externalId ? { externalId: p.externalId } : {}),
      })
      state.principals[p.phone] = res.body.data.id
      log(`✓ principal ${p.name} ${p.phone}`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        state.principals[p.phone] = "exists"
        log(`• principal ${p.phone}: exists`)
      } else throw err
    }
    save()
  }
}

async function stepOperators(admin) {
  state.operators = state.operators || {}
  for (const op of spec.operators || []) {
    if (state.operators[op.phone]?.active) continue
    const invite = await admin.post(`/assisted-operators/${state.orgId}/invite`, {
      name: op.name, phone: op.phone,
      ...(op.email ? { email: op.email } : {}),
      ...(op.locationCode ? { locationCode: op.locationCode } : {}),
    })
    const { operatorId, inviteToken } = invite.body.data
    await admin.post(`/assisted-operators/redeem/${encodeURIComponent(inviteToken)}`, {})
    state.operators[op.phone] = { id: operatorId, active: true }
    save()
    log(`✓ operator ${op.name} ${op.phone} active`)
  }
}

async function stepCookieBanner(admin) {
  if (spec.cookieBanner === false) return
  // Republishing bumps the banner version, which re-asks every visitor, so a
  // banner this script already published is left alone unless asked.
  if (state.cookieBanner === "published" && !args["republish-cookies"]) {
    log("• cookie banner already published (pass --republish-cookies to change it)")
    return
  }
  const cb = spec.cookieBanner || {}
  const categories = cb.categories || [
    { id: "necessary", enabled: true, label: "Strictly necessary", description: "Needed for the site to work: sign-in and security. Always on." },
    { id: "functional", enabled: true, label: "Functional", description: "Remember your choices such as language." },
    { id: "analytics", enabled: true, label: "Analytics", description: "Help us understand how the site is used, in aggregate." },
    { id: "marketing", enabled: true, label: "Marketing", description: "Show you relevant offers from us." },
  ]
  const config = {
    position: cb.position || "bottom",
    style: cb.style || "bar",
    primaryColor: spec.brand?.primaryColor || "#2563EB",
    showRejectAll: true,
    showPreferences: true,
    autoBlockUntilConsent: true,
    languages: cb.languages || ["en"],
    categories,
    noticeId: state.notice?.id ?? null,
  }
  const path = `/admin/${state.orgId}/cookies/config`
  try {
    await admin.put(path, config)
    await admin.post(`${path}/publish`, {})
  } catch (err) {
    // A live banner refuses a plain save (409 LIVE_BANNER_WOULD_GO_OFFLINE);
    // "republish" saves and publishes in one step, so it never goes offline.
    if (!(err instanceof ApiError && err.body?.code === "LIVE_BANNER_WOULD_GO_OFFLINE")) throw err
    await admin.put(path, { ...config, liveBannerAction: "republish" })
  }
  state.cookieBanner = "published"
  save()
  log("✓ cookie banner published")
}

function stepConfig() {
  const out = join(root, "pocs", slug, "config.js")
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, renderConfig(spec, allState))
  log("✓ wrote " + out.replace(root, "."))
}

function printPlan() {
  const o = spec.org
  log(`\nWould, in order (skipping anything already in state.json for "${envName}"):`)
  log(`  org          POST /master/organizations  "${o.orgName}" owner ${o.owner.email}${state.orgId ? "  [exists: " + state.orgId + "]" : ""}`)
  log(`  settings     PUT /admin/settings  colours ${spec.brand?.primaryColor || "-"} / ${spec.brand?.secondaryColor || "-"}, origins ${pageOrigins().join(" ")}`)
  log(`  dataFields   ${spec.dataFields.map((f) => f.systemCode ? f.code + "(system)" : f.code).join(", ")}`)
  log(`  thirdParties ${(spec.thirdParties || []).map((t) => t.tpCode).join(", ") || "-"}`)
  for (const p of spec.purposes) {
    log(`  purpose      ${p.code}  ${p.isMandatory ? "required" : "optional"}  ${p.legalBasis}  fields: ${p.dataFields.map((f) => typeof f === "string" ? f : f.code).join(", ")}`)
  }
  log(`  notice       "${spec.notice.label}" v${spec.notice.version}`)
  for (const pr of spec.profiles) {
    log(`  profile      ${pr.key} -> code "${profileCodeFromName(pr.name)}"  ${pr.allowAnonymous ? "anonymous" : "signed-in"}  [${pr.purposes.join(", ")}]${pr.assistedModes?.length ? "  assisted: " + pr.assistedModes.join(",") : ""}`)
  }
  for (const p of spec.principals || []) log(`  principal    ${p.name} ${p.phone}${p.externalId ? " " + p.externalId : ""}`)
  for (const op of spec.operators || []) log(`  operator     ${op.name} ${op.phone}`)
  log(`  cookieBanner ${spec.cookieBanner === false ? "skipped" : "publish"}`)
  log(`  config       pocs/${slug}/config.js`)
}

main().catch((err) => {
  console.error("\nFAILED: " + err.message)
  if (err.body) console.error(JSON.stringify(err.body, null, 2).slice(0, 2000))
  save()
  process.exit(1)
})
