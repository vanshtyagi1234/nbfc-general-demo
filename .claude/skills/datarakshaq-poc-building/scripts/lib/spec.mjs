// Checks a poc.json before anything is sent, so a bad spec fails here with a
// readable list instead of halfway through provisioning with a 400.
// Rules mirror the platform's validators (e-sahamati packages/shared/src/validators).

import { profileCodeFromName } from "./api.mjs"

const LEGAL_BASES = ["consent", "legitimate_use", "contract", "legal_obligation", "vital_interest", "public_interest"]
const SENSITIVITY = ["low", "medium", "high", "critical"]
const PII_TYPES = ["direct", "quasi", "sensitive", "derived", "indirect"]
const ASSISTED_MODES = [
  "staff_device_in_person", "staff_device_handover", "pos_counter", "paper_form_signed",
  "paper_form_thumb_witness", "ivr_outbound", "telephony_inbound_recorded", "sms_link_assisted",
  "email_link_assisted", "whatsapp_assisted", "chatbot_assisted", "partner_agent_assisted",
]
const HEX = /^#[0-9a-fA-F]{6}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE = /^\+91[6-9]\d{9}$/

export function validateSpec(spec) {
  const p = []
  const req = (cond, msg) => { if (!cond) p.push(msg) }

  req(/^[a-z][a-z0-9-]{1,40}$/.test(spec.slug || ""), "slug: lowercase letters, digits, hyphens (it names <slug>.html)")
  req(spec.title, "title: the client's display name")

  const o = spec.org || {}
  req(o.orgName?.length >= 2, "org.orgName")
  req(o.registeredName?.length >= 2, "org.registeredName (must be unique on the platform)")
  req(o.registeredAddress?.length >= 5, "org.registeredAddress (5+ chars)")
  req(o.industry?.length >= 2, "org.industry")
  req(o.grievanceOfficer?.name && EMAIL.test(o.grievanceOfficer?.email || ""), "org.grievanceOfficer {name, email}")
  req(o.owner?.name && EMAIL.test(o.owner?.email || ""), "org.owner {name, email} (email must be unused on the platform)")
  if (o.dpo) req(o.dpo.name && EMAIL.test(o.dpo.email || ""), "org.dpo {name, email}")

  const b = spec.brand || {}
  for (const k of ["primaryColor", "secondaryColor", "accentColor"]) {
    if (b[k]) req(HEX.test(b[k]), `brand.${k}: #RRGGBB`)
  }

  const fieldCodes = new Set()
  for (const f of spec.dataFields || []) {
    req(/^[a-z][a-z0-9_]*$/.test(f.code || ""), `dataFields ${f.code}: code is lowercase snake_case`)
    if (!f.systemCode) {
      req(f.name, `dataFields ${f.code}: name`)
      req(f.dataCategory, `dataFields ${f.code}: dataCategory`)
      if (f.sensitivityLevel) req(SENSITIVITY.includes(f.sensitivityLevel), `dataFields ${f.code}: sensitivityLevel one of ${SENSITIVITY}`)
      if (f.piiType) req(PII_TYPES.includes(f.piiType), `dataFields ${f.code}: piiType one of ${PII_TYPES}`)
    }
    req(!fieldCodes.has(f.code), `dataFields ${f.code}: duplicate`)
    fieldCodes.add(f.code)
  }
  req(fieldCodes.size > 0, "dataFields: at least one")

  const tpCodes = new Set((spec.thirdParties || []).map((t) => t.tpCode))
  for (const t of spec.thirdParties || []) {
    req(/^[a-z0-9_]+$/.test(t.tpCode || ""), `thirdParties ${t.tpCode}: tpCode snake_case`)
    req(t.legalName && t.displayName && t.tpCategory, `thirdParties ${t.tpCode}: legalName, displayName, tpCategory`)
  }

  const purposeCodes = new Set()
  for (const pu of spec.purposes || []) {
    const c = pu.code
    req(/^[a-z][a-z0-9_]{1,63}$/.test(c || ""), `purposes ${c}: code lowercase snake_case`)
    req(!purposeCodes.has(c), `purposes ${c}: duplicate`)
    purposeCodes.add(c)
    req(pu.name && pu.description?.length >= 20, `purposes ${c}: name and a real description (20+ chars)`)
    req(LEGAL_BASES.includes(pu.legalBasis), `purposes ${c}: legalBasis one of ${LEGAL_BASES}`)
    req(pu.retentionPeriod, `purposes ${c}: retentionPeriod (what the patient reads)`)
    req(Array.isArray(pu.dataFields) && pu.dataFields.length > 0, `purposes ${c}: at least one data field (else 422 PURPOSE_INCOMPLETE)`)
    for (const ref of pu.dataFields || []) {
      const code = typeof ref === "string" ? ref : ref.code
      req(fieldCodes.has(code), `purposes ${c}: data field ${code} is not in dataFields`)
    }
    for (const t of pu.thirdParties || []) req(tpCodes.has(t), `purposes ${c}: third party ${t} is not in thirdParties`)
    if (pu.legalBasis === "legitimate_use") req(pu.s7SubClause, `purposes ${c}: legitimate_use needs s7SubClause e.g. "S.7(a)"`)
  }

  const n = spec.notice || {}
  req(n.label && n.version && typeof n.content === "string" && n.content.length >= 200,
    "notice {label, version, content}: content is the full notice text (200+ chars)")

  const keys = new Set()
  const codes = new Set()
  for (const pr of spec.profiles || []) {
    req(/^[a-z][a-zA-Z0-9_]*$/.test(pr.key || ""), `profiles ${pr.key}: key is a short identifier used by the page`)
    req(!keys.has(pr.key), `profiles ${pr.key}: duplicate key`)
    keys.add(pr.key)
    const code = profileCodeFromName(pr.name || "")
    req(code, `profiles ${pr.key}: name must contain English letters (the code is built from it)`)
    req(!codes.has(code), `profiles ${pr.key}: name gives code "${code}", already used by another profile`)
    codes.add(code)
    req(pr.purposes?.length > 0, `profiles ${pr.key}: purposes`)
    for (const c of pr.purposes || []) req(purposeCodes.has(c), `profiles ${pr.key}: purpose ${c} is not in purposes`)
    for (const m of pr.assistedModes || []) req(ASSISTED_MODES.includes(m), `profiles ${pr.key}: assisted mode ${m} unknown`)
  }
  req(keys.size > 0, "profiles: at least one")

  const phones = new Set()
  for (const pr of spec.principals || []) {
    req(pr.name && PHONE.test(pr.phone || ""), `principals ${pr.name}: name and phone +91XXXXXXXXXX`)
    if (pr.dateOfBirth) req(/^\d{4}-\d{2}-\d{2}$/.test(pr.dateOfBirth), `principals ${pr.name}: dateOfBirth YYYY-MM-DD`)
    req(!phones.has(pr.phone), `principals ${pr.phone}: duplicate`)
    phones.add(pr.phone)
  }
  for (const op of spec.operators || []) {
    req(op.name && PHONE.test(op.phone || ""), `operators ${op.name}: name and phone +91XXXXXXXXXX`)
  }
  if ((spec.operators || []).length) {
    req((spec.profiles || []).some((pr) => pr.assistedModes?.length),
      "operators are listed but no profile has assistedModes, so operators have nothing to collect")
  }
  return p
}
