# Email + password sign-in (TON-65) — design

Status: draft for approval · 2026-12-09 · branch `feat/email-auth`
Source request: the TON-65 brief (Notion card TON-65) · canvas rows "Email sign-in" (E1–E5) and "Sign-up & fresh start" (47–51).

## 1. Why

Going live needs a sign-in that works without an SMS provider. Phone OTP needs DLT registration and a paid SMS
gateway; email codes are free at our volume. People sign in with **email + password**; the mobile number stays on
the profile for Call and WhatsApp. Google sign-in is an option behind a flag.

## 2. Goals, non-goals, anti-goals

Goals
- A new email signs up → verifies → sets a PIN or phone lock → creates a business → lands on setup at 0/7.
- An invited email signs up (or signs in) and sees its invitation.
- Forgot password resets by emailed code and signs out every other phone.
- Brute force is slowed (lockout, rate limits) and accounts are not revealed (same answers for known and unknown emails).
- Phone OTP is removed: the phone routes, screens and tables go; email is the only way in (plus Google).
- Every rule lives in the contract suite and runs green on the mock and the API.

Non-goals (this card)
- Changing the email of an account (later card; nothing here may assume it never changes).
- Emailing invitations (owner tells staff; the invite shows when they sign in). Noted as a follow-up.
- Passkeys, magic links, 2FA, iOS.

Anti-goals (failure even if it "works")
- Anyone can tell from the app or the API whether an email has an account.
- An account someone else created with your email (never verified) can be taken over later ("pre-hijacking").
- Passwords, codes or tokens in logs, AsyncStorage or analytics.
- Quick unlock (PIN / fingerprint, sync while locked) behaves differently from today.

## 3. Constraints

- The contract suite defines done for both backends; a behaviour change starts with a contract test (CLAUDE.md).
- `packages/shared` and `packages/mock-api` import nothing native: the mock runs inside the app (Hermes), so it
  cannot use Argon2's native binding.
- Expo Go only for development. Native Google Sign-In cannot run there.
- Spec numbers: integer, IST time zone; tokens, devices and refresh rotation from TON-62 stay as they are.
- `feat/sign-up-page` (81 commits) is not on `main` yet; this branch starts from it. DATA-1
  (`chore/remove-sample-data`, in progress) touches the same fixtures and seed: merge order to agree.

## 4. Approaches considered

| | Approach | Trade-offs | Verdict |
|---|---|---|---|
| A | Email code only (passwordless) | Smallest; every sign-in waits for an email | Earlier proposal; superseded by the brief |
| B | **Email + password, email code to verify and reset; Google behind a flag** | Fast daily sign-in, works offline from email; we own password storage, lockout and reset | **Chosen (the brief)** |
| C | Google only | One tap; needs a dev build, Google Cloud setup and (for Credential Manager) the paid tier of `@react-native-google-signin` | Kept as the flagged option of B |

## 5. Design

### 5.1 Identity and data (API migration 0013, mock store v4)

`people`
- add `email text` (unique on `lower(email)`; stored trimmed and lowercased), `email_verified_at`, `password_hash`,
  `password_changed_at`, `google_sub` via `person_identities` (below).
- `email` and `mobile` are both required (NOT NULL). `mobile` is a profile field, **not unique, not used to sign in**
  (the unique `people_mobile_key` is dropped). Decided 2026-12-09: no migration for phone-only people (the API has
  never been deployed, so none exist outside dev data); migration 0013 deletes people without an email (dev data only)
  and the seed recreates the sample world with emails.
- **My call (deviation from the brief):** failed-login counters and locks live in `login_throttle(email, failures,
  locked_until, updated_at)`, keyed by the normalised email **whether or not an account exists**, instead of
  `people.failed_logins/locked_until`. Reason: "N tries left" and the 15-minute lock must behave identically for
  unknown emails, or the counter reveals which emails have accounts.

