# TON-62 PR 3a Setup Guide Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Server-computed setup status for new businesses, the owner's Home setup card, first-run empty states with reasons and allowed actions, and "You're in" for invited staff.

**Architecture:** A pure `setupStatus(facts, stored)` in `packages/shared` decides every step. The mock and the API gather counts and call it behind `GET /v1/setup` plus four owner-only writes, with contract suite M7 first. The app reads it with TanStack Query, refreshes it after any save, and renders `SetupHome`, `FirstRunEmpty` and `YoureIn`.

**Tech Stack:** zod, vitest, Fastify + Drizzle (migration 0011), Expo Router, TanStack Query, jest + RNTL.

**Spec:** `docs/superpowers/specs/2026-12-07-setup-guide-design.md` (§ numbers below).

## Global Constraints

- Contract test first; mock and API identical; `packages/shared` imports nothing from React Native.
- Owner-only routes: action `settings.manage`; others 403. Out-of-scope 404, never 403.
- Steps and copy exactly as spec §3.2 / §4.2–4.4; skippable only `partners`, `team`.
- Colours from tokens; copy in `src/copy/setup.ts`; 44 dp targets; a11y audit and dark theme on new surfaces.
- `apiVersion` → `0.7.0`. Neutral sample world in tests (DATA-1).

## Rulings taken while planning

- **`offered` = the business was created by sign-up** (`createdByPersonId` not null, already stored by both backends), instead of a new `setup_guide` column. Same behaviour as spec §3.1, one column fewer. Migration 0011 adds only `setup_dismissed_at` and `setup_skipped`.
- **Setup refreshes after every successful mutation** through the root `QueryClient`'s `MutationCache.onSuccess` (invalidate `['setup']`), instead of listing each hook (§4.1). No save is ever missed.

## Review Focus

1. **A skipped step that later gets data shows done, not skipped** (done wins). Test: Task 1 `done wins over skipped`.
2. **Hiding the guide offline:** the optimistic hide must roll back with a toast if the request fails, and never leave a half state. Test: Task 6 `hide offline rolls back`.
3. **An established business (sample/Agrawal world) never shows the card**, even with zero orders. Test: Task 6 `sample business shows the dashboard`.
4. **A city staff member in a new business** sees empty states without owner-only actions and without "Continue setup". Test: Task 7 `city staff: no setup row, no invite`.
5. **Plant step with no company:** no Start on step 2 until step 1 is done. Test: Task 6 `plant waits for a company`.

---

### Task 1: Setup rules and schemas (shared)

**Files:**
- Create: `packages/shared/src/rules/setup.ts`, `packages/shared/src/schemas/setup.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/src/rules/setup.test.ts`

**Interfaces:**
- Produces:
  - `SETUP_STEPS = ['company','plant','products','customers','partners','team','firstOrder'] as const`, `type SetupStepKey`, `SKIPPABLE_STEPS = ['partners','team'] as const`
  - `interface SetupFacts { companies: { name: string; code: string }[]; plants: { name: string; location: string }[]; products: number; customers: number; brokers: number; transporters: number; teammates: number; firstOrderNumber: string | null }` (first-created first, active records only)
  - `interface SetupStored { offered: boolean; dismissed: boolean; skipped: SetupStepKey[] }`
  - `setupStatus(f: SetupFacts, s: SetupStored): SetupStatus`
  - `setupStatusSchema` (zod) for `{ offered, dismissed, complete, doneCount, total: 7, next: SetupStepKey|null, steps: { key, state: 'done'|'skipped'|'todo', summary: string|null, skippable: boolean, waitingFor: SetupStepKey[] }[] }`, `setupSkipBodySchema = z.object({ step: z.enum(SKIPPABLE_STEPS) })`
  - `shortCompanyName(name)` reused from where the app has it today, or a local helper that takes the first word ("Aarav Ispat Pvt Ltd" → "Aarav Ispat": drop `Pvt Ltd`, `LLP`, `Ltd`)

