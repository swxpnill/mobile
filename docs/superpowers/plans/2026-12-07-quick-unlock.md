# TON-62 PR 2 Quick Unlock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tonnage unlocks with the phone's own lock (face, fingerprint or phone PIN). A lockless phone gets "Set a screen lock" for money roles and a 4-digit Tonnage PIN for plant roles. Supervisors keep syncing while locked through a sync-scoped token. Includes auto-lock, Confirm it's you, Signed-in phones and a Security screen.

**Architecture:** A pure unlock policy in `packages/shared` decides the method. The app gates its stored session behind a new unlock store and does no network or refresh-token read before success. A separate `syncAuth` module obtains sync-scoped tokens that the servers (mock and API) accept only on routes marked `sync`. Two person routes list and revoke phones.

**Tech Stack:** Expo SDK 58 (Expo Go), expo-local-authentication, expo-secure-store, expo-crypto, expo-screen-capture (new), @noble/hashes (new), zustand, TanStack Query; Fastify + Drizzle + Postgres RLS; vitest + jest.

**Spec:** `docs/superpowers/specs/2026-12-07-quick-unlock-design.md` (read it first; section numbers below refer to it).

## Global Constraints

- Expo Go only: no native modules beyond Expo SDK modules that ship in Expo Go. Restart Metro with `--clear` after adding `expo-screen-capture`.
- `packages/shared` and `packages/mock-api` import nothing from React Native or Expo.
- Every route declares `action`, `public: true` or `person: true`; the router throws otherwise. Out-of-scope records are 404, never 403.
- Error bodies are `{ code, message, details? }`; the new code is `SCOPE` (401).
- Colours only from `src/theme/tokens.ts`; copy in `src/copy/`; 44 dp touch boxes; TalkBack labels; the a11y audit and dark-theme tests run over every new screen.
- Tests first; Conventional Commits with scope; scripts work in Git Bash and PowerShell.
- Auto-lock choices: 0 / 60 000 / 300 000 (default) / 900 000 ms. Tonnage PIN: 4 digits, 5 tries. Confirm it's you: valid 120 000 ms. Access token 15 minutes; sync token 15 minutes.
- `apiVersion` becomes `0.6.0` (`apps/api/package.json` version).
- No client data in tracked files (DATA-1): use the neutral sample world in every test.

## Review Focus

1. **Unlock racing a locked sync refresh:** both rotate the same refresh token → reuse detection signs the phone out. Expect one shared rotation. Test in Task 10 ("unlock during a locked sync shares one refresh").
2. **Notification tap or deep link at a cold start:** expect the lock first, then the link, never the link's screen behind the lock. Test in Task 7 ("a deep link waits behind the lock").
3. **The OS prompt making the app `inactive`:** must not count as backgrounding or re-lock in a loop. Test in Task 9 ("inactive does not lock").
4. **App killed while backgrounded past the auto-lock time:** a cold start is locked regardless. Test in Task 6 ("cold start is locked and makes no request").
5. **Phone lock removed after sign-in:** a money role gets Set screen lock; a plant role must OTP before setting a PIN (no way past). Test in Task 7 ("lock removed: money role → set_phone_lock; plant role → signed out to OTP").

---

### Task 1: Unlock policy and PIN rules (shared, pure)

**Files:**
- Create: `packages/shared/src/unlock/policy.ts`, `packages/shared/src/unlock/pin.ts`, `packages/shared/src/unlock/index.ts`
- Modify: `packages/shared/src/index.ts` (export `./unlock/index.ts`)
- Test: `packages/shared/src/unlock/policy.test.ts`, `packages/shared/src/unlock/pin.test.ts`

