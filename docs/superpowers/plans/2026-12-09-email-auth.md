# Email + password sign-in (TON-65) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace phone-OTP sign-in with email + password (email codes to verify and reset), with Google sign-in behind a flag, on the mock and the API.

**Architecture:** Contract tests first (`packages/contract-tests`, suite M8), shared zod schemas and pure password rules in `packages/shared`, the same behaviour in `packages/mock-api` (scrypt) and `apps/api` (Argon2id, Postgres, RLS through security-definer functions). Every sign-in answers today's `VerifyResponse`, so the app's account routing (`completeVerify`, `nextAccountRoute`) is reused. Three PRs on `feat/email-auth`: backend, app + phone removal, Google.

**Tech Stack:** TypeScript, zod 4, Fastify 5 + Drizzle + Postgres 16, `@node-rs/argon2`, Nodemailer, Resend HTTP API, `google-auth-library`, Expo SDK 58 / Expo Router, `expo-intent-launcher`, `@react-native-google-signin/google-signin` (Universal Sign In), vitest, jest + RNTL 14.

**Spec:** `docs/superpowers/specs/2026-12-09-email-auth-design.md` (read it first; section numbers below refer to it).

## Global Constraints

- Email normalisation: `trim()` then `toLowerCase()`; no Gmail dot or plus stripping. Passwords are never trimmed.
- Password rules: ≥ 8 and ≤ 128 characters; not in the bundled top-10,000 common list; no name part of ≥ 3 letters and not the email's local part (case-insensitive); differs from the old one on reset/change. No forced symbols.
- Argon2id: memoryCost 19456 KiB, timeCost 2, parallelism 1; PHC string stored.
- Codes: 6 digits, TTL 10 min, 5 attempts per code, resend after 30 s; HMAC-SHA256 with `CODE_SECRET` (≥ 32 chars); constant-time compare. Dev/test fixed code `DEV_EMAIL_CODE` = `123456`.
- Login lock: 10 failures per email → 423 `LOGIN_LOCKED`, `Retry-After` 900 s; counters keyed by email whether or not an account exists.
- Rate limits: register and forgot per email 3/h, per device 10/h, per IP 20/h; login per IP 50/h → 429 `RATE_LIMITED` + `Retry-After`.
- Windows are half-open (a 10-minute code is expired at exactly 600 000 ms), as in today's OTP.
- Same answer for known and unknown emails on register, resend and forgot; `EMAIL_UNVERIFIED` only after the password matched.
- Never log passwords, codes, ID tokens or tokens; nothing auth-related in AsyncStorage.
- Sample world emails `<first>.<last>@acme.example`, dev password `tonnage-dev-123` (dev/test only).
- `apiVersion`: 0.9.0 after PR 1, 0.10.0 after PR 2, 0.11.0 after PR 3 (`apps/api/package.json` `version`).
- Copy in `apps/mobile/src/copy/auth.ts`; colours only from tokens; every new screen passes `test/a11y/audit.ts` and the dark-theme test.
- Conventional Commits with scope; tests first; scripts work in Git Bash and PowerShell.

## Review Focus

1. **An email typed differently** (`" Rahul.Mehta@ACME.example "` at sign-in after registering lowercase) must reach the same account → contract case in Task 2 (`login normalises the email`).
2. **A code pasted with spaces or a dash** ("482 913", "482-913", copied with a trailing newline) must fill all six boxes and submit once → jest case in Task 8 (`CodeInput keeps only digits from a paste`).
3. **Double tap on Create account / Save new password** must create one account and send one email → jest busy-guard cases in Tasks 10 and 11; contract case in Task 2 (`register twice within 30 s sends one code and answers 201 both times`).
4. **The app killed between E2 and E3**: signing in later with the right password must land on E3 with a fresh code, not a dead end → contract case in Task 2 (`unverified login sends a code`), jest routing case in Task 9.
5. **A password with spaces at either end** must work exactly as typed (no trimming) on register, login and reset → contract case in Task 2 (`password is not trimmed`).

---

## PR 1 — Backend and contract

### Task 1: Shared schemas, email and password rules, error codes

**Files:**
- Create: `packages/shared/src/email.ts`, `packages/shared/src/email.test.ts`
- Create: `packages/shared/src/rules/password.ts`, `packages/shared/src/rules/password.test.ts`, `packages/shared/src/rules/commonPasswords.ts` (generated; see Step 3)
- Create: `scripts/build-common-passwords.mjs`
- Modify: `packages/shared/src/schemas/auth.ts`, `packages/shared/src/schemas/session.ts`, `packages/shared/src/schemas/users.ts`, `packages/shared/src/schemas/me.ts`, `packages/shared/src/errors.ts`, `packages/shared/src/rules/index.ts`, `packages/shared/src/index.ts`, `packages/shared/src/schemas/schemas.test.ts`

