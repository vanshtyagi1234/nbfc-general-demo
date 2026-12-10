# From a walkthrough document to purposes, profiles and data fields

A client document describes journeys in the client's words ("first consent notice for the mobile number",
"second notice covering medical history and insurance"). The POC has to turn each of those into platform
objects that show exactly that on screen and record exactly that in the admin console.

## The mapping

| Document says | Platform object | poc.json |
|---|---|---|
| "a consent notice appears" at a step | a **consent profile** (one screen) | `profiles[]`, `key` used by the page |
| each thing the notice asks permission for | a **purpose** | `purposes[]` |
| each piece of data the purpose uses | a **data field** | `dataFields[]`, referenced by code |
| who the data goes to (SMS gateway, insurer, TPA, lab, cloud) | a **third party** on the purpose | `thirdParties[]` |
| the privacy notice text | the org **notice** (one, linked to every profile) | `notice` |
| "patient", "customer" | **data principals** (demo people who can sign in) | `principals[]` |
| "reception / nursing staff", "agent" | **assisted operators** | `operators[]` |
| "QR code at the counter" | assisted mode `pos_counter` on the profile | `profiles[].assistedModes` |
| "anonymous consent before identification" | a profile with `allowAnonymous: true`, opened before sign-in | |
| "consent mapped to the patient after OTP" | the runtime links it after `verifyOtp` (Pending → Linked) | automatic |
| "Patient portal: preferences, withdraw, receipt, access/correct/erase" | consent-ui `{orgId}/login`, `/preferences`, `/data-access`, `/correction` | links, no build |
| "cookie banner" | published cookie banner config | `cookieBanner` |

## Rules for the screens (DPDP S.5, S.6)

- **One screen asks only for the data collected after it.** The screen before the mobile number asks for
  the mobile number's purposes only; the medical-history screen asks for medical history, not marketing.
  If the document lumps things together, still split by the data each step collects.
- **One purpose = one use.** "Appointment reminders, reports and billing by SMS/email" is one communication
  purpose; "settle your insurance claim" is another. Don't hide an optional use inside a required one.
- **Required vs optional.** Required (`isMandatory: true`) only where the service cannot run without it
  (treatment, billing, OTP). Marketing, reminders, research, offers: optional. Optional purposes are never
  pre-ticked (the script always sends `defaultState: "denied"`).
- **Legal basis.** Use `consent` for everything the person is asked about on a consent screen. Use
  `legitimate_use` (with `s7SubClause`, e.g. `"S.7(a)"`) or `legal_obligation` only when the document clearly
  says the processing does not need consent (e.g. statutory medical-record keeping); those show as
  information, not a toggle.
- **Retention in plain words** (`retentionPeriod` is what the person reads): "Until you withdraw consent",
  "As medical-record rules require (at least 3 years after your last visit)", "8 years after the bill is
  settled (tax records)", "5 years after the loan is closed".
- **Every purpose needs at least one data field**, a description of 20+ characters and a retention period,
  or approval fails (`422 PURPOSE_INCOMPLETE`). The validator checks this first.
- **Profiles: 2-4 purposes each, at most ~6.** A screen with ten toggles is not a demo anyone remembers.

## Names and codes

- Purpose `code`: `<2-3 letter client prefix>_<what>` in snake_case (`mh_treatment`, `nbfc_loan_eligibility`).
  Unique within the org; the prefix keeps POC data recognisable.
- Profile `name` is shown in the admin console **and the platform builds the profile code from it**
  (lowercase, non-alphanumerics to `-`): `"Miracle Health Registration"` → `miracle-health-registration`.
  The dry run prints the codes; the page only ever uses the profile `key`.
- Data field `code`: reuse the platform's system fields where one fits (the provisioner maps
  `mobile_number`, `email_address`, `date_of_birth`, ... to the system catalogue automatically when the code
  matches; add `"systemCode": "<code>"` to map a differently-named one). Otherwise a new org field is created.
- `sensitivityLevel`: `critical` for health, biometric, financial account data; `high` for insurance, income,
  government IDs; `medium` for contact and identity; `low` for preferences.
  `piiType`: `sensitive` for health, `direct` for identifiers, `quasi` for DOB / PIN code.

## Sector patterns

**Healthcare (hospital, clinic, diagnostics)**
- Registration / appointment (anonymous, before mobile): mobile for OTP + appointment confirmation (required).
- After sign-in, before medical history: patient identity + UHID (required), medical history + diagnosis +
  treatment (required), insurance / TPA claims (required if they use insurance; else optional), reminders /
  reports / bills by SMS-email (optional), research use of anonymised data (optional, if the document mentions it).
- Assisted: the medical profile with `pos_counter` (QR at the reception), `staff_device_handover` if staff
  hand a tablet over.
- Retention: clinical records per medical-record rules; billing 8 years; communications until withdrawn.
- Erasure in the portal is "subject to medical-record retention": say so in the notice.

**Lending (NBFC, bank)**: see the NBFC demo's README in this repo (two screens: sign-in consent with mobile
verification / updates / offers; application consent with eligibility, address, employment, email offers,
insurance offers). Reuse its purpose split.

**Insurance**: proposal / KYC (required), underwriting incl. health declaration (required, sensitive),
claims (required), renewal reminders (optional), cross-sell (optional).

**Retail / e-commerce**: account + order fulfilment (required), delivery partner sharing (required),
personalised recommendations (optional), marketing (optional), cookie banner with analytics + marketing.

## The notice

One notice per POC (`notice.content`, 200+ characters, plain text or Markdown-ish). Cover: who the org is,
what is collected and why (by purpose), who it is shared with, how long it is kept, the person's rights
(access, correction, erasure, grievance, nominee) and how to use them (the portal), the Grievance Officer,
and the right to complain to the Data Protection Board of India. Write it as the client would; do not
copy another client's notice.