`email_codes(id, email, purpose verify|reset, code_hash, expires_at, attempts, used_at, device_id, sent_at)`
- One live code per (email, purpose); a new send replaces it. TTL 10 min, 5 attempts per code, resend after 30 s.
- Reuses the OTP engine (`otp.service.ts`: HMAC-SHA256 hashing with a server secret, constant-time compare,
  row lock per email, send limits), retargeted from mobile to (email, purpose). `otp_challenges` and `otp_sends`
  are dropped in PR 2, with the phone routes.

`person_identities(provider 'google', subject, person_id, email, created_at)` — unique (provider, subject).

`users` (memberships and invitations)
- add `email` (lowercased). An invitation matches a person by **verified** email (`person_invitations(p_email)`).
- `users.mobile` stays as the contact number; on accept it is filled from the person's mobile.
- In a tenant, `EMAIL_EXISTS` replaces `MOBILE_EXISTS` for invites; two memberships may share a mobile.

RLS: as today, the app role reaches `people`, `person_identities`, `email_codes` and `login_throttle` only through
security-definer functions in `rls.sql`.

### 5.2 Routes (schemas in `packages/shared/src/schemas/auth.ts`; contract suite M8; `apiVersion` 0.9.0)

All are `public: true` except change password (`person: true`). Every sign-in answer is today's `VerifyResponse`
(person token pair + session with memberships and invitations), so the app's routing (`nextAccountRoute`) is reused.