- [ ] **Step 1: Write the failing tests**
  - `empty business: all todo, next company, doneCount 0, waitingFor products+customers on firstOrder`
  - `summaries`: company → `'Alpha Ispat · ALP'`; plant → `'Birchwood, Raipur'`; products 1 → `'1 product'`, 3 → `'3 products'`; customers 2 → `'2 customers'`; partners `{brokers:2, transporters:0}` → `'2 brokers'`, `{1,1}` → `'1 broker, 1 transporter'`; team 3 → `'3 people'`, 1 → `'1 person'`; firstOrder → the number
  - `done wins over skipped` (`skipped:['partners']`, brokers 1 → `done`)
  - `skipped counts toward doneCount; complete when all done or skipped`
  - `next skips steps waiting for others` (products done, customers todo → next customers, never firstOrder)
  - `plant is never next before a company exists`
- [ ] **Step 2: Run** `pnpm --filter @tonnage/shared exec vitest run src/rules/setup.test.ts`. Expected: FAIL (module missing)
- [ ] **Step 3: Implement** in the files above. `next`: the first `todo` step whose `waitingFor` is empty; `plant` also waits for `company`.
- [ ] **Step 4: Run** the same command. Expected: PASS
- [ ] **Step 5: Commit** `feat(shared): setup status rules and schemas`

---

### Task 2: Contract suite M7 "setup"

**Files:**
- Create: `packages/contract-tests/src/suites/setup.contract.ts`
- Modify: `packages/contract-tests/src/index.ts` (`M7_SUITES = [setup]`, add to `CONTRACT_SUITES`), `apps/api/test/contract.test.ts` (`...M7_SUITES`)

**Interfaces:**
- Consumes: Task 1 `setupStatusSchema`; harness `personSignIn`, `call`, `expectOk`, `expectError`, `signIn`, `PEOPLE`.

- [ ] **Step 1: Write the suite** (spec §3.6, one `useTarget`; a new business via `POST /v1/tenants` as in `identity.contract.ts`; masters created through the real routes):
  - `a business created by sign-up is offered the guide, all todo`
  - `steps tick from real data` (company, then plant, product, customer; firstOrder `waitingFor` empties after both)
  - `skip partners, then a broker makes it done; unskip`
  - `only partners and team can be skipped` (422 `VALIDATION`, `step`)
  - `an invitation ticks team; a declined one alone does not`
  - `dismiss then show`
  - `the sample business is not offered` (owner Rahul: `offered` false)
  - `other roles are refused` (Pooja, Kavya, Rohit → 403 `FORBIDDEN` on GET)
  - `complete when every step is done or skipped`
- [ ] **Step 2: Run on the mock** `pnpm --filter @tonnage/contract-tests exec vitest run -t "setup"`. Expected: FAIL (404s)
- [ ] **Step 3: Commit** `test(contract): M7 setup suite`

---

### Task 3: Mock API

**Files:**
- Modify: `packages/mock-api/src/store.ts` (`TenantRec.setupDismissedAt?: string | null`, `setupSkipped?: SetupStepKey[]`; `parseSnapshot` leaves missing as defaults), `packages/mock-api/src/index.ts` (register)
- Create: `packages/mock-api/src/handlers/setup.ts` (`setupFacts(state, tenantId, userId): SetupFacts`, routes `GET /v1/setup`, `POST /v1/setup/skip`, `/unskip`, `/dismiss`, `/show`; writes `transactional: true`, `idempotent: true` on the POSTs; activity `setup.step_skipped|step_unskipped|dismissed|shown`)

**Interfaces:**
- Consumes: Task 1 `setupStatus`, `setupSkipBodySchema`.

- [ ] **Step 1: Run** the M7 suite on the mock (already failing from Task 2).
- [ ] **Step 2: Implement.** `teammates` = memberships of the tenant other than the caller's, joined or invited and not declined (`membershipStatus` not `declined`). Active records only.
- [ ] **Step 3: Run** `pnpm --filter @tonnage/mock-api exec vitest run` and `pnpm --filter @tonnage/contract-tests exec vitest run`. Expected: all PASS
- [ ] **Step 4: Commit** `feat(mock-api): setup status and its owner routes`

---

### Task 4: API