**Interfaces:**
- Produces:
  - `type PhoneSecurity = 'none' | 'secret' | 'biometric'`
  - `type LockNeed = 'phone_lock_required' | 'phone_or_pin'`
  - `type UnlockMethod = { kind: 'phone' } | { kind: 'tonnage_pin' } | { kind: 'set_tonnage_pin' } | { kind: 'set_phone_lock' }`
  - `lockNeed(roles: readonly Role[]): LockNeed`
  - `unlockMethod(i: { security: PhoneSecurity; need: LockNeed; hasTonnagePin: boolean }): UnlockMethod`
  - `type PinProblem = 'length' | 'digits' | 'repeated' | 'sequence' | 'mobile_suffix'`
  - `pinProblem(pin: string, mobile: string): PinProblem | null` (mobile in `+91XXXXXXXXXX` form)
  - `PIN_LENGTH = 4`, `PIN_MAX_TRIES = 5`, `AUTO_LOCK_CHOICES_MS = [0, 60_000, 300_000, 900_000] as const`, `DEFAULT_AUTO_LOCK_MS = 300_000`, `CONFIRM_VALID_MS = 120_000`

- [ ] **Step 1: Write the failing tests**

```ts
// policy.test.ts
it('owner or city staff anywhere needs a phone lock', () => {
  expect(lockNeed(['supervisor', 'city_staff'])).toBe('phone_lock_required');
  expect(lockNeed(['owner'])).toBe('phone_lock_required');
  expect(lockNeed(['plant_head', 'supervisor'])).toBe('phone_or_pin');
  expect(lockNeed([])).toBe('phone_or_pin');
});
it.each([
  ['secret', 'phone_lock_required', false, 'phone'],
  ['biometric', 'phone_or_pin', true, 'phone'],          // phone lock wins over a Tonnage PIN
  ['none', 'phone_or_pin', true, 'tonnage_pin'],
  ['none', 'phone_or_pin', false, 'set_tonnage_pin'],
  ['none', 'phone_lock_required', true, 'set_phone_lock'], // a PIN never satisfies a money role
])('%s / %s / pin=%s → %s', (security, need, hasTonnagePin, kind) => {
  expect(unlockMethod({ security, need, hasTonnagePin } as never).kind).toBe(kind);
});
// pin.test.ts
it.each([
  ['123', 'length'], ['12a4', 'digits'], ['0000', 'repeated'], ['7777', 'repeated'],
  ['1234', 'sequence'], ['4321', 'sequence'], ['6789', 'sequence'], ['9876', 'sequence'],
  ['0012', 'mobile_suffix'],
])('%s → %s', (pin, problem) => expect(pinProblem(pin, '+919100000012')).toBe(problem));
it('accepts an ordinary PIN', () => expect(pinProblem('2580', '+919100000012')).toBeNull());
```

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @tonnage/shared exec vitest run src/unlock`
Expected: FAIL (modules not found)

- [ ] **Step 3: Implement `policy.ts` and `pin.ts`** as the interfaces say. Sequence = each digit ±1 from the previous with the same sign throughout (no wrap 9→0).

- [ ] **Step 4: Run them to verify they pass** (same command, PASS)

- [ ] **Step 5: Commit** `feat(shared): unlock policy and Tonnage PIN rules`

---

### Task 2: Wire schemas: devices, deviceName, refresh scope, SCOPE

**Files:**
- Modify: `packages/shared/src/schemas/auth.ts`, `packages/shared/src/errors.ts`
- Create: `packages/shared/src/schemas/devices.ts` (export from the schemas index)
- Test: `packages/shared/src/schemas/schemas.test.ts` (add cases)

**Interfaces:**
- Produces:
  - `verifyCodeBodySchema` gains `deviceName: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u).optional()`
  - `refreshBodySchema` gains `scope: z.literal('sync').optional()`, plus a `.superRefine`: `scope` requires `tenantId` (issue path `['tenantId']`)
  - `tokenPairSchema` gains `scope: z.literal('sync').optional()`
  - `deviceSchema = z.object({ id: idSchema, name: z.string().nullable(), createdAt: z.iso.datetime(), lastSeenAt: z.iso.datetime(), current: z.boolean() })`, `deviceListSchema = z.object({ items: z.array(deviceSchema) })`, types `Device`, `DeviceList`
  - `ERROR_CODES` gains `'SCOPE'`

- [ ] **Step 1: Write the failing tests**: `deviceName` trims and refuses 61 characters and `"a\u0007b"`; `refreshBodySchema` refuses `{ scope: 'sync' }` without `tenantId` (issue path `tenantId`) and accepts it with one; `deviceListSchema` parses a list with `current`.
- [ ] **Step 2: Run** `pnpm --filter @tonnage/shared exec vitest run src/schemas`. Expected: FAIL
- [ ] **Step 3: Implement** the schema changes above.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then `pnpm typecheck` (other packages compile).
- [ ] **Step 5: Commit** `feat(shared): device, deviceName and sync-scope schemas`

---

### Task 3: Contract suite M6 (devices and sync scope)

**Files:**
- Create: `packages/contract-tests/src/suites/devices.contract.ts`
- Modify: `packages/contract-tests/src/index.ts` (`export const M6_SUITES = [devices]`), the mock's contract runner (where `M5_SUITES` is registered for the mock), `apps/api/test/contract.test.ts` (add `...M6_SUITES`)

**Interfaces:**
- Consumes: Task 2 schemas; the existing suite helpers (`TargetFactory`, sign-in helpers used by `identity.contract.ts`).
- Produces: `M6_SUITES`.

- [ ] **Step 1: Write the suite** with these tests (names exact; neutral sample world; supervisor Rohit `+919100000014`, owner Rahul, city staff Pooja):
  - `lists only my phones and marks the calling one current`: verify on device A (with `deviceName: 'Test Phone A'`) and device B. `GET /v1/devices` from A → 2 items, exactly one `current`, A's name `Test Phone A`, and B's `name` null.
  - `another person's phone is 404`: `DELETE /v1/devices/<Pooja's device>` as Rahul → 404 `NOT_FOUND`.
  - `signing out another phone refuses its next refresh`: A deletes B → 204; B's refresh → 401; A's refresh → 200.
  - `delete is idempotent`: a second DELETE of B → 204.
  - `a signed-out phone that verifies again is listed again`.
  - `deviceName is validated`: 61 characters → 422 `VALIDATION`, `details` path `deviceName`.
  - `person and business tokens both work on the devices routes`.
  - `a sync-scoped token pushes and pulls`: Rohit refreshes with `{ tenantId, scope: 'sync' }` → 200 with `scope: 'sync'`; with it, `GET /v1/supervisor/tasks` 200, `GET /v1/supervisor/done-today` 200, `POST /v1/weighments/sync` (an AT_GATE for a truck at his plant, made by the owner first) 200.
  - `a sync-scoped token is refused elsewhere`: `GET /v1/orders`, `/v1/me`, `/v1/brokers/dues`, `/v1/devices` → 401 `SCOPE`.
  - `sync scope needs a capture role`: Pooja and plant head Kavya → 403 `FORBIDDEN`.
  - `sync scope needs tenantId`: → 422 `VALIDATION`.
  - `a sync refresh rotates like any other`: the old refresh token reused after the grace window → 401, and the phone is revoked (follow the existing identity suite's reuse test for timing via the fake clock).
- [ ] **Step 2: Run against the mock**: `pnpm --filter @tonnage/contract-tests exec vitest run -t "devices"`. Expected: FAIL (404 routes, unknown scope).
- [ ] **Step 3: Commit** `test(contract): M6 devices and sync scope suite`

---

### Task 4: Mock API: phones, deviceName and the sync scope

**Files:**
- Modify: `packages/mock-api/src/store.ts` (a `personDevices: PersonDeviceRec[]` collection, snapshot version +1, migration that builds it from existing refresh token records), `sessions.ts`, `router.ts`, `pipeline.ts`, `handlers/auth.ts`, the supervisor and weighment handlers (mark `sync: true`)
- Create: `packages/mock-api/src/handlers/devices.ts` (register in `ALL_ROUTES`)
- Test: the M6 suite (Task 3) on the mock; `packages/mock-api/src/store.test.ts` (migration case)

**Interfaces:**
- Produces:
  - `interface PersonDeviceRec { id: string; personId: string; name: string | null; createdAt: string; lastSeenAt: string; revokedAt: string | null }`
  - `touchDevice(state, personId, deviceId, name: string | null, now)` (verify and refresh call it; it clears `revokedAt` on verify only)
  - The access token record gains `scope: 'full' | 'sync'`
  - `RouteConfig.sync?: true`
  - The pipeline refuses a `sync` token on routes without `sync` with `ApiError(401, 'SCOPE')`, before the permission check. Person routes refuse it too.
  - `revokeDevice` also sets the phone's `revokedAt`.

- [ ] **Step 1: Write the failing store migration test**: a v-previous snapshot with refresh tokens for two devices migrates to two `personDevices` rows (`name` null, `revokedAt` set where every token of that device is revoked).
- [ ] **Step 2: Run** `pnpm --filter @tonnage/mock-api exec vitest run src/store.test.ts`. Expected: FAIL
- [ ] **Step 3: Implement** the collection, migration, `touchDevice`, devices handlers (`GET` newest `lastSeenAt` first, not revoked; `DELETE` 204, idempotent, 404 for others), `deviceName` on verify, the refresh `scope` (403 when `!can(role, 'weighment.capture')`), and the router flag. Mark `GET /v1/supervisor/tasks`, `GET /v1/supervisor/done-today` and `POST /v1/weighments/sync` with `sync: true`.
- [ ] **Step 4: Run** `pnpm --filter @tonnage/mock-api exec vitest run` and `pnpm --filter @tonnage/contract-tests exec vitest run`. Expected: all PASS, M6 included.
- [ ] **Step 5: Commit** `feat(mock-api): signed-in phones, device names and sync-scoped tokens`

---

### Task 5: API: phones, deviceName and the sync scope

**Files:**
- Modify: `apps/api/src/db/rls.sql` (`auth_list_devices(p_person uuid)`, returning setof `(id, name, created_at, last_seen_at)` for non-revoked rows; `auth_touch_device` gains `p_name text` (keep the old name when null) and `p_clear_revoked boolean`), `apps/api/src/auth/people.ts`, `apps/api/src/auth/tokens.ts` (claim `scp: 'sync'`; `AccessClaims` tenant kind gains `scope: 'full' | 'sync'`), `apps/api/src/http/route.ts` (`sync?: true`; refuse a sync claim with `AppError(401, 'SCOPE')` on routes without it, person routes included), `apps/api/src/routes/auth.ts` (verify `deviceName`, refresh `scope`), the supervisor and weighment route files (`sync: true`), `apps/api/package.json` (version `0.6.0`)
- Create: `apps/api/src/routes/devices.ts` (register with the other route modules)
- Test: `apps/api/test/contract.test.ts` (M6 added in Task 3); `apps/api/test/rls.test.ts` or the existing people RLS test (add: `tonnage_app` can't `select` from `person_devices`; `auth_list_devices` returns only the given person's rows)

**Interfaces:**
- Consumes: Task 2 schemas; the existing `revokeDevice` service (also revokes refresh tokens).
- Produces: the same wire behaviour as Task 4.

- [ ] **Step 1: Write the failing RLS test** above.
- [ ] **Step 2: Run** `pnpm --filter @tonnage/api exec vitest run test/contract.test.ts -t "devices"` and the RLS test. Expected: FAIL
- [ ] **Step 3: Implement** the functions, routes, claim and flag; `pnpm db:migrate` applies `rls.sql` (no table change).
- [ ] **Step 4: Run** `pnpm --filter @tonnage/api exec vitest run`. Expected: all PASS (M1–M6, the permission matrix and money-leak included; add the devices routes to the matrix's person-route list if it enumerates them).
- [ ] **Step 5: Commit** `feat(api): signed-in phones, device names and sync-scoped tokens (0.6.0)`

---

### Task 6: App session: locked cold start, no network before unlock

**Files:**
- Create: `apps/mobile/src/auth/unlock/storage.ts`
- Modify: `apps/mobile/src/auth/session.ts` (`init`, `signIn`, `unlock`, `forgetStored`), `apps/mobile/src/screens/VerifyScreen.tsx` (send `deviceName`)
- Test: `apps/mobile/test/unlock-session.test.ts`

**Interfaces:**
- Produces:
  - `storage.ts`: keys `SESSION_PRESENT_KEY = 'tonnage.session.present'`, `NEED_KEY = 'tonnage.unlock.need'`, `PIN_KEY = 'tonnage.unlock.pin'`, `PIN_FAILS_KEY = 'tonnage.unlock.pinFails'`, `AUTO_LOCK_KEY = 'tonnage.unlock.autoLockMs'`, `BACKGROUNDED_KEY = 'tonnage.unlock.backgroundedAt'`
  - `readNeed(): Promise<LockNeed>` (default `'phone_lock_required'` when unknown: fail closed)
  - `writeNeed(need: LockNeed): Promise<void>`
  - `forgetUnlock(): Promise<void>` (deletes every `tonnage.unlock.*` key)
  - `secureOpts` with `keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY`
  - `session.init()`: with a stored session, sets `status: 'locked'`, `resumed: true`, and does **not** read `REFRESH_KEY` or call the transport
  - `session.unlock(): Promise<void>` (now async): reads the refresh token, then runs the resume logic moved out of `init` (8 s cap, offline/slow opens, 401 signs out, a lost business goes to the chooser), then `signedIn` or `person`
  - `signIn` writes `SESSION_PRESENT_KEY`; `forgetStored` deletes it and calls `forgetUnlock()`
  - `deviceName()` in `src/auth/unlock/deviceName.ts`: `${Platform.constants.Brand} ${Platform.constants.Model}` trimmed to 60, or undefined

- [ ] **Step 1: Write the failing tests**:
  - `cold start is locked and makes no request`: a stored session plus a transport spy → `status === 'locked'`, the spy is not called, and `SecureStore.getItemAsync` was not called with `REFRESH_KEY`.
  - `unlock reads the token and resumes`
  - `unlock offline opens the stored session` (the transport throws `NetworkError` → `signedIn`)
  - `unlock with a refused token signs out`
  - `sign out forgets every unlock key`
  - `verify sends the phone name`
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/unlock-session.test.ts`. Expected: FAIL
- [ ] **Step 3: Implement.** Update existing callers of `unlock()` (`LockScreen`, tests) to await it.
- [ ] **Step 4: Run** that file plus `pnpm --filter mobile exec jest test/shell.test.tsx test/session` (existing session suites; adjust any that assumed refresh-before-lock, keeping their intent). Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): locked cold start with no network before unlock`

---

### Task 7: Phone unlock, the unlock store and the lock screen

**Files:**
- Create: `apps/mobile/src/auth/unlock/phoneLock.ts`, `apps/mobile/src/auth/unlock/store.ts`, `apps/mobile/src/auth/unlock/pendingLink.ts`, `apps/mobile/src/copy/unlock.ts`, `apps/mobile/src/screens/unlock/SetPhoneLockScreen.tsx`
- Modify: `apps/mobile/src/screens/LockScreen.tsx` (rewrite to canvas 58), `apps/mobile/app/_layout.tsx`, `apps/mobile/src/notifications/usePush.ts` and the deep-link handler (hold links while locked), `apps/mobile/src/api/hooks/me.ts` or the session read sites (call `writeNeed(lockNeed(roles))` whenever the person's memberships are read: verify, `GET /v1/session`, create, accept)
- Test: `apps/mobile/test/lock-screen.test.tsx`

**Interfaces:**
- Consumes: Task 1 `unlockMethod`, `lockNeed`; Task 6 `readNeed`, `session.unlock`.
- Produces:
  - `phoneSecurity(): Promise<PhoneSecurity>`: `getEnrolledLevelAsync` NONE → `none`, SECRET → `secret`, BIOMETRIC_* → `biometric`
  - `authenticateWithPhone(prompt: string): Promise<'ok' | 'cancelled' | 'lockout' | 'unavailable' | 'failed'>` (`disableDeviceFallback: false`, `cancelLabel` from copy)
  - `useUnlock` (zustand): `{ method: UnlockMethod | null; phase: 'idle' | 'prompting' | 'pin' | 'set_pin' | 'set_phone_lock' | 'lockout' | 'error'; attemptsLeft?: number; evaluate(): Promise<void>; unlockWithPhone(): Promise<void> }`
  - `holdLink(url: string)` / `takeHeldLink(): string | null`
- Lock screen copy (`src/copy/unlock.ts`):
  - title `Welcome back, {first}`
  - masked mobile `+91 ••••• ••{last 3}`
  - `Unlock` button
  - `Sign in with code` link
  - lockout `Too many tries. Use your phone's PIN, or wait and try again.`
  - set-lock title `Set a screen lock to use Tonnage`, body `You can see prices and payments, so this phone needs a screen lock.`, buttons `Open phone settings` / `Sign out`

