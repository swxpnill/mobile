# Profile and Privacy & security Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split "who I am" (Profile, edit one field at a time) from "how I sign in" (Privacy & security), give every role the same More layout, and add `PATCH /v1/me {name?, mobile?, designation?}` on both backends.

**Architecture:** One shared body schema and a widened `meSchema`; the mock and the API each add `PATCH /v1/me`, which updates the person and every membership (API: one security-definer SQL function) and writes `user.profile_updated`. The app gets `/profile` and `/privacy-security`, a profile card at the top of a single More screen for all roles (supervisors' third tab becomes More), and Settings keeps preferences only.

**Tech Stack:** zod 4, Fastify + Drizzle + Postgres (RLS, security-definer functions), mock-api, Expo Router, TanStack Query, jest + RNTL 14, vitest, `expo-haptics` (new, ships in Expo Go).

**Spec:** `docs/superpowers/specs/2026-12-11-profile-privacy-design.md`

## Global Constraints

- Branch `feat/profile-privacy`; Conventional Commits with scope; commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Tests first: every task starts with a failing test.
- Name 2–60 characters trimmed (`displayNameSchema`); mobile through `mobileInputSchema` / `normalizeIndianMobile`; designation trimmed, ≤ 60, `''` → `null`.
- Photo, Download my data, Delete my account, Privacy policy: rows marked Coming soon, no backend.
- No on/off switch for the phone lock; unlock method is information.
- Role, plants and business are never editable by the person.
- Colours only from tokens; copy in `src/copy/profile.ts`; cards radius 16, hairline dividers, rows ≥ 56 dp, section labels 11 uppercase muted (existing `Group` / `SectionLabel`).
- Every new row passes `test/a11y/audit.ts` and reads "{Label}, {value}, button" when tappable.
- Reduce motion respected (existing `Sheet` fades); haptic on a successful Save only.
- No client names or emails in code, tests or docs (DATA-1): use `acme.example` sample people.
- `apiVersion` 0.11.0; migration 0015.
- Scripts work in Git Bash and PowerShell; Expo Go only.

## Review Focus

1. **A mobile typed in any shape** ("098261 00012", "+91 98261-00012", spaces) saves as `+919826100012` and shows formatted → Task 2 contract case and Task 6 sheet case.
2. **A name with spaces around it** saves trimmed; spaces only, or one letter, is refused inside the field and nothing is sent → Task 6.
3. **A failed save** (offline or 5xx) rolls the More card and Profile back to the old value, keeps the sheet open with what was typed, and shows the error in the sheet → Task 6.
4. **Clearing the designation** saves `null`, and the row shows "Add" again → Task 2 and Task 6.
5. **Double tap on Save** sends one request → Task 6.

---

### Task 1: Shared schemas

**Files:**
- Modify: `packages/shared/src/schemas/common.ts`, `packages/shared/src/schemas/me.ts`
- Test: `packages/shared/src/schemas/schemas.test.ts`

**Interfaces:**
- Produces:
  - `designationSchema` (common.ts): `z.string().trim().max(60)` → `string | null` (`''` → `null`).
  - `updateMeBodySchema` (me.ts): `z.object({ name: displayNameSchema.optional(), mobile: mobileInputSchema.optional(), designation: designationSchema.optional() }).strict()` refined to at least one key; `type UpdateMeBody = z.output<typeof updateMeBodySchema>`.
  - `meSchema` gains `email: z.email()`, `designation: z.string().nullable()`, `joinedAt: z.iso.datetime().nullable()`.

- [ ] **Step 1: Write the failing tests** in `schemas.test.ts`, `describe('updateMeBodySchema')`:
  - `{ name: '  Rahul Mehta  ' }` → `{ name: 'Rahul Mehta' }`; `{ name: 'R' }` fails; `{ name: '   ' }` fails.
  - `{ mobile: '098261 00012' }` → `{ mobile: '+919826100012' }`; `{ mobile: '12345' }` fails.
  - `{ designation: '' }` → `{ designation: null }`; `{ designation: '  Director ' }` → `'Director'`; 61 characters fails.
  - `{}` fails; `{ email: 'x@y.example' }` fails (strict).
  - `meSchema` refuses a body without `email`, accepts `designation: null, joinedAt: null`.
- [ ] **Step 2: Run** `pnpm --filter @tonnage/shared exec vitest run src/schemas/schemas.test.ts` — Expected: FAIL (`updateMeBodySchema` not exported).
- [ ] **Step 3: Implement** the three exports above; export them from the package index.
- [ ] **Step 4: Run** the same command — Expected: PASS. Then `pnpm --filter @tonnage/shared typecheck`; mock-api and API typecheck now fail on `toMe` (fixed in Tasks 3 and 4).
- [ ] **Step 5: Commit** `feat(shared): update-me body, designation, me email and joinedAt`.

### Task 2: Contract cases for `PATCH /v1/me`

**Files:**
- Modify: `packages/contract-tests/src/suites/me.contract.ts`

**Interfaces:**
- Consumes: Task 1 schemas; harness `signIn` / `tokenFor` helpers already used in `me.contract.ts`; `signUpAndJoin` and `INVITEE_PASSWORD` from `harness.ts` for a person in two businesses.

- [ ] **Step 1: Write the failing cases** (`describe('PATCH /v1/me')`):
  - `GET /v1/me` includes `email` (`rahul.mehta@acme.example`), `designation: null`, `joinedAt` a datetime.
  - Rahul sends `{ name: '  Rahul M. ', mobile: '+91 98261-00012', designation: 'Director' }` → 200, body parses with `meSchema`, `name 'Rahul M.'`, `mobile '+919826100012'`, `designation 'Director'`; a second `GET /v1/me` returns the same.
  - `{ designation: '' }` → 200 with `designation: null`.
  - 422 `VALIDATION` for `{ name: 'R' }`, `{ mobile: '12345' }`, `{}`, `{ email: 'a@b.example' }`, `{ role: 'owner' }`.
  - Rohit (supervisor) and Kavya (plant head) may edit themselves (200).
  - A person in two businesses (owner of a second business made with `POST /v1/tenants`): renaming in one shows the new name and mobile in the other after `POST /v1/session/tenant`.
  - The owner's `GET /v1/users` shows Rohit's new name and mobile after Rohit's edit.
- [ ] **Step 2: Run** `pnpm --filter @tonnage/contract-tests exec vitest run -t "PATCH /v1/me"` — Expected: FAIL (404 / missing fields).
- [ ] **Step 3: Commit** with Task 3 (the suite stays red until the mock has the route).

### Task 3: Mock `PATCH /v1/me`

**Files:**
- Modify: `packages/mock-api/src/store.ts` (`PersonRec.designation: string | null`, seed and `ensurePerson` set `null`), `packages/mock-api/src/views.ts` (`toMe(u, t, person)` adds `email`, `designation`, `joinedAt`), `packages/mock-api/src/handlers/me.ts`
- Test: contract cases from Task 2 (mock target), `packages/mock-api/src/handlers.smoke.test.ts`

**Interfaces:**
- Consumes: `updateMeBodySchema`.
- Produces: route `PATCH /v1/me` (`action: 'self.view'`, `transactional: true`) answering `Me`; activity `{ entityType: 'user', entityId: user.id, action: 'user.profile_updated', meta: { fields: string[] } }` (field names only, sorted).

- [ ] **Step 1:** Add a smoke case: activity `user.profile_updated` with `meta.fields ['mobile','name']` after a name + mobile save.
- [ ] **Step 2: Run** the smoke test and the contract suite on the mock — Expected: FAIL.
- [ ] **Step 3: Implement:** update `person.name/mobile/designation` and, for name and mobile, every `UserRec` with that `personId` (`version + 1`, `updatedAt`); every `toMe` caller passes the person.
- [ ] **Step 4: Run** `pnpm --filter @tonnage/contract-tests exec vitest run src/mock.test.ts` and `pnpm --filter @tonnage/mock-api test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(mock-api,contract-tests): PATCH /v1/me with designation`.

### Task 4: API `PATCH /v1/me`

**Files:**
- Create: `apps/api/drizzle/0015_person_designation.sql` (drizzle-kit generate)
- Modify: `apps/api/src/db/schema/people.ts` (`designation: text('designation')`), `apps/api/src/db/rls.sql`, `apps/api/src/http/auth-hook.ts` (`AuthedUser` + `personId: string | null`, `email: string`, `designation: string | null`, `joinedAt: Date | null` from the joined person), `apps/api/src/views/users.ts` (`toMe`), `apps/api/src/routes/me.ts`, `apps/api/package.json` (0.11.0)
- Test: `apps/api/test/contract.test.ts` (M1 includes `me`), `apps/api/test/route-parity.test.ts`, `apps/api/test/policy-matrix.test.ts`, `apps/api/test/meta.test.ts`, `apps/api/test/email-auth-schema.test.ts`

**Interfaces:**
- Produces: SQL `auth_set_person_profile(p_person uuid, p_name text, p_mobile text, p_designation text, p_set_designation boolean, p_now timestamptz) returns void` (security definer, `tonnage_app` execute only): locks the person row first, updates `people` columns that are not null (designation when `p_set_designation`), then every `users` row of the person (`name`, `mobile`, `version + 1`, `updated_at`). `auth_set_person_mobile` stays and calls it.

- [ ] **Step 1: Write the failing tests:** route-parity and policy-matrix counts +1 (one more business route, `PATCH /me`, action `self.view`); meta expects `0.11.0`; `email-auth-schema.test.ts` case "auth_set_person_profile is closed to PUBLIC, open to tonnage_app and updates every membership".
- [ ] **Step 2: Run** `pnpm --filter @tonnage/api exec vitest run test/route-parity.test.ts test/policy-matrix.test.ts test/meta.test.ts test/email-auth-schema.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the migration, the function, `AuthedUser` fields, `toMe`, and the route (business route, body `updateMeBodySchema`, calls the function in `tx`, `logActivity` as Task 3, answers `toMe` of the updated user).
- [ ] **Step 4: Run** the four files, then `pnpm --filter @tonnage/api exec vitest run test/contract.test.ts -t "PATCH /v1/me"` and `test/migrate.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): PATCH /v1/me, people.designation (migration 0015); apiVersion 0.11.0`.

### Task 5: App data layer and building blocks

**Files:**
- Create: `apps/mobile/src/copy/profile.ts`, `apps/mobile/src/ui/DetailRow.tsx`, `apps/mobile/src/api/hooks/profile.ts`
- Modify: `apps/mobile/src/ui/index.ts`, `apps/mobile/package.json` (`expo-haptics` via `npx expo install expo-haptics`), `apps/mobile/test/setup` mocks (haptics no-op)
- Test: `apps/mobile/test/profile-data.test.tsx`

**Interfaces:**
- Produces:
  - `PROFILE_COPY` (exact strings: title `'Profile'`, `personal 'Personal'`, `work 'Work'`, `workNote 'Managed by your owner'`, `name 'Name'`, `email 'Email'`, `verified 'Verified'`, `emailNote 'You sign in with this email. It can’t be changed here.'`, `mobile 'Mobile'`, `mobileHint 'Used for calls and WhatsApp'`, `designation 'Designation'`, `designationHint 'For example, Director'`, `add 'Add'`, `business 'Business'`, `role 'Role'`, `plants 'Plant / units'`, `memberSince 'Member since'`, `save 'Save'`, `saved 'Saved'`, `photo 'Profile photo'`, `comingSoon 'Coming soon'`, `nameRule 'Use 2 to 60 characters'`, `mobileRule 'Enter a 10-digit mobile number'`, `designationRule 'Use up to 60 characters'`).
  - `DetailRow({ label, value, onPress?, trailing?, accessibilityLabel? })`: label 12 muted over value 15, min height 56, chevron when `onPress`; spoken `"{label}, {value}, button"` when pressable.
  - `useUpdateProfile()`: `useMutation<Me, Error, UpdateMeBody>`; `onMutate` sets `ME_KEY` optimistically (name, mobile formatted as normalised, designation) and returns the previous value; `onError` restores; `onSuccess` sets `ME_KEY` and patches the session's person name/mobile.
- [ ] **Step 1: Write failing tests:** `DetailRow` reads "Mobile, +91 98261 00012, button" and passes `auditA11y`; `useUpdateProfile` updates `ME_KEY` before the request resolves and restores it when the mock answers 500 (Demo `failNext`).
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/profile-data.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement** the three files and the dependency.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): profile copy, DetailRow, useUpdateProfile; expo-haptics`.