**Interfaces:**
- Produces: `normalizeEmail(raw: string): string`; `emailInputSchema` (zod: trims, lowercases, `z.email()`, max 254); `passwordProblems(pw: string, ctx: { name?: string | null; email?: string | null; oldPassword?: string }): PasswordProblem[]` with `type PasswordProblem = 'length' | 'common' | 'personal' | 'same'`; `passwordStrength(pw: string): 0 | 1 | 2 | 3 | 4`; `isCommonPassword(pw: string): boolean`; `passwordSchema` (string 8–128, no trim); `registerBodySchema {name, email, mobile, password, deviceId}`; `verifyEmailBodySchema {email, code, deviceId, deviceName?}`; `resendEmailCodeBodySchema {email, deviceId}`; `loginBodySchema {email, password, deviceId, deviceName?}`; `forgotPasswordBodySchema {email, deviceId}`; `resetPasswordBodySchema {email, code, newPassword, deviceId, deviceName?}`; `changePasswordBodySchema {current, new}`; `registerResponseSchema {resendAfterSeconds}`; `resetResponseSchema` = `verifyResponseSchema.extend({ signedOutPhones: z.number().int().min(0) })`; `changePasswordResponseSchema {signedOutPhones}`; `invalidCredentialsDetailsSchema {triesLeft}`; `personSchema` gains `email: z.email()` (mobile stays); `inviteUserBodySchema` gains `email: emailInputSchema` (mobile stays, required); `userSchema` gains `email`; `updatePersonBodySchema {mobile}`.
- New error codes in `errors.ts`: `INVALID_CREDENTIALS` "Email or password is incorrect", `LOGIN_LOCKED` "Too many tries. Try again later, or reset your password", `EMAIL_UNVERIFIED` "Confirm your email first. We sent you a code", `CODE_INVALID` "That code is not right", `CODE_EXPIRED` "That code has expired", `CODE_LOCKED` "Too many wrong codes. Ask for a new one", `RESEND_TOO_SOON` "Please wait before asking for a new code", `EMAIL_EXISTS` "A user with this email already exists", `GONE` "This is no longer available".

- [ ] **Step 1: Write the failing tests**