- [ ] **Step 1: Write the failing tests** (`expo-local-authentication` mocked):
  - `asks the phone on mount and unlocks on success`
  - `cancel stays locked with Unlock to retry`
  - `OS lockout shows the lockout line`
  - `lock removed: money role → set_phone_lock; plant role → signed out to OTP`
  - `set screen lock: Open phone settings calls Linking.sendIntent('android.settings.SECURITY_SETTINGS'), and returning with a lock prompts`
  - `a deep link waits behind the lock` (a notification tap while locked opens its link only after unlock)
  - `back is swallowed while locked`
  - a11y audit over the lock screen and set-lock screen
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/lock-screen.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement.** `_layout.tsx` renders `LockScreen` (or `SetPhoneLockScreen` / `PinScreen` by `useUnlock.phase`) while `status === 'locked'`; `evaluate()` runs on lock and on foreground.
- [ ] **Step 4: Run** that file plus `test/dark-theme.test.tsx test/a11y.test.tsx`. Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): unlock with the phone's own lock`

---

### Task 8: Tonnage PIN (plant roles on lockless phones)

**Files:**
- Create: `apps/mobile/src/auth/unlock/tonnagePin.ts`, `apps/mobile/src/screens/unlock/PinPad.tsx`, `apps/mobile/src/screens/unlock/PinScreen.tsx` (unlock), `apps/mobile/src/screens/unlock/SetPinScreen.tsx` (canvas 56)
- Modify: `apps/mobile/src/screens/VerifyScreen.tsx` and the account flow (after OTP: `set_tonnage_pin` → SetPinScreen; `set_phone_lock` → SetPhoneLockScreen), `apps/mobile/package.json` (`@noble/hashes`)
- Test: `apps/mobile/test/tonnage-pin.test.tsx`