**Files:**
- Create: `apps/api/drizzle/0011_setup_guide.sql` (+ journal entry, idx 11), `apps/api/src/routes/setup.ts`, `apps/api/src/services/setup.ts` (`loadSetupFacts(tx, tenantId, userId): Promise<SetupFacts>`)
- Modify: `apps/api/src/db/schema/org.ts` (`setupDismissedAt: tstz('setup_dismissed_at')`, `setupSkipped: text('setup_skipped').array().notNull().default(sql\`'{}'::text[]\`)`), `apps/api/src/server.ts` (register), `apps/api/package.json` (`0.7.0`), `apps/api/test/meta.test.ts`, `apps/api/test/route-parity.test.ts` and `apps/api/test/policy-matrix.test.ts` (the five routes)
- Test: `apps/api/test/migrate.test.ts` (columns and defaults on an existing tenant)

- [ ] **Step 1: Write the failing migration test** `0011 adds setup_dismissed_at (null) and setup_skipped ('{}') to existing tenants`.
- [ ] **Step 2: Run** it and `contract.test.ts -t setup`. Expected: FAIL
- [ ] **Step 3: Implement**: counts in the tenant transaction (RLS), the same `setupStatus`, `offered = created_by_person_id is not null`.
- [ ] **Step 4: Run** `pnpm --filter @tonnage/api exec vitest run`. Expected: all PASS (M1–M7, policy matrix, route parity, money-leak, migrate)
- [ ] **Step 5: Commit** `feat(api): setup status and its owner routes (0.7.0)`

---

### Task 5: App data layer

**Files:**
- Create: `apps/mobile/src/api/hooks/setup.ts`, `apps/mobile/src/copy/setup.ts`, `apps/mobile/src/screens/setup/stepRoutes.ts`
- Modify: `apps/mobile/app/_layout.tsx` (`new QueryClient({ mutationCache: new MutationCache({ onSuccess: () => qc.invalidateQueries({ queryKey: SETUP_KEY }) }) })`)
- Test: `apps/mobile/test/setup-data.test.tsx`

**Interfaces:**
- Produces:
  - `SETUP_KEY = ['setup'] as const`
  - `useSetup()` (enabled when signed in and `can(role,'settings.manage')`), `useSkipStep()`, `useUnskipStep()`, `useDismissSetup()` (optimistic: sets `dismissed: true`, rolls back on error), `useShowSetup()`
  - `stepHref(key: SetupStepKey, s: SetupStatus, firstCompanyId: string | null): Href | null`:
    - company `'/companies/new'`
    - plant `{ pathname: '/companies/plant', params: { companyId } }` (null without a company)
    - products `'/products/form'`
    - customers `{ pathname: '/parties/form', params: { type: 'customer' } }`
    - partners `{ ..., type: 'broker' }`
    - team `'/users/invite'`
    - firstOrder `'/order-form'`
  - copy: step labels and hints from the canvas, `title(business)` `Let's set up ${business}`, `doneOf(n)`, `hide`, `hidden`, `undo`, `skip` "Skip for now", `skipped` "Skipped · Add later", `waiting` "After a product and a customer", `continueSetup(n)` `Continue setup · ${n} of 7`

