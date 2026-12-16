# Gotchas

Platform behaviours that have broken (or would break) a POC demo, and what to do.
Each one was hit while building and testing this skill.

## Sign-in and OTP

- **OTP `123456` is refused on staging.** The demo OTP works only when the API
  runs with `NODE_ENV` other than `production`, or when the org id is in the
  server's `DEMO_OTP_ORG_ALLOWLIST` (`backend/src/config.ts:948`). Operators use the
  same rule. `poc-verify.mjs` says which. **Do not change the server yourself**:
  hand the platform owner the org id and the one-line env change, and wait.
- **Two demo people sharing a phone number.** OTP verify then returns
  `recordSelectionRequired` with candidates; the runtime shows a picker and calls
  `/auth/principal/select-record`. Give each demo person their own number unless
  the document is about shared numbers.
- **Principal phones must be `+91`, then a digit 6–9, then nine digits.** Prefer
  obviously fake numbers (`+919000011111`) over anyone's real phone.
- **The principal token lives 24 hours in the consent portal.** A presenter who
  signed in yesterday is still signed in. Use a fresh private window for each run,
  and the ribbon's *Restart demo* button between runs.

## CORS (three separate lists)

1. **The API's global list** (`ALLOWED_ORIGINS` plus the three app URLs and
   `localhost:8000`, `backend/src/config/cors.ts:15`) covers sign-in, consent grant,
   receipts. A POC page on a new host needs the platform owner to add it.
2. **The org's `allowedOrigins`** (`PUT /admin/settings`, max 20) covers the
   by-code profile, pending consent and cookie routes. The provisioner writes
   `pageOrigins` from `scripts/lib/api.mjs` here.
3. **The consent portal's own origin** must be in both. On staging it is
   (`CONSENT_UI_URL`). Locally it is only if the portal runs on `:3000`: a portal
   on any other port gets "Failed to load consent profile" and a blocked
   `/consent/grant`.

## Local testing

- **The consent portal shows "Page Not Found" for every org.** Its server fetches
  `GET /org/:orgId/config` and turns any failure into a 404. On Windows, Node
  resolves `localhost` to `::1` first while the API listens on IPv4 only. Start
  the portal with `NEXT_PUBLIC_API_URL=http://127.0.0.1:4000/api/v1`.
- **`file://` does not work.** The SDKs refuse it; the runtime shows a message.
  Serve the repo: `npm run serve`, then `http://localhost:8000/<slug>.html?env=local`.
- **First load of a consent screen on a dev portal takes a minute** (Next compiles
  the route). Not a bug; staging is pre-built.

## Consent screens

- **The cookie banner covers the bottom of the consent modal**, including its
  action button on short screens. The visitor answers the banner first (journey A
  in every document starts there); in a scripted walk, accept the banner first.
- **One purpose shows "I Agree & Continue"; several show "Accept all".** Both stay
  disabled until *"I confirm that I am 18 years of age or older"* is ticked.
- **A signed-in grant asks "Confirm your choice"** with *Confirm & Submit*;
  an anonymous one does not.
- **An anonymous grant needs `adultDeclaration: true`** when made through the API
  (`/consent/pending/grant`); the modal sends it from the tick box.
- **Pending → Linked only happens if the page links it.** The SDK's `granted`
  event carries `sessionId`; the runtime keeps it in
  `localStorage cmp_pending_session_<orgId>` and calls `/consent/pending/link`
  after OTP. A page that skips `Poc.auth.verifyOtp` leaves the consent Pending
  forever.
- **`autoBlockUntilConsent` with no gated script** logs a warning and blocks
  nothing. The template carries one harmless `type="text/plain"
  data-cmp-category="analytics"` tag so the blocking can be shown.

## Changing what is already published

- **Re-running the provisioner skips anything already published.** To change a
  purpose or profile, use the admin console (new purpose version, then republish
  every profile listing it) and note it in the README row.
- **Archiving a purpose leaves profiles listing its code empty** of that purpose
  without an error. Republish the profiles.
- **The profile code comes from the profile name** (`profileCodeFromName`). Renaming
  a profile in the console changes nothing in `config.js`; renaming it in
  `poc.json` creates a second profile.
- **The consent portal caches org config and notices for up to 60 seconds**
  (revalidation tag `org-public:<orgId>`). A publish usually shows at once; if it
  does not, wait a minute before debugging.
- **Republishing the cookie banner re-prompts every visitor** (new
  `bannerVersion`). `--republish-cookies` is opt-in for that reason; a plain save
  over a live banner is refused with `409 LIVE_BANNER_WOULD_GO_OFFLINE`.

## Purposes and notices

- **A purpose with no data field cannot be submitted** (`422 PURPOSE_INCOMPLETE`);
  `spec.mjs` rejects it before any call.
- **Legal bases** are `consent`, `legitimate_use` (needs an S.7 sub-clause),
  `contract`, `legal_obligation`, `vital_interest`, `public_interest`. There is no
  `public_task`.
- **DPO fields are dropped on org create**; the provisioner patches them after.

## Publishing the page

- **The live site is GitLab Pages** (`e-sahamati/nbfc-demo`, published from
  `main` only, at `quicklend.staging.datarakshaq.com` and
  `nbfc-demo-8ada4c.gitlab.io`). A commit on a branch is not live until it is
  merged. GitHub Pages is a mirror.
- **Pages takes one to a few minutes** after the merge. If
  `poc-verify.mjs --page-url` fails with 404 straight after, wait two minutes and
  run it again; do not re-push.
- **`staging.datarakshaq.com` does not point at Pages yet.** Until DNS and the
  Pages custom domain are set up, give out the `quicklend.staging` URL.
- **GitLab Pages publishes the whole repo root, dot-folders included**
  (`publish: .`), so the skill under `.claude/` is publicly readable there. Never
  put a secret in the skill or in `pocs/`; `.poc-secrets/` is git-ignored and
  never committed. GitHub Pages skips dot-folders: keep everything the page loads
  under `pocs/`, `assets/` or `js/`.

## The piivacy.in environment

- **Some POCs live on piivacy.in, not staging** (`--env piivacy`, or
  `"environment": "piivacy"` in poc.json), when the user says so: platform admin
  at `platform.piivacy.in`, API `api.piivacy.in`, portal `consent.piivacy.in`,
  admin `admin.piivacy.in`. Staging platform credentials do not work there and
  vice versa (a 401 "Invalid credentials" usually means the wrong environment).
- **Its API allows `https://quicklend.piivacy.in`, not `quicklend.staging...`**
  (same GitLab Pages project, different custom domain). Give out
  `https://quicklend.piivacy.in/<slug>.html` and set `publicBaseUrl` to it.
  `config.js` falls back to the POC's own environment on the staging hosts, but
  sign-in from them is blocked by CORS.
- **The demo OTP needs the piivacy API's `DEMO_OTP_ORG_ALLOWLIST`** to include the
  org, exactly as on staging (platform owner change).