**Interfaces:**
- Consumes: Task 1 `pinProblem`, `PIN_MAX_TRIES`; Task 6 storage keys; Task 7 `useUnlock`.
- Produces:
  - `PIN_ITERATIONS` (calibrated, see Step 3)
  - `savePin(pin: string, iterations?: number): Promise<void>`: record `{ v: 1, alg: 'pbkdf2-sha256', iter, salt, hash }` (base64, 16-byte salt from `Crypto.getRandomBytes`, 32-byte `pbkdf2Async(sha256, …)`)
  - `checkPin(pin: string): Promise<'ok' | { wrong: number /* tries left */ } | 'wiped'>`: constant-time compare; counts in `PIN_FAILS_KEY`; the 5th wrong signs out (`session.signOut`) and forgets
  - `hasPin(): Promise<boolean>`
  - `deletePin(): Promise<void>`
- Copy:
  - set: `Set a 4-digit PIN` / `You'll use it to open Tonnage on this phone.` / `Enter it again` / `The PINs don't match. Start again.`
  - problems: repeated `Avoid the same digit four times`, sequence `Avoid 1234-style runs`, mobile_suffix `Avoid the end of your mobile number`
  - unlock: `{n} tries left` / `Forgot PIN?`
  - wiped (on Sign in): `Too many wrong PINs. Sign in again with a code.`
  - a11y digit announcement: `PIN digit {i} of 4 entered`