- [ ] **Step 1: Write failing tests**:
  - `useSetup loads for the owner and is off for city staff`
  - `a save elsewhere refreshes setup` (create a company through `api`/a mutation → setup refetched)
  - `stepHref maps every step and waits plant on a company`
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/setup-data.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same. Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): setup status hooks, routes and copy`

---

### Task 6: Home setup card (screen 52)

**Files:**
- Create: `apps/mobile/src/screens/setup/SetupHome.tsx`, `apps/mobile/src/screens/setup/SetupStepRow.tsx`
- Modify: `apps/mobile/src/screens/home/HomeScreen.tsx` (render `SetupHome` when `offered && !dismissed && !complete`)
- Test: `apps/mobile/test/setup-home.test.tsx`

- [ ] **Step 1: Write failing tests** (a new business via `POST /v1/tenants` on the mock; the sample business for the negative case):
  - `new business: Let's set up, 0 of 7, Start on Add your first company`
  - `Start opens the company form` (router push `/companies/new`)
  - `plant waits for a company`
  - `rows tick as data is added, with the summary` (create a company → "Alpha Ispat · ALP", 1 of 7)
  - `skip and add later on step 5`
  - `hide shows the dashboard with Undo; Undo brings it back`
  - `hide offline rolls back`
  - `sample business shows the dashboard`
  - a11y audit and dark-theme check of the card
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/setup-home.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement** following canvas `SetupHome` (business pill, Help, avatar, date, title; card with the bar; rows: done ticked and struck through, next highlighted with Start, todo tappable, skipped "Skipped · Add later"; "Hide guide — find it later in Help & tour").
- [ ] **Step 4: Run** it plus `test/home*.test.tsx`. Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): Home setup card for a new business`

---

### Task 7: Empty states (screen 54)

**Files:**
- Create: `apps/mobile/src/screens/setup/FirstRunEmpty.tsx` (`{ icon, title, body, action?: { label; onPress; allowed: boolean } }`, plus the "Continue setup · x of 7" row for the owner while `offered && !complete`)
- Modify:
  - `src/screens/orders/FirstRun.tsx`: the owner's checklist from `useSetup` (the same 7 steps), the Excel line removed; the reason "Needs a product and a customer first." while step 7 waits
  - `src/screens/dispatch/DispatchScreen.tsx`
  - `src/screens/parties/PartiesScreen.tsx`
  - `src/screens/products/ProductsScreen.tsx`
  - `src/screens/reports/ReportsScreen.tsx`
  - `src/screens/money/BrokerDuesScreen.tsx`
  - `src/screens/notifications/NotificationsScreen.tsx`
- Test: `apps/mobile/test/first-run-empty.test.tsx`

- [ ] **Step 1: Write failing tests**: one per screen with the spec §4.3 title, body and action, plus:
  - `owner in setup sees Continue setup`
  - `city staff: no setup row, no invite`
  - `plant head: no add actions`
  - `Orders checklist uses the 7 steps and has no Excel line`
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/first-run-empty.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it plus `test/orders*.test.tsx test/dispatch.test.tsx test/parties.test.tsx test/products.test.tsx test/money.test.tsx test/notifications.test.tsx test/reports*.test.tsx`. Expected: PASS (update only assertions that pinned the old copy, keeping their intent)
- [ ] **Step 5: Commit** `feat(mobile): first-run empty states with reasons and next steps`

---

### Task 8: "You're in" (screen 55) and Help & tour

**Files:**
- Create: `apps/mobile/src/screens/setup/YoureIn.tsx` (`{ role, plantName, businessName, onTour }`)
- Modify:
  - `src/screens/supervisor/TasksScreen.tsx`: shown when there are no tasks, nothing done today, and the role tour isn't done (`tourDone` for this person)
  - the plant head's Home, when it has no orders for their plants (same condition)
  - `src/screens/help/HelpTourScreen.tsx`: the owner's "Set up Tonnage" row → `useShowSetup` then `router.replace('/')`
- Test: `apps/mobile/test/youre-in.test.tsx`

- [ ] **Step 1: Write failing tests**:
  - `supervisor with nothing: You're in, Rohit, Birchwood copy, Joined ... as Supervisor, tour starts`
  - `after the tour it is the plain empty state`
  - `plant head with no orders sees You're in`
  - `Help & tour Set up Tonnage shows the card again`
  - a11y audit
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/youre-in.test.tsx`. Expected: FAIL
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it plus `test/supervisor.test.tsx test/onboarding*.test.tsx test/help*.test.tsx`. Expected: PASS
- [ ] **Step 5: Commit** `feat(mobile): You're in for invited staff; Set up Tonnage in Help & tour`

---

### Task 9: Docs and full verification

- [ ] **Step 1: Run** `pnpm lint`, `pnpm typecheck`, `pnpm test`. Expected: all green.
- [ ] **Step 2: Update** CLAUDE.md (a "Setup guide (TON-62 PR 3a)" paragraph, M7, `apiVersion` 0.7.0), CHANGELOG (Added), and the TON-62 Notion card.
- [ ] **Step 3: Commit** `docs: TON-62 PR 3a changelog and CLAUDE.md (0.7.0)`, push, and open the PR stacked on #21.
