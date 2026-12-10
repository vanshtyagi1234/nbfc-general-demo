# Platform API map

Every call the POC scripts and `js/poc-runtime.js` make, in the order a POC is
built. Paths are relative to the API base (`https://api.staging.datarakshaq.com/api/v1`
on staging, `http://localhost:4000/api/v1` locally; see `scripts/lib/api.mjs`).

The **Source** column is the e-sahamati route each call was checked against
(2026-12-10, e-sahamati `main` at 5e29e92). Line numbers drift: if a call starts
failing, open the file and search for the route string, then fix the script and
this table together.

## Platform admin (creates the organisation)

| Call | Body / notes | Returns | Source |
|---|---|---|---|
| `POST /platform/auth/login` | `{email, password}` | `data.token`, or `mfaRequired` + `mfaToken` | `backend/src/routes/platform-auth.ts:123` |
| `POST /platform/mfa/challenge/verify` | `{method:"totp", code}` with `Authorization: Bearer <mfaToken>` | `data.token` | `backend/src/routes/platform-mfa.ts:203` |
| `GET /master/organizations` | used to refuse a duplicate `registeredName` | org list | `backend/src/routes/master-templates.ts:589` |
| `POST /master/organizations` | name, registeredName, industry, admin email/name, `adminPassword` | org id is **server-generated** (`org-<slug>-<8hex>`) | `backend/src/routes/master-templates.ts:1468` |
| `PATCH /master/organizations/:orgId` | DPO fields (dropped by create, so set here) | | `backend/src/routes/master-templates.ts:994` |

## Org admin (everything else is done as the org's owner)

| Call | Body / notes | Returns | Source |
|---|---|---|---|
| `POST /auth/admin/login` | `{email, password}` of the generated owner | `data.token` | `backend/src/routes/auth.ts:478` |
| `GET /admin/settings`, `PUT /admin/settings` | name, colours, `logoUrl`, `brandFontFamily`, grievance officer, **`allowedOrigins`** (max 20), `anonymousConsentEnabled`, `assistedOperatorAuthMode` | | `backend/src/routes/admin.ts:3188`, `:3844` |
| `GET /data-fields/:orgId` | `{system[], org[]}`: map spec fields onto system fields by code first | | `backend/src/routes/data-fields.ts:173` |
| `POST /data-fields/:orgId` | org-specific field | `data.field.id` | `backend/src/routes/data-fields.ts:423` |
| `POST /admin/third-parties/fork/:masterId` | copy a master-catalogue processor into the org | | `backend/src/routes/admin-third-parties.ts:375` |
| `POST /org/:orgId/purposes` | needs ≥ 1 data field or submit fails `422 PURPOSE_INCOMPLETE` | `data.id` | `backend/src/routes/org.ts:1359` |
| `POST /org/:orgId/purposes/:id/submit` | `{}` | | `backend/src/routes/org.ts:2454` |
| `POST /org/:orgId/purposes/:id/review` | `{action:"approved"}`; approval also drafts a RoPA entry (`data.ropa.ropaId`) | | `backend/src/routes/org.ts:2612` |
| `POST /admin/notices` | `{version, content, category, label}` | `data.id` | `backend/src/routes/admin.ts:2696` |
| `POST /admin/notices/:id/publish` | `{}` | | `backend/src/routes/admin.ts:3011` |
| `POST /consent-profiles/:orgId` | `{name, type:"consent", principalType, purposeCodes, captureChannels:["web_sdk"], noticeId, allowAnonymous}`; **the code is derived from the name** (lowercase, non-alphanumerics → `-`) | `data.id` | `backend/src/routes/consent-profiles.ts:1654` |
| `POST /consent-profiles/:orgId/:id/publish` | `{}` | | `backend/src/routes/consent-profiles.ts:2121` |
| `PUT /assisted-capture-modes/:orgId/:modeCode` | `{enabled:true}` (e.g. `pos_counter`) | | `backend/src/routes/assisted-capture-modes.ts:127` |
| `PUT /consent-profile-assisted-modes/:orgId/:profileId` | `{modeCodes:[...]}` | | `backend/src/routes/consent-profile-assisted-modes.ts:86` |
| `POST /assisted-operators/:orgId/invite` | operator name + phone | `{operatorId, inviteToken}` | `backend/src/routes/assisted-operator-auth.ts:192` |
| `POST /assisted-operators/redeem/:token` | `{}` | | `backend/src/routes/assisted-operator-auth.ts:379` |
| `POST /admin/principals` | `{dataPrincipalType, name, phone, dateOfBirth, externalId, email}`; `409` = already exists | | `backend/src/routes/admin.ts:519` |
| `PUT /admin/:orgId/cookies/config` | position, style, colour, categories, `noticeId`, `autoBlockUntilConsent`; a live banner refuses a plain save with `409 LIVE_BANNER_WOULD_GO_OFFLINE`: resend with `liveBannerAction:"republish"` | | `packages/cookies/src/routes/admin-config.ts:161`, code at `:251` |
| `POST /admin/:orgId/cookies/config/publish` | `{}` | | `packages/cookies/src/routes/admin-config.ts:367` |

## Public / principal (the POC page at run time)

| Call | Who | Notes | Source |
|---|---|---|---|
| `GET /org/:orgId/config` | consent-ui server | org branding for every portal page; a failure renders **404** | `backend/src/routes/org.ts:560` |
| `GET /consent-profiles/:orgId/by-code/:code` | consent iframe, verifier | CORS from the **org's** `allowedOrigins` (`requireOriginForOrg`) | `backend/src/routes/consent-profiles.ts:787` |
| `POST /consent/pending/grant` | SDK, anonymous visitor | needs `adultDeclaration: true` | `backend/src/routes/pending-consent.ts:181` |
| `POST /consent/grant` | consent iframe, signed-in | | `backend/src/routes/consent-grant.ts:259` |
| `POST /auth/otp/send`, `POST /auth/otp/verify` | page | demo OTP `123456`, see gotchas | `backend/src/routes/auth.ts:742`, `:1541` |
| `POST /auth/principal/select-record` | page | when verify returns `recordSelectionRequired` | `backend/src/routes/auth.ts:2290` |
| `POST /consent/pending/link` | page, after sign-in | `{orgId, sessionId}`; Pending → Linked | `backend/src/routes/pending-consent.ts:502` (mounted `server.ts:351`) |
| `POST /consent/cookies/link-session` | page, after sign-in | attaches the cookie choice to the principal | `backend/src/routes/principal-cookie-link.ts:42` |
| `POST /auth/principal/logout` | page restart, verifier | | `backend/src/routes/auth.ts:3053` |
| `POST /assisted-operators/otp/send`, `/otp/verify` | operator portal, verifier | same demo OTP rule | `backend/src/routes/assisted-operator-auth.ts:428`, `:443` |
| `GET /public/:orgId/cookies/banner.json` | cookie-banner SDK | 404 while the banner is a draft | `packages/cookies/src/routes/admin-config.ts:219` (comment) |

## Server settings the POC depends on (not ours to change)

| Setting | What it does | Source |
|---|---|---|
| `DEMO_OTP_ORG_ALLOWLIST` | org ids that accept OTP `123456` when `NODE_ENV=production` | `backend/src/config.ts:948` |
| `ALLOWED_ORIGINS` | extra origins for the API's global CORS (sign-in, receipts); the three app URLs and `localhost:8000` are always allowed | `backend/src/config/cors.ts:15` |