- [ ] **Step 1: Write the failing tests** (iterations = 1 in tests via a `savePin` argument):
  - `round trip`
  - `wrong PIN counts down and survives a restart` (re-import the module, the count persists)
  - `fifth wrong PIN signs out and wipes`
  - `set PIN refuses weak PINs with the reason`
  - `mismatch starts over`
  - `forgot PIN signs out to OTP and keeps nothing`
  - `a successful phone unlock deletes the Tonnage PIN`
  - `PIN pad keys are at least 56 dp and announce progress`
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/tonnage-pin.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement.** Install with `pnpm --filter mobile add @noble/hashes`. Calibrate: time `pbkdf2Async` on the emulator with a throwaway script, and set `PIN_ITERATIONS` so one check takes ~300 ms (write the measured number and device in a comment).
- [ ] **Step 4: Run** the same command. Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): Tonnage PIN for plant roles on phones without a screen lock`

---

### Task 9: Auto-lock and the privacy cover

**Files:**
- Create: `apps/mobile/src/auth/unlock/autoLock.ts`, `apps/mobile/src/auth/unlock/PrivacyCover.tsx`
- Modify: `apps/mobile/app/_layout.tsx` (replace `useIdleLock` with `useAutoLock`; mount `PrivacyCover`), `apps/mobile/package.json` (`npx expo install expo-screen-capture`)
- Delete: `apps/mobile/src/auth/lock.ts` (and its test, whose intent moves to the new test)
- Test: `apps/mobile/test/auto-lock.test.tsx`

**Interfaces:**
- Produces:
  - `shouldAutoLock(i: { backgroundedAt: number | null; now: number; autoLockMs: number }): boolean` (pure, exported)
  - `useAutoLock(): void` (records `background` in memory and `BACKGROUNDED_KEY`; on `active` locks when due; ignores `inactive`)
  - `getAutoLockMs(): Promise<number>`, `setAutoLockMs(ms: (typeof AUTO_LOCK_CHOICES_MS)[number]): Promise<void>`
  - `PrivacyCover`: a full-screen brand cover while `AppState` is `background` or `inactive`
  - `preventScreenCaptureAsync('lock')` while `status === 'locked'`; `allowScreenCaptureAsync('lock')` after

- [ ] **Step 1: Write the failing tests**:
  - `locks after the chosen time in the background` (0 / 1 / 5 / 15 min boundaries)
  - `inactive does not lock`
  - `a killed app counts the stored backgroundedAt`
  - `screen capture is blocked only while locked`
  - `the cover shows on background and hides on active`
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/auto-lock.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** that file and `pnpm --filter mobile exec jest test/router.test.tsx test/shell.test.tsx`. Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): auto-lock after time in the background, privacy cover`