`email.test.ts`: `normalizeEmail(' Rahul.Mehta@ACME.example ')` → `'rahul.mehta@acme.example'`; `'a.b+x@gmail.com'` stays `'a.b+x@gmail.com'`; `emailInputSchema.safeParse('no-at-sign').success` false.
`password.test.ts`: `passwordProblems('short1', {})` contains `'length'`; `passwordProblems('password123', {})` contains `'common'`; `passwordProblems('rajesh-steel-9', { name: 'Rajesh Agrawal' })` contains `'personal'`; `passwordProblems('xk7-mill-sun', { email: 'xk7@x.in' })` contains `'personal'`; `passwordProblems('bilet-billet-2026', { oldPassword: 'bilet-billet-2026' })` contains `'same'`; `passwordProblems('steel-raipur-26', { name: 'Rajesh Agrawal', email: 'rajesh@agrawalgroup.in' })` is `[]`; `passwordProblems(' spaced pass ', {})` is `[]` and `passwordSchema.parse(' spaced pass ')` keeps the spaces; a 129-character password has `'length'`; `passwordStrength('steel-raipur-26') >= 3`.
`schemas.test.ts`: `registerBodySchema.parse({ name: 'Rajesh', email: ' R@X.IN ', mobile: '98261 00012', password: 'steel-raipur-26', deviceId })` gives `email: 'r@x.in'`, `mobile: '+919826100012'`; `inviteUserBodySchema` refuses a body without `email`.

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --filter @tonnage/shared exec vitest run src/email.test.ts src/rules/password.test.ts src/schemas/schemas.test.ts`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement**

`scripts/build-common-passwords.mjs <source.txt>` writes `commonPasswords.ts` as one exported string of the top 10,000 lowercased entries joined by `\n` (from SecLists `Common-Credentials/10k-most-common.txt`, MIT; note the source in a header comment); `isCommonPassword` lowercases and checks a `Set` built lazily. Add the schemas, the error codes, and re-export from the package index.

- [ ] **Step 4: Run the tests and typecheck**

Run: `pnpm --filter @tonnage/shared exec vitest run` then `pnpm typecheck`
Expected: shared tests PASS; typecheck shows errors only where `personSchema.email` / `inviteUserBody.email` are now required (mock, API, app). Fix call sites that only need a type (fixtures types) here; behaviour comes in Tasks 3–7.

- [ ] **Step 5: Commit** — `feat(shared): email and password rules, email-auth schemas and error codes`

### Task 2: Contract suite M8 and the harness signs in by email

**Files:**
- Create: `packages/contract-tests/src/suites/email-auth.contract.ts`
- Modify: `packages/contract-tests/src/harness.ts` (`personSignIn`, `signIn`, `ContractFixtures.createTenant`, `ContractTarget.capabilities`), `packages/contract-tests/src/index.ts` (`M8_SUITES`, `CONTRACT_SUITES`), every suite that passes a mobile to `signIn` (they switch to `SAMPLE_PEOPLE.<x>.email`), `packages/shared/src/fixtures/sample-world.ts` (each person gets `email`; export `DEV_PASSWORD = 'tonnage-dev-123'`)

**Interfaces:**
- Produces: `personSignIn(t, email: string, deviceId?: string, password = DEV_PASSWORD): Promise<VerifyResponse>` (POST `/v1/auth/login`); `signIn(t, email, deviceId?, tenantId?)` unchanged otherwise; `registerAndVerify(t, { name, email, mobile, password }, deviceId?): Promise<VerifyResponse>`; `createTenant` returns `ownerEmail` (unique per call, `owner-<n>@tenant.example`) beside `ownerMobile`; `capabilities.ipRateLimits: boolean` (API true, mock false); `M8_SUITES = [emailAuth]`.
- Consumes: Task 1 schemas.

- [ ] **Step 1: Write the suite** (`describe('M8 email auth')`), one `it` per line, asserting status, code and body schema:
  - `register answers 201 and the dev code verifies` → `verify-email` 200 `VerifyResponse`, `session.person.email` normalised, `tenants` empty.
  - `register an existing verified email answers the same 201 and sends no code` (verify with `123456` → 401 `CODE_INVALID`).
  - `register an existing unverified email replaces its name, mobile and password` (second register's password logs in after verify; the first's gives `INVALID_CREDENTIALS`).
  - `register twice within 30 s sends one code and answers 201 both times`.
  - `verify wrong code 401 CODE_INVALID; 5 wrong 429 CODE_LOCKED; then the right code is refused until a new one`.
  - `verify at exactly 10:00 is 401 CODE_EXPIRED` (advance 600 000 ms).
  - `resend inside 30 s is 429 RESEND_TOO_SOON; after 30 s 202; unknown email 202`.
  - `login works for the sample owner and returns one tenant`.
  - `login normalises the email` (`' Rahul.Mehta@ACME.example '`).
  - `password is not trimmed` (register `' spaced pass 9 '`; login with `'spaced pass 9'` → 401).
  - `wrong password 401 INVALID_CREDENTIALS with triesLeft 9, 8, …`; `unknown email answers exactly like a wrong password` (same status, code, `triesLeft` sequence).
  - `10th failure 423 LOGIN_LOCKED with retry-after 900; right password refused while locked; works at 15:00`.
  - `unverified login with the right password is 403 EMAIL_UNVERIFIED and sends a code; wrong password is 401`.
  - `forgot answers 202 for known and unknown emails`; `reset with the code signs in this phone, signs out the other phone (its refresh 401) and clears the lock`; `reset refuses the old password as new (422 VALIDATION details.newPassword)`; `reset marks an unverified email verified`.
  - `change password needs the current one (401 INVALID_CREDENTIALS) and signs out other phones`.
  - `an invitation is offered only to the person whose verified email matches` (owner invites `new@x.example`; a person registered as `other@x.example` sees none; `new@x.example` after verify sees it and can accept; before verify, login is 403).
  - `invite refuses an email already in the business (409 EMAIL_EXISTS)`.
  - `per-IP limits` (skip unless `capabilities.ipRateLimits`): 21st register from one IP in an hour → 429 with `retry-after`.
- [ ] **Step 2: Switch the harness and every suite to email sign-in; run on the mock** — `pnpm --filter @tonnage/contract-tests exec vitest run` → M8 FAIL (routes missing); M1–M7 FAIL at sign-in (expected until Task 3).
- [ ] **Step 3: Commit** — `test(contract-tests): M8 email auth; harness signs in by email`

### Task 3: Mock API

**Files:**
- Create: `packages/mock-api/src/handlers/email-auth.ts`, `packages/mock-api/src/password.ts`, `packages/mock-api/src/email-outbox.ts`
- Modify: `packages/mock-api/src/store.ts` (state v8: `PersonRec` gains `email`, `emailVerifiedAt`, `passwordHash`, `passwordChangedAt`; new `emailCodes`, `loginThrottle`, `personIdentities`; `ensurePerson` by email), `people.ts`, `handlers/users.ts` (invite by email, `EMAIL_EXISTS`), `handlers/session.ts` (invitations by verified email), `handlers/me.ts` (`PATCH /v1/me/person`), `fixtures.ts` (`createTenant` owner email), `controls.ts` (`lastEmail(to)` for Demo tools), `index.ts` (routes), `apps/mobile/src/api/transport.ts` (`MOCK_STORAGE_KEY = 'tonnage.mockState.v4'`, v3 added to legacy keys)

**Interfaces:**
- Produces: `PasswordHasher { hash(pw): Promise<string>; verify(hash, pw): Promise<boolean> }` (mock: `@noble/hashes` scrypt N=2^12, r=8, p=1, 16-byte salt, `scrypt$<salt>$<hash>`); `EmailOutbox.sent: { to; kind: 'verify' | 'reset' | 'exists' | 'password_changed'; code?: string; at }[]`; `api.controls.lastEmail(to): SentEmail | null`.
- Routes (all `public: true` except change: `person: true`; register/verify/login/reset `transactional: false`, like OTP, so refusals are recorded): the table in spec 5.2.

- [ ] **Step 1: Run M8 on the mock** — fails (from Task 2).
- [ ] **Step 2: Implement** the handlers following spec 5.2; reuse the OTP code engine's shape from `handlers/auth.ts` keyed by `(email, purpose)`; dev code always `123456`; per-IP limits not implemented in the mock.
- [ ] **Step 3: Run** `pnpm --filter @tonnage/contract-tests exec vitest run` → all suites PASS on the mock (phone OTP cases in `auth.contract.ts` still pass: those routes stay until Task 14).
- [ ] **Step 4: Run** `pnpm --filter @tonnage/mock-api exec vitest run` → PASS (update the mock's own tests that sign in by mobile).
- [ ] **Step 5: Commit** — `feat(mock-api): email + password sign-in, email codes, invitations by email`

### Task 4: API data (migration 0013, schema, RLS functions, seed)

**Files:**
- Create: `apps/api/drizzle/0013_email_auth.sql` (via `pnpm --filter @tonnage/api db:generate`, then hand-edit the data part)
- Modify: `apps/api/src/db/schema/people.ts`, `auth.ts`, `users.ts`; `apps/api/src/db/rls.sql`; `apps/api/src/db/seed.ts`; `apps/api/test/migrate.test.ts` (or the existing migration test)

**Interfaces:**
- Produces tables per spec 5.1: `people.email text not null` (unique index on `lower(email)`), `email_verified_at`, `password_hash`, `password_changed_at`, `mobile` not null and **not unique** (drop `people_mobile_key`); `email_codes`; `login_throttle(email pk, failures int, locked_until, updated_at)`; `person_identities(provider, subject, person_id, email, created_at)` unique `(provider, subject)`; `users.email text` with unique `(tenant_id, lower(email))` among active rows.
- Security-definer functions (grant execute to `tonnage_app`, revoke from public): `auth_person_by_email(p_email)`, `auth_create_person(p_id, p_email, p_name, p_mobile, p_hash, p_now)`, `auth_update_unverified_person(...)`, `auth_set_password(p_person, p_hash, p_now)`, `auth_mark_verified(p_person, p_now)`, `auth_email_code_*` (issue, lock row, consume), `auth_login_throttle_*` (read for update, fail, clear), `person_invitations(p_email, p_now)` (replaces the mobile version), `auth_link_identity(...)`.
- Migration data: delete people without an email and their devices and refresh tokens (dev data only; comment why), then `set not null`.

- [ ] **Step 1: Write the failing test** `apps/api/test/email-auth-schema.test.ts`: as `tonnage_app`, `select * from people` is refused; `auth_person_by_email('RAHUL.MEHTA@acme.example')` returns the seeded owner; inserting two people whose emails differ only in case fails on the unique index; `person_invitations` finds an invite by email and not by mobile.
- [ ] **Step 2: Run** `pnpm --filter @tonnage/api exec vitest run test/email-auth-schema.test.ts` → FAIL.
- [ ] **Step 3: Implement** the schema, migration, functions; seed sets `email` and `password_hash` (Argon2 of `DEV_PASSWORD`, Task 5's hasher) for every sample person and refuses to run when `NODE_ENV=production`.
- [ ] **Step 4: Run** the test and `pnpm --filter @tonnage/api exec vitest run test/org.test.ts` → PASS.
- [ ] **Step 5: Commit** — `feat(api): email identity tables, codes, login throttle (migration 0013)`

### Task 5: API password hashing, email sender, env

**Files:**
- Create: `apps/api/src/auth/password.ts`, `apps/api/src/services/email/sender.ts`, `apps/api/src/services/email/templates.ts`, `apps/api/src/services/email/log.ts`, `smtp.ts`, `resend.ts`
- Modify: `apps/api/src/env.ts`, `apps/api/src/server.ts` (`REDACT` paths), `apps/api/package.json` (deps `@node-rs/argon2`, `nodemailer`, `@types/nodemailer`), `apps/api/.env.example` / `README`
- Test: `apps/api/test/password.test.ts`, `apps/api/test/email-sender.test.ts`, `apps/api/test/env.test.ts`, `apps/api/test/no-secrets-in-logs.test.ts`

**Interfaces:**
- Produces: `createPasswordHasher(): PasswordHasher` (same interface as the mock's) plus `needsRehash(hash): boolean`; `EmailSender { send(msg: { to: string; kind: EmailKind; code?: string; name?: string | null }): Promise<void> }`, `createEmailSender(env, log): EmailSender`; `renderEmail(kind, data): { subject; text; html }`.
- Env: `EMAIL_PROVIDER: 'log' | 'smtp' | 'resend'` (default `log`), `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `RESEND_API_KEY`, `CODE_SECRET` (≥ 32), `DEV_EMAIL_CODE` (default `123456`), `TRUST_PROXY` (`off` or a hop count, e.g. `1`; never trust all). `loadEnv` throws in production for `EMAIL_PROVIDER=log`, for a missing provider secret, and never uses `DEV_EMAIL_CODE` there.