### Task 6: Profile screen and edit sheet

**Files:**
- Create: `apps/mobile/src/screens/profile/ProfileScreen.tsx`, `apps/mobile/src/screens/profile/EditFieldSheet.tsx`, `apps/mobile/app/(app)/profile.tsx`
- Test: `apps/mobile/test/profile-screen.test.tsx`

**Interfaces:**
- Consumes: `useMe`, `useUpdateProfile`, `DetailRow`, `PROFILE_COPY`, `scopeLine`/`ROLE_LABEL` (`src/nav/roles.ts`), `Sheet`, `showToast`, `TextField`.
- Produces: `EditFieldSheet({ field: 'name' | 'mobile' | 'designation', initial, onClose })` — one field, `[Save]`, Enter saves, Save disabled while unchanged / invalid / saving, errors inside the field (client rule first, then server `VALIDATION` details), on success haptic + toast `'Saved'` + close.

- [ ] **Step 1: Write failing tests:**
  - Renders hero (72 px initials, name, role chip with scope), Personal rows, Work rows (Business, Role, Plant / units, Member since) with `'Managed by your owner'`; passes `auditA11y`.
  - Name: `'  R  '` shows `'Use 2 to 60 characters'` in the field and sends nothing; `'  Rahul M. '` saves `'Rahul M.'`, toast `'Saved'`, the ProfileCard (Task 8) and `useMe` show it.
  - Mobile: `'098261 00012'` saves and the row shows `'+91 98261 00012'`; `'12345'` shows the rule.
  - Designation: empty row shows `'Add'`; saving `''` after `'Director'` shows `'Add'` again.
  - Email row opens a sheet with `emailNote` and no field.
  - Failure: Demo `failNext('network')` → error in the sheet, typed value kept, the row and More card show the old name.
  - Double press on Save → one `PATCH /v1/me`.
  - Camera badge opens a sheet "Profile photo · Coming soon".
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/profile-screen.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement** the screen, sheet and route (`Screen` with back and title `'Profile'`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile): Profile screen with one-field edit sheets`.

### Task 7: Privacy & security

**Files:**
- Create: `apps/mobile/src/screens/security/PrivacySecurityScreen.tsx`, `apps/mobile/app/(app)/privacy-security.tsx`
- Delete: `apps/mobile/src/screens/security/SecurityScreen.tsx`, `apps/mobile/src/screens/security/AccountGroup.tsx`, `apps/mobile/app/(app)/security.tsx`
- Modify: `apps/mobile/src/screens/SettingsScreen.tsx` (drop the Security section), `apps/mobile/src/copy/unlock.ts` (section labels if needed)
- Test: `apps/mobile/test/privacy-security.test.tsx` (moves the cases of `security-screen.test.tsx`, which is deleted)

**Interfaces:**
- Consumes: the existing pieces of `SecurityScreen` (unlock method line, Change PIN with `VerifyCurrentPin`, auto-lock choices, `Phones` with Confirm it's you), `/change-password`, session person email.
- Produces: sections `'Sign-in'` (Change password → `/change-password`; Email `"{email} · used to sign in"`), `'App lock'` (Unlocks with, Change PIN when PIN, Auto-lock), `'Devices'` (Signed-in phones, This phone first), `'Privacy'` (Privacy policy, Download my data, Delete my account in `dgt`, all `comingSoon`).

- [ ] **Step 1: Write failing tests:** the four sections and their rows; Change password goes through Confirm it's you to `/change-password`; signing out another phone still asks Confirm it's you; the existing change-password success copy names the other phones signed out; **one place:** render Settings (owner, supervisor), Profile and More and assert none contains `'Change password'`, `'Auto-lock'`, `'Signed-in phones'` or `'Delete my account'`; `auditA11y` passes.
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/privacy-security.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement** the screen (move, not copy, the Security parts), delete the old files and route, drop Settings' Security section.
- [ ] **Step 4: Run** the test and `pnpm --filter mobile typecheck` — Expected: PASS, no import of the deleted files.
- [ ] **Step 5: Commit** `feat(mobile): Privacy & security; Settings keeps preferences only`.

### Task 8: One More for every role

**Files:**
- Modify: `apps/mobile/src/screens/ProfileCard.tsx` (whole card a button → `/profile`, chevron, `"{Role} · {Business}"`), `apps/mobile/src/screens/MoreScreen.tsx`, `apps/mobile/src/screens/SignOutRow.tsx` (plain red row), `apps/mobile/src/nav/tabs.ts` (`supervisor: ['tasks','done','more']`, `TabKey` without `'profile'`), `apps/mobile/src/onboarding/tours.ts` (`tab.profile` → `tab.more`), `apps/mobile/src/screens/SettingsScreen.tsx` (supervisors: theme, text size, units)
- Delete: `apps/mobile/src/screens/ProfileScreen.tsx`, `apps/mobile/app/(app)/(tabs)/profile.tsx`
- Test: `apps/mobile/test/shell.test.tsx`, `apps/mobile/test/router.test.tsx`, `apps/mobile/test/a11y.test.tsx`

**Interfaces:**
- Consumes: `/profile` (Task 6), `/privacy-security` (Task 7).
- Produces: More order — ProfileCard; Needs attention (when allowed); Masters; Money & reports; Admin (owner, with Settings) or a Settings row; for supervisors a Notifications row with badge; section `'Account'` (Privacy & security, Help & tour, Switch business); the Demo tools / Tonnage group; spacer; Sign out.

- [ ] **Step 1: Write failing tests:** `tabsForRole('supervisor')` is `['tasks','done','more']`; each role's More shows the card `"{name}"` + `"{Role} · Acme Group"` and pressing it navigates to `/profile`; the Account group has Privacy & security and Help & tour, Switch business only with two memberships; Sign out is the last row; the supervisor's More shows Notifications and Settings; `TasksScreen`'s avatar still navigates to `/profile`; router test: a supervisor lands on Tasks and the More tab renders; `auditA11y` over More for owner, plant head, supervisor.
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/shell.test.tsx test/router.test.tsx test/a11y.test.tsx` — Expected: FAIL.
- [ ] **Step 3: Implement** the changes and deletions.
- [ ] **Step 4: Run** the three files, then the full mobile suite `pnpm --filter mobile exec jest` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(mobile)!: one More for every role; supervisors' Profile tab becomes More`.

### Task 9: Wrap-up

**Files:**
- Modify: `CLAUDE.md` (done list, an "Account screens" bullet: `/profile`, `/privacy-security`, `PATCH /v1/me`, designation, supervisor tabs `tasks | done | more`; Mobile layout), `CHANGELOG.md` (Unreleased: Added + Changed, `apiVersion` 0.11.0)

- [ ] **Step 1: Run** `pnpm lint && pnpm typecheck && pnpm test` (the API suite includes contract M1–M8) — Expected: all green.
- [ ] **Step 2: Emulator check** (Expo Go, mock): More card → Profile → edit name (More card updates) → Privacy & security sections; supervisor More tab. Screenshots stay out of the repo.
- [ ] **Step 3: Commit** `docs: profile and privacy & security` and open the PR to `main`.