| Route | Answer | Notes |
|---|---|---|
| `POST /v1/auth/register {name,email,mobile,password,deviceId}` | 201 `{ resendAfterSeconds }` | Same answer for every email. New → create unverified person, send verify code. **Existing unverified → overwrite name, mobile and password, send a new code** (pre-hijack defence: an unproven account belongs to whoever proves the email). Existing verified → send "You already have an account" email. The password is hashed on every path (equal timing). |
| `POST /v1/auth/verify-email {email,code,deviceId,deviceName?}` | 200 `VerifyResponse` | Marks verified, signs this phone in. Wrong 401 `CODE_INVALID`, expired 401 `CODE_EXPIRED`, 5 wrong 429 `CODE_LOCKED`. |
| `POST /v1/auth/verify-email/resend {email,deviceId}` | 202 | Same answer for every email; 429 `RESEND_TOO_SOON` inside 30 s. |
| `POST /v1/auth/login {email,password,deviceId,deviceName?}` | 200 `VerifyResponse` | Wrong or unknown → 401 `INVALID_CREDENTIALS { triesLeft }`; 10th failure → 423 `LOGIN_LOCKED` + `Retry-After` (15 min). Unknown emails run a dummy Argon2 verify. Right password on an unverified account → 403 `EMAIL_UNVERIFIED` and a code is sent (only after the password matched, so it reveals nothing). |
| `POST /v1/auth/password/forgot {email,deviceId}` | 202 | Always 202. Sends a reset code only to an existing account. |
| `POST /v1/auth/password/reset {email,code,newPassword,deviceId,deviceName?}` | 200 `VerifyResponse` + `{ signedOutPhones }` | Revokes every other phone's refresh tokens, clears the login lock, marks the email verified (the code proved it), sends "password changed". |
| `POST /v1/auth/password/change {current,new}` | 200 `{ signedOutPhones }` | Person route. **My call:** also signs out other phones, matching E5's warning; sends "password changed". Wrong current → 401 `INVALID_CREDENTIALS` (counts toward the lock). |
| `POST /v1/auth/google {idToken,nonce,deviceId,deviceName?}` | 200 `VerifyResponse` or 200 `{ needsMobile: true, signupToken }` | Only when `AUTH_GOOGLE=1`, else 404. `google-auth-library` `verifyIdToken` (signature, `aud` = our **web** client id, `iss`, `exp`) + nonce (SHA-256 of the app's raw nonce, single use, 10 min) + `email_verified`. Find by `sub`; else link to the person with that **verified** email; if that person is unverified, link and **clear its password** (pre-hijack); else a new person, who still owes a mobile: the answer is `needsMobile` with a 10-minute signup token, and `POST /v1/auth/google/complete {signupToken,mobile,deviceId}` creates the person and signs in. |
| `POST /v1/auth/request-code`, `/verify` (phone) | removed | Kept through PR 1 so the app keeps working; deleted in PR 2 with the phone screens (no flag, no 410 period). |

**Verify codes are bound to a phone (added 2026-12-09 after the Task 3 review).** A verify code belongs to the
`deviceId` of the request that caused it: a register (which also sets the pending name, mobile and password), or a
login with the right password on an unverified account. `verify-email` from any other device answers 401
`CODE_INVALID`, and `resend` from any other device answers exactly as for an unknown email (202 or the same 429 window,
no send). Why: without it, an attacker who re-registers a victim's pending email sets their own password, and the code
then mailed to the victim would sign the victim into an account the attacker knows the password of. Honest cost: a
person who registers on one phone must verify on that phone (or register again on the other).

**Decoy codes (added 2026-12-09 after the Task 6 review).** Wherever a request would issue a code but none is mailed
(forgot for an unknown email; register for an email that is already verified; resend for an unknown or verified email,
or from a phone that does not hold the pending code), the server stores a decoy code row exactly like a real one
(random code, hashed, bound to the requesting phone for verify, 10 min, 5 attempts) and sends nothing. Code rows are
kept per (email, purpose, phone): a real code replaces the real codes of other phones, a decoy only its own phone's
row, so a stranger's request never touches the owner's code (amended 2026-12-10). Wrong-code answers (`CODE_INVALID`, then `CODE_LOCKED` on the 5th, `CODE_EXPIRED` after 10 min) are then the
same for every email. A decoy can never succeed: its code is never revealed, and a match on a decoy for an unknown
email or a verified account must still be refused (no person to verify or reset).

**Per-IP limits behind a proxy.** `TRUST_PROXY` is `off` (default) or a hop count (`1`, `2`); never "trust all", so a
client cannot choose its own address with `X-Forwarded-For`.

**A mobile is never identity (PR 1, until phone OTP is removed).** Register and `PATCH /v1/me/person` set a mobile
nobody has proven, so such a person is marked `mobile_unproven`; phone OTP and the mobile branch of invitation
matching (offer and accept) skip marked people (phone OTP then creates a separate phone-only person). Seeded people's
mobiles count as proven. The flag and the mobile branch are removed with phone OTP (Task 14).

Rate limits (429 `RATE_LIMITED` + `Retry-After`): register and forgot per email 3/h, per device 10/h, per IP 20/h;
login per IP 50/h; code checks 5 per code. Per-IP limits are API-only (`TRUST_PROXY` off or a hop count; the mock has no IP), so
their contract tests run against the API target only.

### 5.3 Security

- Passwords: Argon2id via `@node-rs/argon2`, OWASP baseline m = 19 MiB (19456 KiB), t = 2, p = 1; PHC string
  stored, so parameters can rise later (rehash on login when they change).
- The mock cannot load native Argon2: it uses `@noble/hashes` scrypt (low cost) behind the same `PasswordHasher`
  interface. Only the API's hasher is security-relevant.
- Codes: 6 digits from `crypto.randomInt`; HMAC-SHA256 with `CODE_SECRET`; constant-time compare.
- Nothing secret is logged: pino redaction paths for `password`, `newPassword`, `current`, `code`, `idToken`,
  tokens. A test asserts the log stream never contains a submitted password or code.
- Email normalisation: trim + lowercase. No Gmail dot or plus stripping (other providers differ).
- Dev and test: `EMAIL_PROVIDER=log` and a fixed `DEV_EMAIL_CODE` (default `123456`, like today's OTP) so contract
  tests are deterministic; `loadEnv` refuses `log` and the fixed code when `NODE_ENV=production`.

### 5.4 Password rules (shared, pure: `packages/shared/src/rules/password.ts`)

`passwordProblems(pw, { name, email, oldPassword? })` → list of failed rules; used live in E2/E5 and enforced by the
server (422 `VALIDATION` with `details.password`). Rules: ≥ 8 characters (max 128); not in the bundled common /
leaked list (top 10,000, shipped as a compact sorted list in shared, ~75 KB); does not contain the name parts
(≥ 3 letters) or the email's local part; differs from the old one (reset/change). No forced symbols (NIST SP 800-63B).
Strength bar: 4 segments from length and variety, display only (no zxcvbn: too heavy for the bundle).

### 5.5 Email sending

`EmailSender` interface in the API (`services/email/`), `EMAIL_PROVIDER = log | smtp | resend`:
- `log`: prints the message (code included) to the server log; dev and test only.
- `smtp`: Nodemailer, works with Gmail (app password, ~500/day) or any SMTP relay.
- `resend`: Resend HTTP API (free tier ~3,000/month, 100/day); needs SPF, DKIM, DMARC on the sending domain.
Sent after commit (`ctx.afterCommit`), never while a row lock is held. Plain text + simple HTML templates:
verify code, reset code, "you already have an account", "your password was changed".
The mock keeps sent emails in memory; Demo tools / a dev-only toast shows the latest code.

### 5.6 App

Routes in `(auth)`: `get-started` (47, the new entry), `sign-in` (E1), `create-account` (E2), `verify-email` (E3),
`forgot-password` (E4), `reset-password` (E5). The phone sign-in, verify and sign-up screens are deleted (PR 2);
`feat/sign-up-page`'s `SignUpScreen` is replaced by E2 + 49 (its pure flow helpers are reused where they fit).
Google's "finish sign-up" asks only for the mobile (`needsMobile`), then routes like any sign-in.

- After verify or login: `VerifyResponse` → existing `nextAccountRoute` (invitations → 50, several → 51, one →
  Welcome → Home, none → 48). A fresh sign-in still runs `SetupGate` (PIN or phone lock) before the business.
- 48 shows "{email} verified"; "Check again" refetches the session's invitations. 49 shows an account card (initials,
  name, email, mobile) and only "Business group name". 50 subtitle "Invites sent to {email}". 51 "Signed in as {email}";
  Sign out → E1.
- E3 / E5 code input: one hidden `TextInput` (`autoComplete="one-time-code"`, `textContentType="oneTimeCode"`,
  number pad) under six drawn cells, so paste and autofill fill all boxes; submits on the 6th digit. "Open email
  app" uses `expo-intent-launcher` (`ACTION_MAIN` + `CATEGORY_APP_EMAIL`; in Expo Go), falling back to hiding the button.
- Forms: keyboard types, autocomplete (`username`, `email`, `new-password`, `current-password`, `one-time-code`),
  Enter moves to the next field, busy state and double-tap guard on submit, errors announced
  (`accessibilityLiveRegion` / `AccessibilityInfo.announceForAccessibility`).
- The last email (never the password) is kept in SecureStore (`tonnage.auth.lastEmail`) to prefill E1.
- Quick unlock unchanged; "signed out to OTP" paths (5 wrong PINs, plant-role lock removed) go to E1.
- Profile: email read-only, mobile editable (`PATCH /v1/me/person {mobile}`; copies to the person's memberships).
  Settings → Security: Change password (inside `useConfirmIdentity`).
- Users → Invite: Email (required) + Mobile (required, contact). Setup guide Team step gains the email field target.
- Google button on 47 and E1 only when `AUTH_GOOGLE` (app config) is on **and** not in Expo Go
  (`Constants.executionEnvironment !== 'storeClient'`); the native module is required lazily so Expo Go never loads it.
- Copy in `src/copy/auth.ts`; tokens and ui kit as everywhere.

### 5.7 No migration; sample data

- Decided 2026-12-09: switch straight to email. No "Add your email" screen, no `AUTH_PHONE_OTP` flag, no 410 period.
  The phone sign-in, verify and sign-up screens and routes are deleted in PR 2.
- Seed, fixtures and the sample world: every person gets `<first>.<last>@acme.example` (reserved domain) and the
  dev password `tonnage-dev-123` (dev/test only; the API seed refuses to run in production). "Sign in as a sample
  person" stays. The mock's storage key moves to `tonnage.mockState.v4` (old keys deleted on start), so phones drop
  their old phone-only world.

## 6. Delivery (one branch, three PRs)

1. **PR 1 — Backend and contract** (shared, mock, API migration 0013, email sender, contract M8, harness signs in by
   email). Phone routes still answer so the current app keeps working. `apiVersion` 0.9.0.
2. **PR 2 — App and phone removal** (47, E1–E5, 48–51 changes, invite by email, profile, change password; delete the
   phone screens, routes, `otp_*` tables and their contract tests). `apiVersion` 0.10.0.
3. **PR 3 — Google** (server route + contract on both backends with a stub verifier; app button through
   `@react-native-google-signin/google-signin` Universal Sign In = Android Credential Manager, loaded only in a real
   build; an EAS `development` profile to test it). Needs: Google Cloud OAuth clients (web + Android with the signing
   key's SHA-1) and the library licence (see 5.8).

### 5.8 Google: which library (decided 2026-12-09: "best production-level")

Google has deprecated the legacy Google Sign-In in `play-services-auth` and points apps to Credential Manager.
Options for the app:

| Library | Android API | Cost | Verdict |
|---|---|---|---|
| `@react-native-google-signin/google-signin` free tier | legacy GSI (deprecated) | free | No: built on the API being removed |
| `@react-native-google-signin/google-signin` **Universal Sign In** | Credential Manager | paid licence (~$89/yr per its pricing page; free for some EAS customers) | **Chosen:** the library Expo's guide recommends, maintained, documented nonce support, Expo config plugin |
| `react-native-nitro-google-signin` | Credential Manager | MIT | Fallback if the licence is refused: newer and smaller community, needs Nitro Modules |

The server side does not depend on the choice (it verifies Google's ID token), so switching libraries later only
touches the app's `googleSignIn.ts` adapter. Expo Go never loads the module (lazy `require`, hidden button).

## 7. Tests

Contract (both backends unless noted): register new / existing verified / existing unverified (overwrite);
verify right, wrong, expired, 5 wrong; resend too soon; login success, wrong with `triesLeft`, unknown email
identical to wrong password, lock at 10 and release after 15 min, unverified (403 + code sent); forgot always 202 and
no difference for unknown; reset signs out other phones and clears the lock; change password; invitation accepted
only by the matching verified email; rate limits (per-IP: API only); Google
(flag on: sub, link by verified email, unverified link clears password; flag off: 404) with a stub verifier.
Unit: `passwordProblems`, `normalizeEmail`, Argon2 round trip and rehash, no secrets in logs.
Jest: each screen's validation and error states, code paste fills all boxes, routing after verify (4 cases),
Google hidden in Expo Go, a11y audit and dark-theme checks over the new screens.

## 8. Calls I made (please check)

1. Failed-login counters keyed by email in their own table (5.1), not on `people`.
2. Re-registering an unverified email overwrites it; Google linking to an unverified account clears its password.
3. Change password also signs out other phones.
4. Completing a reset marks the email verified.
5. Fixed dev code `123456` in dev/test for both backends; the mock also shows it in a dev toast.
6. Mock hashes with scrypt, API with Argon2id.
7. No new code-input library; one hidden input with drawn cells.
8. Email providers: log, SMTP (Gmail works) and Resend; the client picks at deploy.
9. A new person arriving through Google still owes a mobile (required on every profile): one small "Add your mobile"
   step (`needsMobile`), drawn with E2's mobile field. The canvas has no screen for it.
10. After E5 Save, this phone stays signed in (the canvas copy and the reset's answer) and shows "Password changed",
    instead of the brief's return to E1.

## 9. Decided with the user (2026-12-09)

- No migration for phone-only people: switch straight to email.
- Google: the production-level choice is Credential Manager via Universal Sign In (5.8); the client buys the licence
  and creates the Google Cloud OAuth clients before PR 3's app part can be tested.