---

### Task 10: Sync while locked (sync-scoped token)

**Files:**
- Create: `apps/mobile/src/offline/syncAuth.ts`
- Modify: `apps/mobile/src/offline/useSync.ts` (the three network functions call `syncApi`), `apps/mobile/src/offline/backgroundSync.ts`, `apps/mobile/src/auth/session.ts` (export the single-flight rotation as `rotate(opts: { scope?: 'sync' }): Promise<TokenPair | null>`, used by both `refresh()` and `syncAuth`)
- Test: `apps/mobile/test/sync-locked.test.tsx`

**Interfaces:**
- Consumes: Task 4/5 server behaviour; Task 6 session.
- Produces:
  - `syncApi<T>(path: string, init: ApiInit<T>): Promise<ApiResult<T>>`: unlocked → `apiWithDate`; locked → a sync token (cached until 60 s before expiry) from `rotate({ scope: 'sync' })`, sent as the bearer; one retry after a 401 `UNAUTHENTICATED`; `SCOPE` is thrown as a programming error and never retried
  - `clearSyncToken()`: called on unlock, sign-out and identity change
  - The sync token is never written to `useSession`.

- [ ] **Step 1: Write the failing tests**:
  - `a supervisor's outbox drains while locked` (status stays `locked`; the event is accepted)
  - `the session store never holds the sync token`
  - `no screen query runs while locked` (query client fetch spy)
  - `an owner's locked phone does not sync`
  - `unlock during a locked sync shares one refresh` (two concurrent → one `POST /v1/auth/refresh`)
  - `a revoked phone's locked sync signs out`
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/sync-locked.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** that file plus `test/supervisor.test.tsx test/background-sync.test.tsx`. Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): supervisors keep syncing while Tonnage is locked`

---

### Task 11: Confirm it's you

**Files:**
- Create: `apps/mobile/src/auth/unlock/confirmIdentity.ts`
- Modify: `apps/mobile/src/screens/orders/DeleteOrderSheet.tsx` (before `del.mutateAsync`), `apps/mobile/src/screens/money/LedgerEntrySheet.tsx` (before `reverse.mutateAsync`), `apps/mobile/src/screens/admin/UserDetailScreen.tsx` (before `setActive.mutateAsync` with `active: false`)
- Test: `apps/mobile/test/confirm-identity.test.tsx`

**Interfaces:**
- Produces:
  - `useConfirmIdentity(): (reason: string) => Promise<boolean>`: prompts with `authenticateWithPhone(reason)` for `lockNeed === 'phone_lock_required'`; a success is valid for `CONFIRM_VALID_MS`; other roles resolve `true` without a prompt
  - `resetConfirmWindow()`: called on lock and sign-out
- Reasons:
  - `Confirm it's you to delete this order`
  - `Confirm it's you to reverse this payment`
  - `Confirm it's you to deactivate {first}`
  - `Confirm it's you to sign out that phone` (used in Task 12)
