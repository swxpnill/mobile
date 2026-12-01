# TON-62 PR 1: identity, sign-up and switching business — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Anyone can sign up with their phone, create a business or join one they were invited to, and a number in several businesses can choose and switch, on the mock and on the real API.

**Architecture:** A global `person` (by mobile) sits above today's per-tenant `users` rows, which become memberships (and pending invitations). OTP gives a **person token** (no tenant); `POST /v1/session/tenant` exchanges it for today's **tenant token** (unchanged claims `sub`=userId, `tid`). Refresh tokens belong to person + device and refresh into whichever tenant the app names. Every existing tenant route keeps working unchanged.

**Tech Stack:** zod (shared), mock-api, Fastify + Drizzle + Postgres (RLS), Expo Router, TanStack Query, vitest + jest.

**Spec:** `docs/superpowers/plans/signup-fresh-start.md` (approved 2026-12-01, decisions §11) and Notion TON-62 (screens 47–51, backend section). Design canvas row "Sign-up & fresh start" for screens 47–51.

## Global Constraints

- Contract test first for every behaviour change; suites green on the mock and on `apps/api`.
- Shared rules and schemas in `packages/shared`; `packages/shared` and `packages/mock-api` import nothing from React Native or Expo.
- Expo Go only. New copy goes in `apps/mobile/src/copy/` (new folder). Colours are tokens only (lint).
- Every route declares an `action`, `public: true`, or (new) `person: true`.
- Out-of-scope records are 404, never 403. Error bodies `{ code, message, details? }`.
- Scripts work in Git Bash and PowerShell. Conventional Commits with scope. Branch `feat/signup-fresh-start-identity`.
- Business time zone `Asia/Kolkata`. Names: "Your name" and "Business group name" are 2–60 characters after trim.
- Limits: OTP sends per number 5 per rolling hour and 10 per rolling 24 h; per device id 10 per rolling 24 h (429 `RATE_LIMITED` with `Retry-After`); at most **5** active owner memberships per person (422 `TENANT_LIMIT`); invitations expire **7 days** after `invitedAt`.
- Suspension scope (decision D5): suspending or removing a membership refuses that tenant only; the person's refresh tokens are revoked only when no active membership is left.

## Deliberate deviation from the doc's §3 sketch (for review)

The doc sketched a separate `invitations` table. This plan keeps **a pending invitation as a `users` row** (`person_id` null, `joined_at` null), as today's "invited" users already are. Every FK, RLS policy and the Users screen keep working; accept fills `person_id`/`joined_at`, decline sets `declined_at`. Behaviour is the doc's; only the storage differs.

## Review Focus

1. **Same number, two businesses, token for A used on B's ids** → 404 everywhere (Task 2 case `identity: tenant token of A never reads B`).
2. **Network drop while creating a business, then retry** → one business, not two (Task 2 case `same person, same name within 10 min returns the same tenant`).
3. **Person suspended in B while the app holds a B token** → next request 401, refresh with `tenantId: B` answers `tenantId: null`, app lands on Choose business; A still works (Task 2 case `suspension in one business keeps the other`; Task 8 jest `refresh with a lost tenant goes to choose business`).
4. **Invited number signs in after 7 days** → invitation not listed; accepting an old id is 422 `INVITATION_EXPIRED` (Task 2 case).
5. **Switching business leaves old data on screen** → query cache cleared, push unregistered for the old tenant, outbox scoped by the new membership's user id (Task 8 jest `switching business clears the cache and re-registers push`).

---

### Task 1: Shared schemas, rules and error codes

**Files:**
- Create: `packages/shared/src/schemas/session.ts`, `packages/shared/src/rules/membership.ts`, `packages/shared/src/rules/membership.test.ts`
- Modify: `packages/shared/src/schemas/auth.ts`, `packages/shared/src/schemas/users.ts` (`USER_STATUSES`), `packages/shared/src/errors.ts`, `packages/shared/src/schemas/responses.ts` (drop `TENANT_CHOICE_REQUIRED` details), `packages/shared/src/index.ts`, `packages/shared/src/schemas/schemas.test.ts`

