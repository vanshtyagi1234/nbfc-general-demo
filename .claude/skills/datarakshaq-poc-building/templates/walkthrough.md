# <Client name>: DataRakshaq POC walkthrough

<!-- Fill every <...>. Hand this to the person presenting the demo. Do not commit
     it with the owner password in it: give the password separately. -->

**Demo page:** <https://staging.datarakshaq.com/<slug>.html>
**Built from:** <document name>, <date received>
**Environment:** DataRakshaq staging. Not a live service; demo data only.

## Logins

| What | Where | Sign in with |
|---|---|---|
| Demo page | <page URL> | nothing: open it in a fresh private window |
| Admin console | https://admin.staging.datarakshaq.com | <owner email>, password given separately |
| Consent and rights portal | https://consent.staging.datarakshaq.com/<orgId>/login | a demo person's phone, OTP `123456` |
| Counter (operator) | https://admin.staging.datarakshaq.com/assist/login | <operator phone>, OTP `123456` |

## Demo people

| Name | Phone | Use for |
|---|---|---|
| <name> | <+91…> | <journey A> |
| <name> | <+91…> | <journey B> |

## Before each run

1. Open the demo page in a **new private window** (old sign-ins last 24 hours).
2. Press **Restart demo** in the ribbon at the bottom if the page was used before.
3. Have the admin console open in a second window, signed in.

## Journey A: <title from the document, section n>

| Step | Document says | Do this | You should see |
|---|---|---|---|
| 1 | <cookie banner> | Answer the cookie banner | Banner closes |
| 2 | <consent for mobile number> | Press <button>, tick 18+, *I Agree & Continue* | Mobile number screen |
| 3 | <Pending Consent in admin> | Admin console → Consent → Pending | A pending record, no principal yet |
| 4 | <OTP> | Pick <name>, OTP `123456` | Signed in; the pending record is now Linked |
| … | | | |

## Journey B: <title>

| Step | Document says | Do this | You should see |
|---|---|---|---|
| 1 | | | |

## Journey C: <title>

| Step | Document says | Do this | You should see |
|---|---|---|---|
| 1 | | | |

## What was set up

- Organisation `<orgId>`: <n> purposes, notice <version>, <n> consent profiles
  (<codes>), <n> demo people, <n> operators, cookie banner.
- Spec: `pocs/<slug>/poc.json`; ids: `pocs/<slug>/state.json`.

## Not covered / differences from the document

- <anything the platform does differently from the document, and why>
- <any step not walked, and what would prove it>