- [ ] **Step 1: Write the failing tests**: Argon2 round trip (`verify(hash('steel-raipur-26'), 'steel-raipur-26')` true, wrong false, hash starts `$argon2id$v=19$m=19456,t=2,p=1$`); `needsRehash` true for a `m=4096` hash; `loadEnv({ NODE_ENV: 'production', EMAIL_PROVIDER: 'log', … })` throws; `resend` sender posts to `https://api.resend.com/emails` with bearer key (fetch stubbed); `renderEmail('verify', { code: '482913' })` text contains `482913` and "expires in 10 minutes"; a request to `/v1/auth/login` with password `steel-raipur-26` leaves no `steel-raipur-26` in the captured pino stream.
- [ ] **Step 2: Run** `pnpm --filter @tonnage/api exec vitest run test/password.test.ts test/email-sender.test.ts test/env.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Templates are plain: subject "Your Tonnage code: 482913", one short paragraph, the code large, "If you didn't ask for this, ignore this email." No links.
- [ ] **Step 4: Run** → PASS (the log test passes in Task 6, once the route exists; mark it `it.todo` until then).
- [ ] **Step 5: Commit** — `feat(api): Argon2id passwords, email sender (log, SMTP, Resend), env`

### Task 6: API auth routes

**Files:**
- Create: `apps/api/src/auth/email-code.service.ts`, `apps/api/src/auth/login.service.ts`, `apps/api/src/routes/emailAuth.ts`
- Modify: `apps/api/src/server.ts` (register routes, `trustProxy` from `TRUST_PROXY`: off or a hop count), `apps/api/src/auth/people.ts` (`ensurePerson` by email; `loadSession` invitations by email), `apps/api/src/auth/tokens.ts` (`revokeOtherDevices(tx, personId, keepDeviceId, now): Promise<number>`)

**Interfaces:**
- Produces: `createEmailCodeService({ db, env, email, hasher })` with `issue(email, purpose, deviceId, now)` and `check(email, purpose, code, now): Promise<'ok' | Refusal>`; `createLoginService(...)` with `register`, `verifyEmail`, `resend`, `login`, `forgot`, `reset`, `change`. Codes are sent via `ctx.afterCommit`; refusals commit their counters (the OTP service's `Refusal` pattern). Unknown-email login runs `hasher.verify(DUMMY_HASH, password)`.
- Per-IP limits with `@fastify/rate-limit` route config (`keyGenerator` = `req.ip`), off when `RATE_LIMIT=off` except where a test turns it on.

- [ ] **Step 1: Run M8 against the API** — `pnpm --filter @tonnage/api exec vitest run test/contract.test.ts -t "M8"` → FAIL.
- [ ] **Step 2: Implement** the routes per spec 5.2 and the services above; wire `M8_SUITES` into `apps/api/test/contract.test.ts`; enable `it` for the log test from Task 5.
- [ ] **Step 3: Run** `pnpm --filter @tonnage/api exec vitest run test/contract.test.ts` → M1–M8 PASS; `test/no-secrets-in-logs.test.ts` PASS.
- [ ] **Step 4: Commit** — `feat(api): register, verify email, login, forgot, reset and change password`

### Task 7: API invitations, users and profile by email; PR 1 wrap-up

**Files:**
- Modify: `apps/api/src/services/users.ts`, `apps/api/src/routes/users.ts`, `apps/api/src/services/identity.ts`, `apps/api/src/routes/me.ts`, `apps/api/test/policy-matrix.test.ts` (new routes), `apps/api/package.json` (`version` 0.9.0), `CHANGELOG.md`, `CLAUDE.md` (Identity paragraph: person by email; email env; M8)

**Interfaces:**
- Produces: invite stores `users.email`; accept requires `person.email = users.email` and `email_verified_at` not null; `PATCH /v1/me/person {mobile}` (person route) updates `people.mobile` and the person's memberships' `users.mobile`.

- [ ] **Step 1: Run** the M8 invitation and `EMAIL_EXISTS` cases against the API → FAIL (if not already passing from Task 6).
- [ ] **Step 2: Implement**; add the new routes to the generated permission matrix; money-leak test still green.
- [ ] **Step 3: Run the whole repo** — `pnpm lint && pnpm typecheck && pnpm test` → PASS (the app still signs in by phone; its jest tests are untouched in PR 1).
- [ ] **Step 4: Commit** — `feat(api): invitations by email, mobile on the profile; apiVersion 0.9.0`; open PR 1.

## PR 2 — App and phone removal

### Task 8: App building blocks

**Files:**
- Create: `apps/mobile/src/copy/auth.ts`, `apps/mobile/src/api/hooks/auth.ts`, `apps/mobile/src/auth/lastEmail.ts`, `apps/mobile/src/ui/CodeInput.tsx`, `apps/mobile/src/ui/PasswordField.tsx`, `apps/mobile/src/ui/PasswordRules.tsx`, `apps/mobile/src/auth/openEmailApp.ts`
- Modify: `apps/mobile/package.json` (`expo-intent-launcher` via `npx expo install`)
- Test: `apps/mobile/test/auth-parts.test.tsx`

**Interfaces:**
- Produces: `CodeInput({ value, onChange, onComplete, length = 6, error?, testID })` (one hidden `TextInput`: `keyboardType="number-pad"`, `autoComplete="one-time-code"`, `textContentType="oneTimeCode"`, `maxLength` 6 after cleaning; six drawn cells; `onComplete` once per full code); `PasswordField({ label, value, onChangeText, autoComplete: 'current-password' | 'new-password', … })` with the eye toggle ("Show password" / "Hide password"); `PasswordRules({ password, name, email, oldPassword?, rules: ('length' | 'common' | 'personal' | 'same')[] })` with the 4-segment bar from `passwordStrength` and a polite live region; `getLastEmail(): Promise<string | null>`, `setLastEmail(email)` (SecureStore key `tonnage.auth.lastEmail`); `openEmailApp(): Promise<boolean>` (`IntentLauncher.startActivityAsync('android.intent.action.MAIN', { category: 'android.intent.category.APP_EMAIL', flags: 268435456 })`, false on error); hooks `useRegister`, `useVerifyEmail`, `useResendCode`, `useLogin`, `useForgotPassword`, `useResetPassword`, `useChangePassword` over `api(...)` without auth (like today's verify).

- [ ] **Step 1: Write the failing tests**: `CodeInput keeps only digits from a paste` ("482 913\n" → six cells `4 8 2 9 1 3`, `onComplete('482913')` called once; "482-913" same); `PasswordRules` shows three ticks for `steel-raipur-26` with name Rajesh Agrawal; the eye toggles `secureTextEntry` and its label; `setLastEmail` writes SecureStore, never AsyncStorage (spy both).
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/auth-parts.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat(mobile): code input, password field and rules, email-auth hooks`