**Interfaces — Produces:**
- `displayNameSchema = z.string().trim().min(2).max(60)`
- `personSchema = { id, mobile: normalizedMobileSchema, name: displayNameSchema.nullable() }`
- `membershipSchema = { tenantId, tenantName, userId, role, plantIds: id[], lastUsedAt: iso | null }`
- `invitationSchema = { id /* the users row id */, tenantId, tenantName, role, plantIds, plantNames: string[], invitedByName: string | null, invitedAt: iso, expiresAt: iso }`
- `sessionSchema = { person, tenants: membership[], invitations: invitation[] }` (tenants sorted by `lastUsedAt` desc, nulls last, then name)
- `tokenPairSchema` gains `tenantId: idSchema.nullable()`; `verifyResponseSchema = tokenPairSchema.extend({ session: sessionSchema })`
- `requestCodeBodySchema` gains `deviceId: idSchema.optional()`; `verifyCodeBodySchema` loses `tenantId`; `refreshBodySchema` gains `tenantId: idSchema.optional()`
- `tenantSessionBodySchema = { tenantId }`; `tenantAccessSchema = { accessToken, accessExpiresAt, tenantId: idSchema }`
- `createTenantBodySchema = { personName: displayNameSchema, tenantName: displayNameSchema }`; `createTenantResponseSchema = tenantAccessSchema.extend({ tenant: { id, name } })`
- `USER_STATUSES = ['active', 'invited', 'declined', 'expired', 'inactive']`
- `INVITATION_TTL_MS = 7 * DAY`, `MAX_OWNED_TENANTS = 5`, `OTP_SEND_LIMITS = { perNumberHour: 5, perNumberDay: 10, perDeviceDay: 10 }`
- `membershipStatus(m: { active: boolean; joinedAt: string | null; declinedAt: string | null; invitedAt: string }, now: number): UserStatus` — inactive if `!active`; active if `joinedAt`; declined if `declinedAt`; expired if `now - invitedAt >= INVITATION_TTL_MS`; else invited.
- `initialsOf(name: string): string` — up to two letters, first of the first two words, upper case ("Agrawal Group" → "AG", "Tonnage" → "TO").
- Error codes added: `TENANT_LIMIT` (422), `INVITATION_EXPIRED` (422). `TENANT_CHOICE_REQUIRED` removed.
- Policy action `me.leave`, allowed for all four roles (`packages/shared/src/policy.ts`; add it to `policy.test.ts`).

- [ ] **Step 1: Write failing tests** in `membership.test.ts`: `membershipStatus` returns each of the five statuses (expired exactly at `invitedAt + 7 d`, invited 1 ms before); `initialsOf('Agrawal Group') === 'AG'`, `initialsOf('  tonnage ') === 'TO'`, `initialsOf('R.K. Agarwal') === 'RA'`. In `schemas.test.ts`: `verifyCodeBodySchema` strips/refuses `tenantId`; `createTenantBodySchema` refuses a 1-character and a 61-character name and trims spaces; `tokenPairSchema` requires `tenantId` (null allowed).
- [ ] **Step 2:** `pnpm --filter @tonnage/shared exec vitest run src/rules/membership.test.ts src/schemas/schemas.test.ts` → FAIL (not defined).
- [ ] **Step 3:** Implement the schemas and functions above; export from `index.ts`.
- [ ] **Step 4:** Same command → PASS; `pnpm --filter @tonnage/shared typecheck` passes (callers in other packages break until Tasks 3–8; that is expected on this branch).
- [ ] **Step 5:** Commit `feat(shared): person session, membership status and sign-up schemas`.

---

### Task 2: Contract suite M5 "identity" (fails on the mock)

**Files:**
- Create: `packages/contract-tests/src/suites/identity.contract.ts`
- Modify: `packages/contract-tests/src/harness.ts` (`signIn`, `tokenFor`, new `personSignIn`, `pickTenant`), `packages/contract-tests/src/index.ts` (`M5_SUITES = [identity]`), `packages/contract-tests/src/suites/auth.contract.ts`, `packages/contract-tests/src/suites/users.contract.ts`, `packages/contract-tests/src/mock.test.ts`

**Interfaces — Produces:**
- `personSignIn(t, mobile, deviceId = DEVICE_A): Promise<VerifyResponse>` — request-code + verify.
- `pickTenant(t, personAccess: string, tenantId: string): Promise<TenantAccess>` — `POST /v1/session/tenant`.
- `signIn(t, mobile, deviceId?, tenantId?)` keeps its signature: person sign-in, then picks `tenantId` or, when omitted, the person's only membership (throws if not exactly one). Every existing suite keeps calling it unchanged.

