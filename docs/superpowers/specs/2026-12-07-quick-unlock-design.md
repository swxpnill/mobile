# TON-62 PR 2: Quick unlock with the phone's own lock — design

Status: approved (2026-12-07), with sync while locked (§5.6, §7.1). Replaces the PIN-first design of screens 56–60 on the TON-62 card and decision D3 of `docs/superpowers/plans/signup-fresh-start.md` (D3 now applies only to the fallback Tonnage PIN).

## 1. Intent

People open Tonnage many times a day. An OTP each time is too slow and costs an SMS, and today's lock (F1.7) is weak: it is off by default, it only fingerprints after 15 idle minutes, it never falls back to the phone's PIN, and it **refreshes the login with the server before asking**. So a stolen, unlocked phone gets a fresh session before anyone is checked.

The owner's decision (2026-12-07): **Tonnage unlocks the way the phone unlocks.** Face or fingerprint, falling back to the phone's own PIN, pattern or password, all handled by Android. Tonnage keeps no second secret of its own for most people. Where a phone has no screen lock at all:

- **Owner and city staff** (they see prices, dues and ledgers) **must** set a phone screen lock before they can use Tonnage.
- **Plant head and supervisor** may instead set a **4-digit Tonnage PIN**.
- Nobody gets in with nothing.

### Goals

1. A signed-in person reopens Tonnage with one face, fingerprint or phone-PIN check. There is no OTP, and it works offline.
2. No network call for the app, and no read of the refresh token by the app, before a successful unlock. The one exception is the sync-only path (§5.6), which never reaches the screens.
2a. A supervisor's saved weighments keep syncing while Tonnage is locked, using a **sync-only token** the server limits to the sync routes (§7.1).
3. Auto-lock after the app has been in the background for the chosen time (default 5 minutes).
4. Owner and city staff can't use Tonnage on a phone without a screen lock.
5. "Confirm it's you" before risky actions, for owner and city staff.
6. Settings → Security: how this phone unlocks, auto-lock time, Tonnage PIN (when used), signed-in phones with sign-out per phone, and "Sign out of this phone".
7. Revoking a phone (from another phone) signs it out at its next refresh.
8. The app's content is hidden in the recent-apps view while locked.

### Non-goals (this PR)

- Hardware-bound keys (a refresh token only a real fingerprint can decrypt, Keystore `setUserAuthenticationRequired`). That needs a development build, and the app is Expo Go only. It's the documented upgrade path (§11).
- Detecting a newly enrolled fingerprint (needs key invalidation, again a dev build).
- Shared plant phones / "switch person" on the lock screen (D: one phone per person).
- Root or emulator detection, Play Integrity.
- iOS. The design works on iOS, but only Android is tested.

### Anti-goals (a failure even if it "works")

- Any path past the lock without a check, for example by killing and reopening the app, the back button, a deep link, a notification tap, or a background sync.
- A supervisor unable to unlock offline at a weighbridge.
- An owner locked out of their own business with no way back except support (OTP must always remain the way back).
- Tonnage storing anything from which the phone's own PIN could be learned (it never sees it).

## 2. Constraints

- Expo Go only (`CLAUDE.md`). Allowed: `expo-local-authentication`, `expo-secure-store`, `expo-crypto` (already installed), `expo-screen-capture` (in Expo Go, to be added). No native modules.
- Tokens: access token 15 minutes, memory only. Refresh token 60 days, rotating, bound to a device id, in SecureStore (Android Keystore-encrypted). Unchanged from PR 1.
- One device id per install (`tonnage.device`), already sent with verify and refresh. The server already records phones in `person_devices` (API) and revokes refresh tokens per phone (`revokeDevice`, reuse detection).
- Contract tests first, the mock and the API to the same contract, `packages/shared` free of React Native.
- Copy in `src/copy/`, colours from tokens, 44 dp touch targets, TalkBack labels (a11y audit runs over every screen).