### Task 9: 47 Get started and E1 Sign in

**Files:**
- Create: `apps/mobile/src/screens/auth/GetStartedScreen.tsx`, `apps/mobile/src/screens/auth/EmailSignInScreen.tsx`, `apps/mobile/app/(auth)/get-started.tsx`, `apps/mobile/app/(auth)/sign-in.tsx` (replaces the phone screen's route)
- Modify: `apps/mobile/app/index.tsx` (signed-out → `/get-started`), `apps/mobile/src/screens/account/enter.ts` (`completeVerify` also calls `setLastEmail`)
- Test: `apps/mobile/test/email-sign-in.test.tsx`

**Interfaces:**
- Consumes: Task 8 parts and hooks; `completeVerify(router, verified)`.
- Behaviour: E1 prefilled from `getLastEmail()`; `INVALID_CREDENTIALS` → "Email or password is incorrect. {n} tries left before a 15-minute pause."; `LOGIN_LOCKED` → "Too many tries. Try again in {m} min, or reset your password." (m from `Retry-After`, rounded up); `EMAIL_UNVERIFIED` → `/verify-email?email=…&from=sign-in`; Google button rendered only via `showGoogleButton()` (returns false until Task 16).

- [ ] **Step 1: Write the failing tests** (mock transport): sign in as the sample owner by email lands on Home through Welcome; wrong password shows "9 tries left"; 10 wrong shows the lock message with "15 min"; an unverified account goes to E3 (`unverified login routes to verify`); the submit button ignores a second press while busy; screens pass `auditScreen` and dark-theme checks.
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/email-sign-in.test.tsx` → FAIL.
- [ ] **Step 3: Implement** with copy from the canvas (47, E1) in `copy/auth.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat(mobile): Get started and email sign-in (canvas 47, E1)`

### Task 10: E2 Create account and E3 Verify email

**Files:**
- Create: `apps/mobile/src/screens/auth/CreateAccountScreen.tsx`, `apps/mobile/src/screens/auth/VerifyEmailScreen.tsx`, `apps/mobile/app/(auth)/create-account.tsx`, `apps/mobile/app/(auth)/verify-email.tsx`
- Test: `apps/mobile/test/create-account.test.tsx`

**Interfaces:**
- Consumes: `useRegister`, `useVerifyEmail`, `useResendCode`, `completeVerify`, `isNewPerson`.
- Behaviour: E2 fields name, email, mobile (+91 prefix), password + rules, confirm with match tick; Create enabled only when `passwordProblems` is empty and confirm matches; E3 shows "Code expires in m:ss" counting from the send (10:00), "resend in 0:ss" (30 s), "Wrong email? Change it" → back to E2 with fields kept (router params, password excluded), auto-submit on the 6th digit, "Open email app" hidden when `openEmailApp` resolves false.
- Routing after verify (all four, via `completeVerify`): invitations → `/invitations`; several businesses → `/choose-business`; one → Welcome → Home; none → `/new-here`. `SetupGate` runs before the business as today.

- [ ] **Step 1: Write the failing tests**: a new email registers, verifies with `123456` and lands on New here; an invited email (`fixtures` invite) lands on Invitations; double press on Create sends one register; expiry text reads "9:59" after 1 s (pinned `Date.now`); Change it keeps name, email and mobile; a11y and dark checks.
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/create-account.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat(mobile): create account and verify email (canvas E2, E3)`

### Task 11: E4 Forgot password and E5 Set new password

**Files:**
- Create: `apps/mobile/src/screens/auth/ForgotPasswordScreen.tsx`, `apps/mobile/src/screens/auth/ResetPasswordScreen.tsx`, `apps/mobile/app/(auth)/forgot-password.tsx`, `apps/mobile/app/(auth)/reset-password.tsx`
- Test: `apps/mobile/test/reset-password.test.tsx`

**Interfaces:**
- Behaviour: E4 always moves to E5 after Send code (same message for every email); E5 warning "For safety, you'll be signed out on your other {n} phones. This phone stays signed in." with n from `GET /v1/devices` count − 1 when known, else "your other phones"; Save → this phone is signed in with the reset's answer (canvas: "This phone stays signed in") through `completeVerify`, with toast "Password changed". Decided call: the brief's "→ E1 with a success toast" would throw away the session the server just issued and contradict the canvas copy.

- [ ] **Step 1: Write the failing tests**: forgot for an unknown email still reaches E5; reset with `123456` and a new password signs this phone in and shows "Password changed"; after sign-out, the old password fails and the new one signs in; "same as old" shows the `same` rule unticked; busy guard.
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/reset-password.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat(mobile): forgot and reset password (canvas E4, E5)`

### Task 12: Account screens 48–51, sign-out paths

**Files:**
- Modify: `apps/mobile/src/screens/account/NewHereScreen.tsx`, `CreateBusinessScreen.tsx`, `InvitationsScreen.tsx`, `ChooseBusinessScreen.tsx`, `apps/mobile/src/copy/account.ts`, `apps/mobile/src/auth/session.ts` and `src/auth/unlock/*` (every "signed out to OTP" target becomes `/sign-in`)
- Test: `apps/mobile/test/account-screens.test.tsx`, `apps/mobile/test/lock-screen.test.tsx`

**Interfaces:**
- Behaviour per spec 5.6: 48 "{email} verified" chip, "Check again" refetches the session; 49 account card (initials, name, email, mobile) and only "Business group name"; 50 "Invites sent to {email}"; 51 "Signed in as {email}", Sign out → `/sign-in`; 5 wrong PINs and plant-role lock removal → `/sign-in`.

- [ ] **Step 1: Update the tests** to the canvas copy and the new targets → FAIL.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run** `pnpm --filter mobile exec jest test/account-screens.test.tsx test/lock-screen.test.tsx` → PASS.
- [ ] **Step 4: Commit** — `feat(mobile): account screens show the email; sign-out goes to email sign-in`

### Task 13: Invite by email, profile, change password, setup guide

**Files:**
- Modify: `apps/mobile/src/screens/admin/InviteScreen.tsx`, `UserDetailScreen.tsx`, `UsersScreen.tsx` (show email), `apps/mobile/src/screens/ProfileScreen.tsx` / `ProfileCard.tsx` (email read-only, mobile editable), `apps/mobile/src/screens/security/SecurityScreen.tsx` (Change password row → sheet or screen `app/(app)/change-password.tsx`, guarded by `useConfirmIdentity`), `apps/mobile/src/onboarding/guides.ts` (team step `fieldTargets` gains `email`)
- Test: `apps/mobile/test/admin-screens.test.tsx`, `security-screen.test.tsx`, `guide-forms.test.tsx`

- [ ] **Step 1: Write the failing tests**: inviting without email shows the field error and the guide reopens the Email card; `EMAIL_EXISTS` shows on the Email field; changing password asks Confirm it's you, then shows "Signed out on 1 other phone"; editing mobile on Profile saves and shows the new number.
- [ ] **Step 2: Run** the three test files → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat(mobile): invite by email, profile mobile, change password`

### Task 14: Remove phone sign-in; PR 2 wrap-up

**Files:**
- Delete: `apps/mobile/src/screens/SignInScreen.tsx`, `VerifyScreen.tsx`, `apps/mobile/src/screens/account/SignUpScreen.tsx`, `signUpFlow.ts`, `apps/mobile/app/(auth)/verify.tsx`, `sign-up.tsx`, their tests (`sign-in.test.tsx`, `sign-up*.test.*`); phone handlers in `packages/mock-api/src/handlers/auth.ts`; `apps/api/src/auth/otp.service.ts`, `otp-provider.ts`, the phone routes in `apps/api/src/routes/auth.ts`; phone cases in `packages/contract-tests/src/suites/auth.contract.ts` (keep refresh/sign-out cases)
- Create: `apps/api/drizzle/0014_drop_phone_otp.sql` (drop `otp_challenges`, `otp_sends`)
- Modify: `apps/mobile/src/screens/DemoSignInScreen.tsx` / `DemoPeopleList.tsx` (sample people sign in by email + `DEV_PASSWORD`), `apps/mobile/src/api/demo.ts` (Demo tools shows the last emailed code), `apps/api/src/env.ts` (drop `OTP_PROVIDER`, `DEV_OTP_CODE`), `apps/api/package.json` 0.10.0, `CHANGELOG.md`, `CLAUDE.md` (Signing in section: email table, `tonnage-dev-123`, no OTP), `README.md`

- [ ] **Step 1: Delete, then run everything** — `pnpm lint && pnpm typecheck && pnpm test` → PASS; `pnpm --filter @tonnage/api exec vitest run test/contract.test.ts` → M1–M8 PASS.
- [ ] **Step 2: Emulator check** (CLAUDE.md "Run the app"): Reset demo data; Get started → Create account (new email) → code `123456` → PIN → Create business → Home setup 0/7; sign out; Sign in as `rahul.mehta@acme.example` / `tonnage-dev-123`; Forgot → reset → sign in with the new password. Record a GIF or screenshots for the PR.
- [ ] **Step 3: Commit** — `feat!: email is the only sign-in; remove phone OTP (apiVersion 0.10.0)`; open PR 2.

## PR 3 — Google

### Task 15: Google sign-in on both backends

**Files:**
- Create: `packages/mock-api/src/handlers/google-auth.ts`, `apps/api/src/auth/google.ts`, `apps/api/src/routes/googleAuth.ts`, `apps/api/drizzle/0015_google_nonce.sql` (`google_nonces(nonce_hash pk, expires_at, used_at)`, `google_signups(token_hash pk, sub, email, name, expires_at)`)
- Modify: `packages/contract-tests/src/harness.ts` (`ContractTarget.google?: { issue(claims: { sub; email; email_verified; name?; nonce }): string }` — the target's stub verifier accepts tokens it issued), `packages/contract-tests/src/suites/email-auth.contract.ts` (Google cases), `packages/shared/src/schemas/auth.ts` (`googleBodySchema {idToken, nonce, deviceId, deviceName?}`, `googleAnswerSchema` = `verifyResponseSchema` or `{ needsMobile: true, signupToken, email, name }`, `googleCompleteBodySchema {signupToken, mobile, deviceId, deviceName?}`), `apps/api/src/env.ts` (`AUTH_GOOGLE`, `GOOGLE_WEB_CLIENT_ID`), `apps/api/package.json` (`google-auth-library`, version 0.11.0)

**Interfaces:**
- Produces: `GoogleVerifier { verify(idToken: string): Promise<{ sub; email; emailVerified; name: string | null; nonce: string | null }> }`; API `createGoogleVerifier(env)` (google-auth-library `verifyIdToken({ idToken, audience: GOOGLE_WEB_CLIENT_ID })`, `iss` in `accounts.google.com | https://accounts.google.com`); tests inject a stub. Nonce check: the token's `nonce` = SHA-256 hex of the raw nonce the app sent, unused, under 10 min; the raw nonce is stored hashed and marked used.

- [ ] **Step 1: Write the contract cases** (skip unless `t.google`): `flag off → 404`; `known sub signs in`; `verified email of a password account links and signs in, password still works`; `unverified password account is linked and its password cleared (old password → 401)`; `new Google user answers needsMobile, complete with a mobile signs in with tenants []`; `email_verified false → 401 INVALID_CREDENTIALS`; `reused nonce → 401`; `signupToken expires at 10:00`.
- [ ] **Step 2: Run** on both targets → FAIL.
- [ ] **Step 3: Implement** spec 5.2's Google row.
- [ ] **Step 4: Run** → PASS on mock and API.
- [ ] **Step 5: Commit** — `feat: Google sign-in behind AUTH_GOOGLE (mock and API)`

### Task 16: Google button in the app (real builds only)

**Files:**
- Create: `apps/mobile/src/auth/googleSignIn.ts`, `apps/mobile/src/screens/auth/AddMobileScreen.tsx`, `apps/mobile/app/(auth)/add-mobile.tsx`, `apps/mobile/eas.json` (`development` profile: `developmentClient: true`, `distribution: internal`, env `EXPO_PUBLIC_AUTH_GOOGLE=1`)
- Modify: `apps/mobile/app.json` (`@react-native-google-signin/google-signin` config plugin), `apps/mobile/package.json` (`npx expo install @react-native-google-signin/google-signin`, licensed Universal Sign In per its install docs), `GetStartedScreen.tsx`, `EmailSignInScreen.tsx`
- Test: `apps/mobile/test/google-button.test.tsx`

**Interfaces:**
- Produces: `showGoogleButton(): boolean` (`process.env.EXPO_PUBLIC_AUTH_GOOGLE === '1' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient`); `signInWithGoogle(): Promise<{ idToken: string; nonce: string } | null>` — lazily `require`s the module (never imported at the top level), makes a random raw nonce (`expo-crypto`), passes its SHA-256 to Google, returns the raw one for the server; null on cancel.

- [ ] **Step 1: Write the failing tests**: Expo Go (`executionEnvironment = 'storeClient'`) shows no Google button even with the flag; flag off shows none; with a stubbed `googleSignIn` in a bare environment, `needsMobile` routes to Add mobile, and completing it lands on New here; jest never loads the native module (mock it to throw on import and assert the Expo Go render does not crash).
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/google-button.test.tsx` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `pnpm lint && pnpm typecheck && pnpm test` → PASS.
- [ ] **Step 5: Device check (needs the client's Google Cloud OAuth clients and the licence):** `eas build --profile development --platform android`, install, Continue with Google → Add mobile → New here. If the clients or licence are not ready, the PR states that this check is pending and the flag stays off.
- [ ] **Step 6: Commit** — `feat(mobile): Continue with Google in real builds`; update `CHANGELOG.md` and `CLAUDE.md` (Google, the dev-build exception to "Expo Go only"); open PR 3.