Cases in `identity.contract.ts` (exact names):
- [ ] **Step 1: Write the cases**
  - `new number signs in with no businesses`: unknown mobile `+919900000001` → verify 200, `session.tenants = []`, `invitations = []`, `tenantId: null`; that person token on `GET /v1/home` → 401.
  - `create business makes the owner`: `POST /v1/tenants { personName: 'Meera Jain', tenantName: 'Jain Steels' }` → 201, `tenant.name = 'Jain Steels'`; the returned tenant token on `GET /v1/me` → role `owner`, name `Meera Jain`; `GET /v1/companies` → `[]`; `GET /v1/session` lists it with `role: 'owner'`.
  - `same person, same name within 10 min returns the same tenant`: second identical POST → 200, same `tenant.id`; after `clock.advance(10 * MINUTE)` → 201, new id.
  - `sixth business is TENANT_LIMIT`: five creates (different names) then the sixth → 422 `TENANT_LIMIT`.
  - `invitation shows, accept joins`: owner of the fixture tenant `POST /v1/users { name: 'Asha Kumar', mobile: '9900000002', role: 'supervisor', plantIds: [PLANT.siltara] }`; Asha `personSignIn` → `invitations[0]` has `tenantName`, `role: 'supervisor'`, `plantNames: ['Siltara']`, `invitedByName: 'Rajesh Agrawal'`, `expiresAt = invitedAt + 7 d`; `POST /v1/invitations/:id/accept` → 200 tenant access; `GET /v1/me` role supervisor; owner's `GET /v1/users` shows her `status: 'active'`.
  - `decline drops the invitation and can be re-invited`: decline → 204; session has no invitations; users list `status: 'declined'`; owner repeats `POST /v1/users` with the same mobile → 200 and status `invited` again.
  - `invitation expires after 7 days`: advance `7 * DAY` → session lists none; accept → 422 `INVITATION_EXPIRED`; users list `status: 'expired'`.
  - `tenant token of A never reads B`: a person who owns A (created) and is supervisor in B (invited, accepted); B is the fixture tenant from `ContractFixtures` (it has a company and plant); with A's token `GET /v1/companies/<B company id>` and `GET /v1/plants/<B plant id>` → 404, `GET /v1/companies` → `[]`; `GET /v1/me` → tenant A.
  - `session/tenant without membership is 404`: `POST /v1/session/tenant { tenantId: RANDOM_ID }` → 404.
  - `refresh stays in the named tenant`: refresh with `tenantId: B` → `tenantId: B`, and its access token reads B; refresh without `tenantId` → `tenantId: null` (person token).
  - `suspension in one business keeps the other`: owner of B deactivates the person's B membership → refresh with `tenantId: B` → 200 `tenantId: null`; refresh with `tenantId: A` → `tenantId: A`.
  - `suspension of the only membership signs the phone out`: a supervisor whose only membership is B is deactivated by B's owner → their refresh → 401.
  - `reuse after grace revokes only that device`: sign in on `DEVICE_A` and `DEVICE_B`; refresh A twice with the same token after `REFRESH_GRACE_MS` → second 401; B's refresh still 200; A's newest token → 401.
  - `leave: last owner refused, staff may leave`: sole owner `POST /v1/me/leave` → 409 `LAST_OWNER`; the supervisor membership → 204 and their session no longer lists that tenant.
  - `OTP send limits`: six request-codes for one number with `clock.advance(31 * SECOND)` between → sixth 429 `RATE_LIMITED`; for one `deviceId` across eleven numbers in a day → eleventh 429.
- [ ] **Step 2: Update changed cases.** `auth.contract.ts`: remove the `TENANT_CHOICE_REQUIRED` cases; "unknown number verify is OTP_INVALID" becomes "unknown number verifies into an empty session". `users.contract.ts`: "invited user becomes active on first sign-in" becomes "invited user is active only after accepting".
- [ ] **Step 3:** `pnpm --filter @tonnage/contract-tests exec vitest run -t identity` → FAIL against the mock (routes missing).
- [ ] **Step 4:** Commit `test(contract): M5 identity suite`.