## 3. Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | **Gate the stored login with the OS check.** A local state machine allows reading the refresh token only after `authenticateAsync` succeeds (device credential allowed), or after the Tonnage PIN verifies. | Works in Expo Go and offline. Protection rests on Android's lock screen, Keystore-encrypted SecureStore and server-side revoke. A rooted phone with the app's storage can bypass the gate. | **Chosen.** |
| B | Hardware-bound key: SecureStore `requireAuthentication` wraps the refresh token so only a biometric can decrypt it. | Strongest, but doesn't work in Expo Go, and it has biometric-only edge cases (no fallback to device PIN on older Androids). | Upgrade path for a dev build (§11). |
| C | Server-side step-up: each unlock proves itself to the server (challenge signed by a device key). | Breaks offline unlock for supervisors (anti-goal). Needs device keys, i.e. B anyway. | Rejected. |

The owner chose A's behaviour (phone lock first; Tonnage PIN only for plant roles on lockless phones).

## 4. The unlock policy (pure, in `packages/shared`)

`packages/shared/src/unlock/policy.ts`, no React Native, unit-tested with vitest.

```ts
type PhoneSecurity = 'none' | 'secret' | 'biometric';   // from getEnrolledLevelAsync
type LockNeed = 'phone_lock_required' | 'phone_or_pin'; // from the person's roles

function lockNeed(roles: Role[]): LockNeed
// 'phone_lock_required' if any active membership is owner or city_staff, else 'phone_or_pin'.
// A person in two businesses gets the strictest rule (an owner elsewhere still sees money on this phone).

function unlockMethod(input: { security: PhoneSecurity; need: LockNeed; hasTonnagePin: boolean }):
  | { kind: 'phone' }                      // security !== 'none'
  | { kind: 'tonnage_pin' }                // security 'none', need 'phone_or_pin', PIN set
  | { kind: 'set_tonnage_pin' }            // security 'none', need 'phone_or_pin', no PIN yet
  | { kind: 'set_phone_lock' }             // security 'none', need 'phone_lock_required'
```

Rules (each a test):

1. **The phone's lock always wins** when it exists. A plant role with a Tonnage PIN who later sets a phone lock unlocks with the phone, and the Tonnage PIN is deleted after the first successful phone unlock (a stale secret is a liability).
2. **The need is the strictest over all active memberships**, not just the business currently open, because the lock guards the phone, before any business is chosen. It's cached on the phone (`tonnage.unlock.need` in SecureStore) from the last session read, so it holds offline and at a cold start.
3. **Becoming a money role tightens at once.** When a session read (verify, `GET /v1/session`, create business, accept invitation) yields `phone_lock_required` on a lockless phone, the app shows "Set a screen lock" before anything else.
4. **Weakening needs an OTP.** If the phone lock disappears (the person turned it off in Android settings), a plant role can't simply set a Tonnage PIN from a locked state, because there's nothing to prove who they are. The app signs the phone out to OTP, then offers PIN setup. A money role gets "Set a screen lock" with Sign out as the only other way.
5. `secret` (PIN, pattern or password without biometrics) counts as a phone lock. `getEnrolledLevelAsync` `BIOMETRIC_WEAK` and `BIOMETRIC_STRONG` both map to `biometric`. Either way the prompt falls back to the phone's PIN.

Tonnage PIN rules (`packages/shared/src/unlock/pin.ts`): exactly 4 digits; refused: all the same digit, ascending or descending runs (0123…, 9876…, including 1234 and 4321), and the last 4 digits of the person's mobile. Each refusal has its own reason for the hint.

## 5. Session and lock lifecycle (app)

### 5.1 States

`useSession.status` keeps its values. `locked` now means "a stored session exists and hasn't been unlocked on this run". A new store, `useUnlock` (`src/auth/unlock/store.ts`), holds what the lock screen needs:

```
phase: 'idle' | 'prompting' | 'pin' | 'set_pin' | 'set_phone_lock' | 'lockout' | 'error'
method: UnlockMethod; attemptsLeft?: number; failure?: 'not_recognised' | 'cancelled' | 'os_lockout' | 'unavailable'
```

### 5.2 Cold start (`session.init`), changed

Today it reads the refresh token, **refreshes**, then maybe locks. New:

1. Read only the **non-secret markers**: `tonnage.device`, `tonnage.tenant`, `tonnage.person`, `tonnage.unlock.need`, `tonnage.unlock.mode`, plus whether `tonnage.refresh` exists. The existence check is done by the stored `tonnage.session.present = '1'` marker, written with the token, so the token itself isn't read.
2. No stored session → `signedOut`.
3. Stored session → `locked` (always; there's no "unlock off" any more). **No network call.**
4. After unlock succeeds: read the refresh token, then run today's resume logic unchanged (refresh with the 8 s cap; offline or slow → open with the stored session; 401 → signed out; business gone → chooser).

The welcome-back screen (`WelcomeHost`) keeps working: it already runs "after unlock".

### 5.3 Unlock flows

- **Phone** (`kind: 'phone'`): on mount, `authenticateAsync({ promptMessage: 'Unlock Tonnage', disableDeviceFallback: false, cancelLabel: 'Use code instead' })`. Android shows face, fingerprint or the phone's PIN, pattern or password. Results:
  - success → unlock
  - `user_cancel` / `system_cancel` / `app_cancel` → stay locked with [Unlock] to retry
  - `lockout` → "Too many tries. Use your phone's PIN, or wait and try again" ([Unlock] still offered, because Android itself decides)
  - `not_enrolled` / `passcode_not_set` → re-evaluate the policy (the lock was removed: rule 4)
  - anything else → [Unlock] retry, and [Sign in with code]
- **Tonnage PIN** (`kind: 'tonnage_pin'`): a PIN pad. A wrong PIN shakes and shows "3 tries left". The 5th wrong PIN signs out of this phone, deletes the PIN and secure data, and goes to Sign in with "Too many wrong PINs. Sign in again with a code." [Forgot PIN?] → confirm sheet → sign out to OTP → set a new PIN. The OTP is the proof of identity, and the businesses stay joined.
- **Set phone lock** (`kind: 'set_phone_lock'`): "Set a screen lock to use Tonnage", with one line saying why: "You can see prices and payments, so this phone needs a screen lock." [Open phone settings] (`Linking.sendIntent('android.settings.SECURITY_SETTINGS')`, falling back to `Linking.openSettings()`), and [Sign out]. Re-evaluated on every return to the foreground. As soon as a lock exists, the phone prompt runs.

### 5.4 After the OTP (first sign-in on this phone)

Verify → the session is known (roles) → `unlockMethod`:

- `phone`: no extra screen. A one-line toast on the next screen: "Tonnage will unlock with your phone's screen lock."
- `set_tonnage_pin` (screen 56): enter 4 digits, then again; a mismatch shakes and starts over; weak PINs are refused with the reason. Saved, then on into the app.
- `set_phone_lock`: the screen above, before the app opens.

The OTP itself counts as the unlock for that run (no prompt straight after it).

### 5.5 Auto-lock (replaces `useIdleLock`)

- `AppState` → `background` records `backgroundedAt` (memory and SecureStore, so a killed app counts too). On `active`: if `now − backgroundedAt ≥ autoLockMs`, then `lock()`.
- Choices: Immediately (0) / 1 min / **5 min (default)** / 15 min, per phone (`tonnage.unlock.autoLockMs`).
- A cold start is always locked, whatever the time. Killing the app is never a way past the lock.
- System dialogs during unlock (the OS prompt makes the app `inactive`, not `background`) must not re-lock. Only `background` counts.
- Foreground idle no longer locks. The person is holding the phone, and the phone's own screen timeout locks the phone.

### 5.6 What runs while locked

- **Sync keeps running while locked** (owner's decision, 2026-12-07), for people who capture weights (`weighment.capture`: supervisors). It runs through a separate, least-privilege path:
  - The sync engine (foreground 60 s loop, `tonnage-sync` background task, silent `sync` push) asks `syncAuth.getSyncToken()` instead of the session. While unlocked, that's the normal access token. While locked, `syncAuth` reads the refresh token itself and calls `POST /v1/auth/refresh` with `scope: 'sync'`. The server answers with a rotated refresh token (written back to SecureStore as usual) and a **sync-scoped access token** (15 minutes), held in a private module variable that the session store, screens and query client never see.
  - The server accepts a sync-scoped token only on routes marked `sync: true`: `POST /v1/weighments/sync`, `GET /v1/supervisor/tasks` and `GET /v1/supervisor/done-today` (the phone pulls all three). Everything else returns `401 SCOPE` (§7.1). So even a bug in the app can't use it to read orders, money or people.
  - The app's screens, the query cache and every other hook stay locked. The lock screen shows nothing synced.
  - People without `weighment.capture` (owner, city staff, plant head) don't sync while locked: they have no outbox. Their path is never taken (checked by the stored role; the server enforces it again, and a sync-scope refresh for a person with no capture membership in the business is `403`).
  - Refresh rotation is shared with the unlocked path through the existing single-flight `inflight` promise and `epoch` guard, so a locked-sync refresh and an unlock happening together never both rotate the same token (that would trip reuse detection).
- **Push notifications** are still shown by Android (their text is already written to show nothing sensitive). Tapping one opens the lock first, then the deep link (the existing `dismissWelcome` path plus a pending-link holder).
- **Deep links** wait behind the lock the same way.
- **Back button** is swallowed by the lock screen (exists today).

### 5.7 Privacy in recent apps

- `expo-screen-capture`: `preventScreenCaptureAsync('lock')` while `status === 'locked'`, released on unlock. This sets FLAG_SECURE, which blanks the recent-apps thumbnail and blocks screenshots of the lock screen only. Screenshots of the unlocked app keep working, because people share loading details.
- A plain cover view (brand colour plus the "T" logo) drawn when `AppState` becomes `background` or `inactive`. It covers the moment before a lock mounts, since Android snapshots on `background`.

## 6. "Confirm it's you" (screen 60)

`useConfirmIdentity()` → `confirm(reason: string): Promise<boolean>`.

- Owner and city staff only (by `lockNeed`; they always have a phone lock): `authenticateAsync({ promptMessage: reason, disableDeviceFallback: false })`.
- A success is valid for **2 minutes** (memory only), so a run of deletes doesn't prompt each time.
- Other roles: resolves `true` without a prompt, since none of the guarded actions are theirs.
- Guarded actions in this PR, the ones that exist today:
  - order hard delete
  - reversing a ledger payment
  - deactivating or removing a user
  - "Sign out" of another phone in Signed-in phones
- Not yet built, so not wired: deleting the business and changing your own phone number. The hook is ready for them.
- Client-side only, by design. The server's permission checks are unchanged. This guards a borrowed, unlocked phone, not a hostile client.

## 7. Server: signed-in phones and the sync scope (contract first)

Two person routes (`person: true`, so either token works and they run without a tenant transaction), in the mock and the API, with a new contract suite **M6 devices** (`packages/contract-tests/src/suites/devices.contract.ts`):

- `GET /v1/devices` → `200 { items: Device[] }`, the person's phones, newest `lastSeenAt` first, revoked ones excluded.
  - `Device = { id, name: string | null, createdAt, lastSeenAt, current: boolean }`, where `current` is the phone the request came from (the token's `did`).
- `DELETE /v1/devices/:id` → `204`. Revokes that phone (`person_devices.revoked_at`) and every live refresh token for person + phone, in one transaction. Idempotent: deleting an already revoked phone is also `204`. Someone else's or unknown id → `404`, never 403.
  - Deleting the **current** phone is allowed and equals signing out here. The app uses its own sign-out for that row instead.
- **Phone name:** `POST /v1/auth/verify` accepts an optional `deviceName` (1–60 printable characters, trimmed; e.g. "Samsung SM-A125F" from `Platform.constants.Brand/Model`). It's stored on the phone record and updated if it changes. An older app that sends none shows "Android phone".

Contract cases (each a test, run against both backends):

1. List shows only the caller's phones; `current` is true for exactly the calling phone.
2. Another person's phone id → 404 (also for DELETE).
3. DELETE another of my phones → its next `POST /v1/auth/refresh` is 401, and my current phone keeps working.
4. DELETE is idempotent (204 twice).
5. A revoked phone that signs in again with OTP reappears (the existing `auth_touch_device` clears `revoked_at`).
6. `deviceName` validation: too long or control characters → 422 `VALIDATION` (`deviceName`).
7. A business token and a person token both work on these routes.

### 7.1 Sync-scoped tokens

- `POST /v1/auth/refresh` accepts optional `scope: 'sync'` (together with `tenantId`, which is required for it). It rotates the refresh token exactly as today and returns `{ accessToken, accessExpiresAt, refreshToken, tenantId, scope: 'sync' }`, where the access token carries `scp: 'sync'`.
  - It's refused with `403 FORBIDDEN` when the membership can't `weighment.capture`.
  - It's refused with `422 VALIDATION` without `tenantId`.
  - Without `scope`, the answer is unchanged (`scope` absent, which means full).
- Routes declare `sync: true` (the three sync routes). The router (mock and API) refuses a `scp: 'sync'` token on any other route with `401 { code: 'SCOPE' }`, checked before the handler, like `person` routes refuse business tokens today.
- Contract cases (M6, part 2):
  1. A sync-scoped token pushes weighments and pulls tasks.
  2. It gets 401 `SCOPE` on `GET /v1/orders`, `/v1/me`, `/v1/brokers/dues`, `/v1/devices`.
  3. A sync-scope refresh for a city staff or plant head membership → 403.
  4. A sync-scope refresh rotates (the old refresh token then behaves as rotated, with the grace window and reuse detection unchanged).
  5. A revoked phone's sync refresh → 401.
- `ErrorCode` gains `SCOPE`. The app's client treats `SCOPE` as a programming error (logged, never retried).

API work:
- RLS functions in `rls.sql` (security definer, as `people` / `person_devices` already are):
  - `auth_list_devices(person)`
  - `auth_set_device_name(person, device, name)`
  - `auth_revoke_device` (exists) plus revoking the phone's refresh tokens (the existing `revokeDevice` service path)
- Migration `0011`: `person_devices.name` already exists, so it's a no-op for the schema. Only the functions change.

Mock work: a `personDevices` collection mirroring the API (today the mock derives phones from refresh token records), with a snapshot version bump and migration of existing state.

## 8. Settings → Security (screen 59)

A new route `/(app)/security`, reached from Settings and, for supervisors, from Profile. Rows:

1. **How this phone unlocks**, read-only:
   - "Phone screen lock (face, fingerprint or PIN)"
   - or "Tonnage PIN"
   - plus a warning line when a plant role is on a Tonnage PIN: "Set a screen lock on your phone for better protection."
2. **Change Tonnage PIN** (only when on a Tonnage PIN): current PIN, then new twice.
3. **Auto-lock**: Immediately / 1 min / 5 min / 15 min.
4. **Signed-in phones**: a list (name, "This phone" tag, "Last used 2 h ago") with [Sign out] on the others, behind Confirm it's you. Online only, with an offline note.
5. **Sign out of this phone** (danger style, with a confirm sheet).

The old "Fingerprint unlock" switch in Settings is removed (unlock is always on now). The `prefs.fingerprint` device preference is migrated away: ignored, then dropped.

## 9. Storage layout (SecureStore, per phone)

| Key | Content | Secret? |
|---|---|---|
| `tonnage.refresh` | refresh token | yes, read only after unlock |
| `tonnage.session.present` | `'1'` when a session is stored | no |
| `tonnage.device`, `tonnage.tenant`, `tonnage.person` | as today | no |
| `tonnage.unlock.need` | `phone_lock_required` / `phone_or_pin` | no |
| `tonnage.unlock.pin` | `{v:1, alg:'pbkdf2-sha256', iter, salt(b64), hash(b64)}` | yes |
| `tonnage.unlock.pinFails` | wrong-PIN count, survives restarts | no |
| `tonnage.unlock.autoLockMs` | number | no |
| `tonnage.unlock.backgroundedAt` | epoch ms | no |

Sign out (all paths) deletes every `tonnage.unlock.*` key and the session keys. All writes pass `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY` (a no-op on Android, correct for a later iOS build).

**Tonnage PIN hash:** PBKDF2-SHA256 from `@noble/hashes` (pure JS, works in Expo Go, audited), 16-byte random salt from `expo-crypto`, 32-byte output, constant-time compare. Iterations calibrated to about 300 ms on the emulator, recorded in the plan; expect a few thousand to tens of thousands. Parameters are stored with the hash so a later version can raise them and re-hash on the next success. As `signup-fresh-start.md` §2.1 explains, a 4-digit PIN's real protection is Keystore-encrypted storage, the 5-try wipe and server revoke, not the hash cost.

## 10. Threat model

| Threat | Mitigation |
|---|---|
| Someone picks up an unlocked phone with Tonnage in the background | Auto-lock on return after the chosen time; a cold start is always locked; content is hidden in recent apps |
| Phone stolen while locked | Android's lock screen; the app's tokens are Keystore-encrypted; the owner signs the phone out from another phone (§7); refresh then fails |
| Shoulder-surfed Tonnage PIN | Plant roles only (no money data); 5 tries; Forgot PIN needs an OTP |
| Person removes the phone lock to bypass | Rule 4: lockless phone → money role blocked, plant role must OTP before setting a PIN |
| Borrowed phone used for a destructive action | Confirm it's you (2-minute window) |
| Background code (sync, push) acting while locked | Only the sync path runs, with a sync-scoped token the server limits to two routes; it lives outside the session store, so screens and queries stay locked |
| A thief with a locked phone harvesting data through sync | The sync scope can only push this phone's own queued events and pull the plant's open tasks (no prices or people), the same as the supervisor sees; signing the phone out from another phone stops it at the next refresh |
| Rooted phone reads SecureStore | Out of scope in Expo Go; the dev-build upgrade path (§11) binds the token to the hardware key |
| Server-side theft of refresh tokens | Unchanged from PR 1: only SHA-256 hashes are stored, rotation with reuse detection |

## 11. Upgrade path (dev build, later)

The refresh token goes into a SecureStore entry with `requireAuthentication: true` (a Keystore key bound to the user's authentication), so it can't be read without a real unlock, even on a rooted phone. Newly enrolled fingerprints invalidate the key, forcing an OTP. Play Integrity at verify. Nothing in §7 changes.

## 12. Testing

- **shared (vitest):** `lockNeed`, `unlockMethod` (all 4 outcomes, strictest role, rule 1), the PIN rules (every refusal reason, the mobile-suffix rule), PIN hash round-trip and constant-time compare (with low iterations in tests).
- **contract (M6, both backends):** §7 cases 1–7 and §7.1 cases 1–5.
- **API:** RLS: `tonnage_app` can't read `person_devices` directly; the functions return only the caller's rows.
- **mobile (jest, `expo-local-authentication` and `expo-screen-capture` mocked):**
  - cold start makes no request before unlock (transport spy) and reads `tonnage.refresh` only after success (SecureStore spy)
  - phone unlock success, cancel and OS lockout
  - lock removed → policy re-evaluated (money role → Set screen lock; plant role → OTP)
  - Tonnage PIN set (mismatch, weak PIN reasons), unlock, 5 wrong → signed out and wiped, Forgot PIN path
  - auto-lock thresholds (0 / 1 / 5 / 15 min, inactive doesn't lock, a killed app counts)
  - offline unlock (transport offline) opens the stored session
  - sync while locked: a supervisor's outbox drains with a sync-scoped token; no screen query runs; the session store never holds that token; an owner's locked phone never takes the path; unlock during a locked sync shares one refresh
  - Confirm it's you: the prompt, the 2-minute window, plant roles not prompted, wired on the four actions
  - Security screen rows per method, Signed-in phones list and sign-out of another phone
  - deep link and notification tap wait behind the lock
  - the a11y audit and dark theme over the new screens
- Manual on the emulator: set a PIN/fingerprint in Android settings, unlock, auto-lock, remove the lock (rule 4).

## 13. Delivery

One PR, `feat/quick-unlock`, from `main` after PR #20, in this order (each step test-first, one commit each):

1. shared: policy, PIN rules, device schemas, `verify.deviceName`, refresh `scope`, `SCOPE` error code
2. contract suite M6
3. mock
4. API
5. app: storage and the session/init change
6. lock screen and unlock flows
7. PIN setup
8. set phone lock
9. auto-lock
10. privacy cover
11. Confirm it's you
12. Security screen
13. docs: CLAUDE.md, CHANGELOG, `apiVersion` 0.6.0, the TON-62 card

## 14. Calls made by the designer (check these)

- Unlock is **always on** for a stored session. There's no "turn off quick unlock" (the old fingerprint switch goes).
- Foreground idle no longer locks; only background time does (the TON-62 card said 5 minutes in the background).
- Sync keeps running while locked through a sync-only token (owner's decision; §5.6, §7.1).
- Becoming a money role anywhere makes this phone need a screen lock, even inside a plant-role business.
- The Tonnage PIN is deleted once the phone gets a screen lock.
- Confirm it's you guards 4 existing actions; "sign out another phone" is added to the card's list.
- The phone name is collected from the OS model, with no prompt asking the person to name their phone.
- `apiVersion` 0.6.0 for the two device routes, `deviceName` and the sync scope.
