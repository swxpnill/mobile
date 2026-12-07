# TON-62: sign-up, quick unlock and fresh start — exploration and recommendations

Status: decisions taken (§11). Nothing is built yet. Items marked **Decide** in the body are answered in §11; everything else is a recommendation the builder may take as written.

Source of the brief: Notion TON-62. Screens 47–55 on the canvas row "Sign-up & fresh start"; 56–60 described in the card.

## 1. What the current code does (and what that means for this work)

| Area | Today | Consequence |
|---|---|---|
| People | `users` is per tenant: `(tenant_id, mobile)` unique, role on the row, `user_plants` per tenant. There is no global person. | A "person" layer must be added. Every business table points at `users.id`, so **keep `users` as the membership row** and add a global `people` table it references; nothing else in the schema moves. |
| OTP | `request-code` records a challenge for any number but **only sends the SMS when the number has an active account** (`otp.service.ts`). The only provider is the dev one; production refuses it ("OTP SMS is paused"). | Self sign-up means sending to any Indian number: cost and abuse controls become real (§4). **A real SMS provider is a launch blocker for sign-up**, not for building it. |
| Multi-tenant sign-in | Already exists in a basic form: `verify` answers 409 `TENANT_CHOICE_REQUIRED` with the tenant list when a number has several accounts; the client re-sends with `tenantId`. | Replace with: person token after OTP, then `POST /v1/session/tenant`. The 409 path goes away. |
| Refresh tokens | `refresh_tokens(tenant_id, user_id, device_id, ...)`, 60-day, rotating, grace-window retry, **reuse after grace revokes every token of the user**. Bound to a device id the app keeps in SecureStore. | Most of the spec's rotation and reuse detection exists. Changes: scope to **person + device** (not tenant), 30 days sliding, reuse revokes **that device** (spec) rather than every device of the user. |
| `devices` table | Exists, **per tenant**, and is the **push registration** (`push_token`, B4). | Name clash with the spec's devices table. Keep the B4 table as push registration (rename to `push_devices` in the migration, or leave the name and call the new one `person_devices`); add the new person-level table for sessions and "Signed-in phones". |
| App session | `useSession` keeps the refresh token in SecureStore and **refreshes at cold start before any unlock**; with fingerprint on it then shows `locked`. `useIdleLock` locks after 15 min without a touch, only when fingerprint is on. No PIN. | Replace with: no network call before unlock; the token is read from SecureStore only after PIN / biometric success; lock after N minutes **in the background** (default 5). The F1.7 lock code is replaced, not extended. |
| Tour engine | Merged (`apps/mobile/src/onboarding/`, PR #14): `TourTarget`, `targetsStore`, spotlight, `stepsFor(role)`. | The setup guides (53) are new step data plus a "guide" mode (top bar, Save & continue). Good fit. |
| Demo | `transport.ts` builds the mock with `seedOrders: true`; Demo tools, Demo sign-in, `DemoPeopleList`, `api/demo.ts` (reset, switch person, simulate someone else) and references in More, Profile, Sign in, Sheet, the device stores and the vehicle-request queue. 14 files. | Removable in one pass once the app can create its own world. Contract tests already seed their own world; mobile jest tests use `createMockApi({ seedOrders: true })` directly, which can stay (test-only). |
| Copy | There is no `src/copy/` yet; copy lives in screens and `onboarding/*.ts`. | New screens put copy in `apps/mobile/src/copy/` (per the card); existing copy is not moved in this task. |
| GSTIN | `packages/shared/src/gstin.ts` already checks format and check digit. | "Fetch" on day one = that check plus a clear "Live lookup coming soon" state. |

## 2. Quick unlock: findings

### 2.1 PIN hashing speed — the spec's number does not work in pure JS

Measured here with `@noble/hashes` 2.x PBKDF2-SHA256 (dkLen 32):

| Iterations | Node with JIT | Node `--jitless` (closest proxy for Hermes, which has no JIT) |
|---|---|---|
| 10,000 | 42 ms | 1.3 s |
| 50,000 | 85 ms | 12.7 s |
| 100,000 | 152 ms | 28.2 s |

That is on a desktop CPU; a low-end Android phone is several times slower. Hermes is faster than V8-jitless, but not 100×. **"≥100k iterations in pure JS" would make every unlock take seconds to tens of seconds.** `expo-crypto` (SDK 58) has native SHA digests and AES-GCM, but no PBKDF2/scrypt; native KDF packages (`react-native-fast-pbkdf2`, `react-native-quick-crypto`, `expo-crypto-argon2`) are not in Expo Go.

More importantly, **iterations barely matter for a 4-digit PIN**: there are only 10,000 PINs, so anyone holding the salt and hash finds the PIN in at most 10,000 tries whatever the cost per try (at 100k iterations that is minutes on a laptop). OWASP's guidance is the same: a local hash of a short PIN is a convenience lock, and the real protection must come from somewhere else. Here that is:

1. the hash, salt, counter and refresh token live in `expo-secure-store`, which on Android encrypts with a Keystore key that cannot leave the phone (reading them needs the unlocked phone or a rooted one);
2. 5 wrong PINs wipe the session on the phone, and the counter survives restarts;
3. the server side: refresh tokens are device-bound, rotating, reuse-detected, and revocable from "Signed-in phones".

**Recommendation:** PBKDF2-SHA256 via `@noble/hashes`, 16-byte random salt, iteration count **calibrated to about 250–400 ms on a low-end phone** (measured on the emulator and one cheap real phone before fixing the number; expect a few thousand). Store `{v, iterations, salt, hash}` so the count can rise later and the next successful unlock re-hashes. Run it with `pbkdf2Async` so the UI can show the dots filled. Constant-time compare of the 32-byte result. **Decide (D3).**

### 2.2 Gate or wrap the refresh token?

Wrapping (AES-GCM key derived from the PIN, native via `expo-crypto`) protects against someone who can read SecureStore but not run the app. With a 4-digit PIN, that attacker can also brute-force the wrap offline in 10,000 tries, so it adds little and costs a second KDF on every unlock plus a re-wrap on every token rotation. **Recommendation: gate, don't wrap**, in Expo Go. The stronger version comes with a dev build (§2.5).

### 2.3 Biometrics in Expo Go

- `expo-local-authentication` works in Expo Go on Android (fingerprint; face where the phone offers it as a class-3 biometric).
- `expo-secure-store`'s `requireAuthentication` (key usable only after a biometric) **does not work in Expo Go** and is Android-Keystore-backed in a dev build only, so biometric unlock in Expo Go is "prompt succeeded → read SecureStore", not crypto-bound. Acceptable for this milestone; noted for §2.5.
- `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY` is iOS-only in the SDK 58 typings; on Android it is a no-op. Pass it anyway (harmless, right for a later iOS build).
- Enrolled-fingerprint changes can't be detected in Expo Go: as the card says, ask for the PIN once after any biometric error that isn't a cancel.

### 2.4 Hiding content in recent apps

`expo-screen-capture` is in Expo Go; `preventScreenCaptureAsync()` sets FLAG_SECURE, which blanks the recent-apps preview (and blocks screenshots). Some Pixel/Oppo/Vivo phones show a black screen while it is set, so **set it only while locked**, and also draw a blank overlay on `AppState` → `background`/`inactive` (covers the moment before the lock screen mounts). Screenshots of the unlocked app keep working (people share loading details).

### 2.5 What a dev build adds later

Keystore key bound to biometrics (`requireAuthentication`, a CryptoObject) so the refresh token is unreadable without a real fingerprint; detection of new fingerprints (key invalidation); Play Integrity for rooted/emulated phones; real remote push (B4 already supports it). None of this changes the server.

### 2.6 Shared plant phones

The card decides "one phone per person". Today's plant supervisors each have their own number, and the outbox is already per person. **Recommendation:** keep the decision; if a plant later shares a phone, the clean design is "Switch person" on the lock screen that keeps each person's PIN, outbox and device store separate (the stores are already keyed by user id). Not built now.

## 3. Identity and sessions: proposed shape

```
people(id, mobile unique, name, created_at, suspended_at)               -- global, no RLS, only src/auth touches it
users  (= membership) + person_id → people.id                            -- unchanged otherwise; RLS per tenant
invitations(id, tenant_id, mobile, role, plant_ids, invited_by, status, expires_at)   -- RLS per tenant + a security-definer lookup by mobile
person_devices(id = app deviceId, person_id, name, created_at, last_seen_at, revoked_at)   -- global
refresh_tokens: person_id + device_id (tenant_id dropped)
tenants + plan, trial_ends_at (stored, not enforced), setup_dismissed_at
```

- OTP verify → person access token (no tenant claim) + refresh token. Allowed routes with a person token: `/v1/me` (tenants, invitations), `POST /v1/tenants`, invitation accept/decline, `POST /v1/session/tenant`, devices, sign-out.
- `POST /v1/session/tenant {tenantId}` → a tenant access token (15 min). Refresh returns a new pair for the **same tenant** the request names (`refresh` body gains `tenantId?`), so switching business never needs a new refresh token and never asks for the PIN (card).
- `GET /v1/me` → `{ person, tenants: [{id, name, role, plantIds, lastUsedAt}], invitations, setup: {done[], dismissed} }` (setup only for the current tenant).
- Last owner cannot leave or be demoted (`LAST_OWNER` already exists for users).
- Suspend/remove a person in a business: revoke that person's devices **only if they have no other active membership**; otherwise the next tenant token for that business is refused (403 → app returns to 51). **Decide (D5)** — the card says "revokes the device", which would also sign them out of their other businesses.

## 4. Sign-up abuse

Recommendation (all configurable, in `settings`/env, enforced in both backends):

- OTP: keep today's per-number lock (5 failures → 15 min) and 30 s resend; add **per number 5 sends/hour and 10/day**, **per device id 10/day**, **per IP 30/hour** (the API's rate limiter already exists for `/v1/auth/*`).
- Businesses: **5 per person** (card's suggestion); 6th → 422 `TENANT_LIMIT`.
- Spam/test businesses: store `created_via: 'self'`, flag tenants with no company after 30 days for cleanup (a script, not a console).
- Only Indian mobiles (`normalizeIndianMobile`) — already the case.

## 5. Recovery and owners

- **More than one owner per business: yes** (the role already allows it; `LAST_OWNER` already guards the last one). The setup guide's "invite team" step should suggest adding a second owner or city staff.
- **Owner lost phone, same number:** new phone → OTP → PIN; old phone revoked from "Signed-in phones" on the new one. Works with the design as is.
- **Owner changed number:** another owner changes it in Users (with "Confirm it's you"); with no second owner, support-assisted transfer (a documented manual DB procedure for now). Recovery email: not recommended for launch (another verification channel to build and support).
- **Owner transfer:** promote someone to owner, then the old owner may leave. No special flow.

## 6. Setup guide

- **Skippable steps: yes, but only steps 2 (plant), 5 (brokers or transporters) and 6 (team).** A skipped step shows "Skipped · Add later" and counts as done for "x of 7". Steps 1, 3, 4, 7 are needed to place an order. Store skips with the dismissed state: `setup: {done[], skipped[], dismissed}`. A trader with no plant: orders need a sub-order per company, and dispatch needs a plant, so "no plants" means no dispatch, which the app cannot do today. **Decide (D4)** whether skipping the plant is allowed at all.
- **Excel import during setup:** not now. It was dropped from F5 by the client; the guide makes manual entry quick, and import is a separate feature with its own validation UI. Revisit after first real businesses report their master counts.
- **GSTIN Fetch:** format + check digit now (exists). Live lookup later behind `POST /v1/gstin/lookup` on the server (key never on the phone), cached per GSTIN; providers exist (GST verification APIs from Cashfree, Perfios, eKYC vendors and others, roughly ₹0.5–a few ₹ per call, pricing unverified). Offline: the check-digit result plus "Fetch when online".

## 7. Invitations

- Invites stay in-app (the invited number sees them after OTP), **plus a WhatsApp share** of a plain message with the Play Store link and "sign in with +91 …" (reuses the Request vehicle pattern: `wa.me`, no provider, no cost). SMS invites need the SMS provider; later.
- **Deep links:** `tonnage://invite/<id>` (and an https link once there is a domain). After unlock, the router opens 50 with that invitation first. Add to `isAllowedDeepLink`.
- Invitations expire after 7 days; re-invite renews.

## 8. Trial, plans, admin console, analytics

- Store `plan` (`trial`), `trial_ends_at` (creation + 60 days) on tenants now; enforce nothing.
- **No platform admin console for launch**: a few `apps/api/src/scripts/` commands (list tenants, suspend tenant, transfer owner) are enough at this size.
- Analytics: no SDK. Record setup milestones as server events (`activity` rows: `tenant.created`, `setup.step_done`, `setup.dismissed`), which already sit in Postgres and are queryable; the drop-off funnel is one SQL query.

## 9. Demo removal and development

Removing the sample world from the app also removes what developers use to test (switch person, offline, latency, armed failures). **Recommendation:** release builds have no demo code paths at all; **dev builds in mock mode keep a trimmed "Developer tools" screen** (offline, latency, armed failure, "load the sample business" into an empty mock) behind `__DEV__`, never shown in a client build. The sample world stays in `packages/shared/src/fixtures` for tests and that dev loader. **Decide (D2).**

## 10. Size and order

This is the largest task since F3: a new identity model in both backends, eight new routes, a new lock system, 14 screens, seven guides, seven empty states and the demo removal. **Recommendation: four pull requests**, each green on its own, on `feat/signup-fresh-start-*` branches cut from `main` after B4 merges:

1. **Identity:** people / memberships / person devices / invitations / tenant session, in shared schemas, the mock, the API (migration moves today's users onto people), contract suite "M5 identity" (refresh rotation, reuse detection, device revoke, two-business isolation). App: 47–51, Choose/Switch business.
2. **Quick unlock:** 56–60, Security settings, auto-lock, Confirm it's you, FLAG_SECURE; replaces F1.7's lock. Mostly app, plus `GET/DELETE /v1/devices`.
3. **Fresh start:** setup status on `/v1/me`, 52–55, guides as data on the tour engine, empty states.
4. **Demo removal and docs:** empty world in the app, dev-only tools, CLAUDE.md.

**Decide (D1).**

## 11. Decisions (answered 2026-12-01)

- **D1 Delivery: four PRs**, in the order of §10, each on its own branch from `main` **after B4 merges**.
- **D2 Demo tools: dev builds only.** Release and client builds have no demo paths; `__DEV__` + mock mode keeps a trimmed "Developer tools" screen (offline, latency, armed failure, load the sample business into an empty mock).
- **D3 PIN hash: calibrated PBKDF2-SHA256** (`@noble/hashes`, async), iterations set so an unlock takes about 300 ms on a low-end phone, measured on the emulator and one cheap phone in PR 2; stored with its parameters so it can be raised. Security rests on Keystore-encrypted SecureStore, the 5-try wipe and server-side device revoke.
- **D4 Skippable steps (builder's call, change if wrong):** steps 5 (brokers or transporters) and 6 (team) may be skipped; plant is required, because dispatch needs one. "x of 7" counts skipped as done.
- **D5 Suspension: only that business.** Suspending or removing a person refuses their next tenant token for that business (the app returns to Choose business, or to 48 if none is left); their device is revoked only when they have no other active membership. "Sign out of this phone" and device revoke still sign the whole phone out.
- **Open, not blocking the build:** an SMS provider before self sign-up goes live in production.