---

### Task 3: Mock API identity

**Files:**
- Create: `packages/mock-api/src/handlers/session.ts` (session, session/tenant, tenants, invitations, me/leave), `packages/mock-api/src/people.ts`
- Modify: `packages/mock-api/src/store.ts` (`PersonRec`, `people`, `UserRec.personId | joinedAt | declinedAt | invitedBy`, seeding from `SAMPLE_WORLD`: every non-invited user gets a person by mobile, `joinedAt = now`), `packages/mock-api/src/sessions.ts` (person tokens; refresh tokens keyed by person + device; `revokeDevice`), `packages/mock-api/src/handlers/auth.ts`, `packages/mock-api/src/handlers/users.ts` (re-invite, `invitedBy`, status via `membershipStatus`, deactivate revokes only when no active membership remains), `packages/mock-api/src/router.ts` (`person: true` routes accept person or tenant tokens; tenant routes refuse person tokens with 401), `packages/mock-api/src/views.ts`

**Interfaces — Produces (route table, both backends):**

| Route | Auth | Answer |
|---|---|---|
| `POST /v1/auth/request-code {mobile, deviceId?}` | public | 200; limits from Task 1 |
| `POST /v1/auth/verify {mobile, code, deviceId}` | public | 200 `verifyResponse` (person token); creates the person on first verify |
| `POST /v1/auth/refresh {refreshToken, deviceId, tenantId?}` | public | 200 `tokenPair` with `tenantId` or null |
| `GET /v1/session` | person | `session` |
| `POST /v1/session/tenant {tenantId}` | person | `tenantAccess`; 404 unless active joined membership; sets `lastSeenAt` |
| `POST /v1/tenants {personName, tenantName}` | person | 201 `createTenantResponse` (200 for the 10-min repeat) |
| `POST /v1/invitations/:id/accept` | person | 200 `tenantAccess`; 404 not theirs/not pending; 422 `INVITATION_EXPIRED` |
| `POST /v1/invitations/:id/decline` | person | 204 |
| `POST /v1/me/leave` | tenant, action `me.leave` (all roles) | 204; 409 `LAST_OWNER` |

A new tenant gets the default settings and nothing else (no companies, plants, parties, products). Person-level writes are transactional (rolled back on throw).

- [ ] **Step 1:** Add a `people.test.ts` unit test: verify creates exactly one person per mobile across two verifies.
- [ ] **Step 2:** `pnpm --filter @tonnage/mock-api exec vitest run` and `pnpm --filter @tonnage/contract-tests exec vitest run` → identity FAIL.
- [ ] **Step 3:** Implement. `GET /v1/session` sorts as Task 1 says; `invitedByName` from `invitedBy`'s user name.
- [ ] **Step 4:** Both commands → PASS (all M1–M5 on the mock).
- [ ] **Step 5:** Commit `feat(mock-api): people, person sessions, businesses and invitations`.

---

### Task 4: API schema, migration and seed

**Files:**
- Create: `apps/api/drizzle/0008_people.sql` (generated, then reviewed), `apps/api/src/db/schema/people.ts`
- Modify: `apps/api/src/db/schema/users.ts` (`personId`, `joinedAt`, `declinedAt`, `invitedBy`; drop the per-tenant `devices` table; move its writers in `auth/otp.service.ts` and `auth/tokens.ts` to `person_devices`, and check `services/notify/devices.ts` / `routes/notifications.ts`, which use `push_devices`), `apps/api/src/db/schema/auth.ts` (`refreshTokens`: `personId` + `deviceId`, drop `tenantId`/`userId`), `apps/api/src/db/schema/org.ts` (`tenants.createdByPersonId`, `plan` default `'trial'`, `trialEndsAt`), `apps/api/src/db/rls.sql`, `apps/api/src/db/seed.ts`, `apps/api/test/migrate.test.ts`, `apps/api/test/seed.test.ts`, `apps/api/test/rls.test.ts`