- A failed confirm leaves the sheet open, with the copy `Not confirmed. Nothing was changed.`

- [ ] **Step 1: Write the failing tests**:
  - `owner is prompted, and a second action within 2 minutes is not`
  - `after 2 minutes it prompts again`
  - `a cancel changes nothing` (the mutation is not called)
  - `plant roles are not prompted`
  - one test per wired action proving the mutation waits for the confirm
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/confirm-identity.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** that file plus `test/order-detail.test.tsx test/broker-ledger*.test.tsx test/users*.test.tsx`. Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): Confirm it's you before risky actions`

---

### Task 12: Settings → Security and Signed-in phones

**Files:**
- Create: `apps/mobile/app/(app)/security.tsx`, `apps/mobile/src/screens/security/SecurityScreen.tsx`, `apps/mobile/src/api/hooks/devices.ts`
- Modify: `apps/mobile/src/screens/SettingsScreen.tsx` (remove `FingerprintRow`; add a Security row), the supervisor Profile (Security row), `apps/mobile/src/prefs/device.ts` (drop `fingerprint`; ignore it in stored prefs)
- Test: `apps/mobile/test/security-screen.test.tsx`

**Interfaces:**
- Consumes: Task 2 `deviceListSchema`; Task 9 `get/setAutoLockMs`; Task 8 `hasPin`/`savePin`/`checkPin`; Task 11 `useConfirmIdentity`.
- Produces:
  - `useDevices()` (query key `['devices', identity]`)
  - `useSignOutDevice()` (`DELETE /v1/devices/:id`, invalidates `devices`)