**Interfaces — Produces:**
- `people(id uuid pk, mobile text unique, name text null, created_at, updated_at)` — no RLS; only `src/auth` and the security-definer functions touch it; `tonnage_app` has no direct grant.
- `person_devices(id uuid, person_id → people, name text null, created_at, last_seen_at, revoked_at null; pk (id, person_id))` — no RLS, same access rule.
- SQL functions (security definer, `search_path` pinned): `person_memberships(p_person uuid)` → `tenant_id, tenant_name, user_id, role, plant_ids uuid[], last_seen_at, active, joined_at` for joined rows; `person_invitations(p_mobile text, p_now timestamptz)` → pending rows (not joined, not declined, active, `invited_at > p_now - interval '7 days'`) with tenant name, plant names, inviter name.
- Migration data: one `people` row per distinct `users.mobile`; `users.person_id` set for rows with `last_seen_at is not null`, `joined_at = coalesce(last_seen_at, invited_at)`; old `devices` rows copied into `person_devices` (latest `last_seen_at` per id + person); **all existing refresh tokens deleted** (everyone signs in again once; pre-launch).
- `trial_ends_at = created_at + 60 days`.

- [ ] **Step 1: Failing tests:** `migrate.test.ts` — after migrating a database holding the B4 seed, every joined user has a `person_id`, Deepak (invited) has none, `people` count = distinct mobiles; `rls.test.ts` — `tonnage_app` cannot `select` from `people` or `person_devices`; `seed.test.ts` — seed is idempotent and creates people.
- [ ] **Step 2:** `pnpm --filter @tonnage/api exec vitest run test/migrate.test.ts test/rls.test.ts test/seed.test.ts` → FAIL.
- [ ] **Step 3:** Schema, `pnpm --filter @tonnage/api run db:generate`, hand-check the SQL (data steps appended), functions in `rls.sql`, seed.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(api): people, person devices and membership columns (0008)`.

---

### Task 5: API tokens and the person route kind

**Files:**
- Modify: `apps/api/src/auth/tokens.ts`, `apps/api/src/auth/otp.service.ts`, `apps/api/src/http/route.ts`, `apps/api/src/http/auth-hook.ts`, `apps/api/src/routes/auth.ts`, `apps/api/test/tokens.test.ts`, `apps/api/test/auth.test.ts`, `apps/api/test/auth-concurrency.test.ts`

**Interfaces — Produces:**
- `AccessClaims = { kind: 'tenant'; userId; tenantId; deviceId; personId } | { kind: 'person'; personId; deviceId }` — person tokens carry `pid`, `did`, no `tid`; tenant tokens add `pid`.
- `Tokens.issuePersonAccess(personId, deviceId, now)`, `Tokens.issueTenantAccess(user: { id; tenantId; personId }, deviceId, now)`, `Tokens.issuePair(tx, personId, deviceId, tenant: TokenUser | null, now)`, `Tokens.rotateRefresh(db, token, deviceId, tenantId: string | undefined, now): Promise<TokenPair>` (tenant pair only when the membership is active and joined; else `tenantId: null`), `Tokens.revokeDevice(tx, personId, deviceId, now)`, `Tokens.revokeAllForPerson(tx, personId, now)`. Reuse after grace calls `revokeDevice`, not revoke-all.
- `RouteConfig.person?: true` — runs without a tenant transaction, gets `ctx.person = { id, mobile, name, deviceId }`; tenant routes given a person token → 401.
- `loadAuthedUser` also requires `joined_at is not null`.
- OTP: `requestCode(mobile, deviceId, now)` enforces the limits and always sends (no account check); `verify` creates/loads the person, upserts `person_devices`, returns `verifyResponse`.

- [ ] **Step 1: Failing tests** in `tokens.test.ts`: person token rejected by a tenant route (401); reuse after grace revokes only that device (the other device rotates); refresh with a tenant the person left → `tenantId: null`. `auth-concurrency.test.ts`: two concurrent first verifies of one new mobile create one person.
- [ ] **Step 2:** `pnpm --filter @tonnage/api exec vitest run test/tokens.test.ts test/auth.test.ts test/auth-concurrency.test.ts` → FAIL.
- [ ] **Step 3:** Implement (person row lock replaces the user row lock as the rotation lock).
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Commit `feat(api): person tokens, person-device refresh and the person route kind`.

---

### Task 6: API session, business, invitation and leave routes; contract green

**Files:**
- Create: `apps/api/src/routes/session.ts`, `apps/api/src/services/identity.ts`
- Modify: `apps/api/src/server.ts`, `apps/api/src/services/users.ts` (re-invite, `invitedBy`, statuses, deactivate → `revokeAllForPerson` only when no active membership left), `apps/api/src/views/*` user view, `apps/api/test/contract.test.ts` (register `M5_SUITES`), `apps/api/test/route-parity.test.ts` (`B5_IDENTITY_ROUTES`: the 6 new routes), `apps/api/test/policy-matrix.test.ts` (`me.leave`), `apps/api/test/money-leak.test.ts` (walk `GET /v1/session` for plant roles)

**Interfaces — Consumes:** Task 5 `ctx.person`, `Tokens.issueTenantAccess`. **Produces:** the Task 3 route table on the API. `createTenant` inserts tenant, default settings, owner `users` row (`person_id`, `joined_at = now`), sets `people.name` when null, all in one transaction; the 10-minute repeat check reads `tenants.created_by_person_id` + `name` + `created_at`.

- [ ] **Step 1:** Run `pnpm --filter @tonnage/api exec vitest run test/contract.test.ts -t identity` → FAIL.
- [ ] **Step 2:** Implement the routes and services.
- [ ] **Step 3:** `pnpm --filter @tonnage/api exec vitest run test/contract.test.ts test/route-parity.test.ts test/policy-matrix.test.ts test/money-leak.test.ts` → PASS, nothing skipped.
- [ ] **Step 4:** `pnpm --filter @tonnage/api test` → PASS.
- [ ] **Step 5:** Commit `feat(api): sign-up, businesses, invitations and switching business`.

---

### Task 7: App session: person state, choosing and switching business

**Files:**
- Modify: `apps/mobile/src/auth/session.ts`, `apps/mobile/src/api/client.ts`, `apps/mobile/src/api/demo.ts` (switch person = person sign-in + pick that person's tenant), `apps/mobile/src/notifications/usePush.ts` (re-register on tenant change), `apps/mobile/src/prefs/device.ts`
- Create: `apps/mobile/src/api/hooks/session.ts`, `apps/mobile/src/nav/accountRoute.ts`
- Test: `apps/mobile/test/session-tenant.test.ts`, `apps/mobile/test/account-route.test.ts`

**Interfaces — Produces:**
- `SessionStatus = 'loading' | 'signedOut' | 'person' | 'signedIn' | 'locked'`; state gains `tenantId?: string`, `personId?: string`.
- `signIn(pair: VerifyResponse)` → status `person`. `chooseTenant(tenantId: string): Promise<void>` → `POST /v1/session/tenant`, status `signedIn`, bumps `identity`, stores last tenant. `enterTenant(access: TenantAccess)` (after create/accept). `leaveToChooser()` → status `person`, bumps `identity`.
- `refresh()` sends the current `tenantId`; a 200 with `tenantId: null` while one was held → `leaveToChooser()`.
- `init()` refreshes with the remembered tenant (`getLastTenant(personId)` from `prefs/device.ts`, AsyncStorage key `tonnage.lastTenant`, map personId → tenantId).
- `onTenantChange(fn)` listener (like `onSignOut`), called with the old tenant's access token before the switch; `usePush` unregisters there and registers again after.
- `useSessionInfo()` → TanStack query `['session']` on `GET /v1/session`.
- `nextAccountRoute(session: Session, lastTenantId?: string): { kind: 'tenant'; tenantId } | { kind: 'route'; href: '/invitations' | '/choose-business' | '/new-here' }` — invitations first; then several tenants → `/choose-business`; exactly one → that tenant; none → `/new-here`.

- [ ] **Step 1: Failing jest tests:** `account-route.test.ts` covers the four outcomes. `session-tenant.test.ts`: `chooseTenant` bumps identity and stores the last tenant; `refresh with a lost tenant goes to choose business`; `switching business clears the cache and re-registers push` (spy on the push channel's register/unregister).
- [ ] **Step 2:** `pnpm --filter mobile exec jest test/account-route.test.ts test/session-tenant.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS; `pnpm --filter mobile exec jest` → PASS (fix existing tests that call `signIn` with a bare token pair through a `signInAs` helper update).
- [ ] **Step 5:** Commit `feat(mobile): person session, choose and switch business`.

---

### Task 8: App screens 47–51 and Switch business

Read canvas screens 47–51 first (Artifact read of the design canvas URL in CLAUDE.md; follow their links) and match tokens, Inter and the ui kit.

**Files:**
- Create: `apps/mobile/src/copy/account.ts`; `apps/mobile/src/screens/account/NewHereScreen.tsx` (48), `CreateBusinessScreen.tsx` (49), `InvitationsScreen.tsx` (50), `ChooseBusinessScreen.tsx` (51), `BusinessRow.tsx`; routes `apps/mobile/app/(account)/_layout.tsx`, `new-here.tsx`, `create-business.tsx`, `invitations.tsx`, `choose-business.tsx`; `apps/mobile/app/(app)/switch-business.tsx` (renders `ChooseBusinessScreen` in switch mode)
- Modify: `apps/mobile/app/_layout.tsx` (guard: `person` → `(account)`), `apps/mobile/src/screens/SignInScreen.tsx` (47: three notes), `apps/mobile/src/screens/VerifyScreen.tsx` (route with `nextAccountRoute`; drop the tenant-choice branch), `apps/mobile/src/screens/ProfileScreen.tsx` and `MoreScreen.tsx` ("Switch business" row, shown when the person has 2+ businesses or always with "Create a new business" inside), Users screen status labels for `declined` / `expired`
- Test: `apps/mobile/test/account-screens.test.tsx`, `apps/mobile/test/a11y/*` (add the four screens to the audit list)

Copy (exact, in `src/copy/account.ts`):
- 47 notes: "Own a steel business? Sign up and create it." · "Staff are invited by their owner. Use the same number." · "One number works for several groups."
- 48: chip "+91 {phone} verified"; cards "I run a steel business" / "I was invited by my owner"; invited text "Ask your owner to add +91 {phone} in Tonnage → Users"; button "Check again"; link "Wrong number? Change it".
- 49: labels "Your name", "Business group name"; preview "You'll be the Owner"; button "Create business"; `TENANT_LIMIT` → "You can create up to 5 businesses."
- 50: "Invited by {name} · {timeAgo}" or "Expires in {n} days" when ≤ 2 days left; buttons "Decline" / "Join"; link "or Create your own business"; role lines: owner "Everything, including money and settings", city_staff "Orders, dispatch, brokers and reports", plant_head "Trucks and weights at {plants}, no prices", supervisor "Weighs trucks at {plant}, no prices".
- 51: "Signed in as +91 {phone}"; tag "Last used"; "Create a new business"; "Sign out".

- [ ] **Step 1: Failing tests** in `account-screens.test.tsx` (mock target): a new number lands on New here; "I run a steel business" → Create business; creating "Jain Steels" lands on Home with the name shown; a person with two businesses lands on Choose business with "Last used" on the most recent; Join on an invitation lands on that role's home; Decline removes the card; "Check again" refetches `['session']`; Switch business from Profile changes `GET /v1/me` tenant and empties the old tenant's cached orders; a11y audit passes on all four screens.
- [ ] **Step 2:** `pnpm --filter mobile exec jest test/account-screens.test.tsx` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS; `pnpm --filter mobile exec jest` and `pnpm lint` → PASS.
- [ ] **Step 5:** Emulator check (mock mode, then http mode against `dev:api`): new number `98999 00001` → New here → create "Jain Steels" → empty Home; Rajesh's number → Home directly (one business); invite `98999 00002` from Users, sign in with it → invitation → Join → supervisor Tasks. Screenshot each.
- [ ] **Step 6:** Commit `feat(mobile): sign-up, new here, create business, invitations and choose business (47–51)`.

---

### Task 9: Delivery

**Files:** `CHANGELOG.md` (`[Unreleased]`), `apps/api/package.json` + `apps/api/test/meta.test.ts` (`0.5.0`), `CLAUDE.md` (identity model, person vs tenant tokens, `(account)` route group, `person: true` routes, the deviation above), `docs/superpowers/plans/signup-fresh-start.md` (committed on this branch).

- [ ] **Step 1:** Meta test expects `0.5.0` → run → FAIL; bump → PASS.
- [ ] **Step 2:** `pnpm lint && pnpm typecheck && pnpm test` → all pass.
- [ ] **Step 3:** Commit `chore: TON-62 identity changelog, docs and apiVersion 0.5.0`; push; open the PR with the emulator record; wait for `verify`.