- Rows (copy):
  - `This phone unlocks with` → `Your phone's screen lock` / `Tonnage PIN`, plus the PIN warning `Set a screen lock on your phone for better protection.`
  - `Change Tonnage PIN` (PIN only)
  - `Auto-lock` → `Immediately` / `After 1 minute` / `After 5 minutes` / `After 15 minutes`
  - `Signed-in phones`: `This phone` tag, `Last used {relative}`, [Sign out] on the others behind Confirm
  - offline note `Connect to see your phones`
  - `Sign out of this phone` (danger, with a confirm sheet)

- [ ] **Step 1: Write the failing tests**:
  - `shows the phone lock method`
  - `shows the Tonnage PIN method with the warning and Change PIN`
  - `auto-lock choice persists`
  - `signed-in phones lists this phone first and signs out another after confirm`
  - `offline shows the note`
  - `the fingerprint switch is gone from Settings`
  - a11y audit and dark theme over the screen
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/security-screen.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the full mobile suite: `pnpm --filter mobile exec jest`. Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): Security settings and signed-in phones`

---

### Task 13: Docs, full verification, manual run

**Files:**
- Modify: `CLAUDE.md` (an Identity/unlock paragraph: the policy, storage keys, sync scope, Security screen; remove the "fingerprint lock (after 15 min idle)" mention in Mobile layout), `CHANGELOG.md` (Added entry), the TON-62 Notion card (progress)

- [ ] **Step 1: Run** `pnpm lint`, `pnpm typecheck` and `pnpm test`. Expected: all green (the API on embedded Postgres included).
- [ ] **Step 2: Manual on the emulator** (`npx expo start --localhost --clear`):
  - set a PIN in Android settings → sign in → background 5 min (or choose Immediately) → unlock with the phone's PIN
  - remove the phone lock → owner: Set screen lock; supervisor: OTP then Tonnage PIN
  - supervisor locked with a queued weighment → it syncs
- [ ] **Step 3: Update the docs** listed above.
- [ ] **Step 4: Commit** `docs: TON-62 quick unlock changelog, CLAUDE.md and apiVersion 0.6.0`, push, and open the PR to `main` (after #20 merges).
