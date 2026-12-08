# Setup guides and company colour (TON-62 PR 3b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Seven spotlight guides over the real setup forms (canvas 53), chained by Save & continue, plus an optional company colour.

**Architecture:** The company colour is a stored palette slot (`colorSlot 0–3 | null`) carried through shared schema → contract → mock → API, with one pure `companySlot` rule replacing the screens' own lookups. The guides are a new `guide` overlay in the existing onboarding layer: the same spotlight, but touches pass through the hole, the form scrolls the target into view, the card avoids the keyboard, and the last card calls the form's own submit. Guide content is data (`guides.ts`), pointing at `TourTarget`s around existing fields.

**Tech Stack:** TypeScript, zod, Expo Router, React Native, zustand, TanStack Query, Fastify + Drizzle (Postgres), vitest, jest + RNTL.

**Spec:** `docs/superpowers/specs/2026-12-08-setup-guides-design.md` (with 3a's `2026-12-07-setup-guide-design.md` for the setup status it builds on).

## Global Constraints

- Branch `feat/setup-guides` (from `feat/setup-guide`, PR #22). Conventional Commits with scope; end each commit with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Tests first: a failing test before each change (CLAUDE.md).
- Expo Go only; no new native module. No colour literals outside `apps/mobile/src/theme/tokens.ts` (lint).
- Copy lives in `apps/mobile/src/onboarding/guides.ts` (guides) or `src/copy/` (other screens); exact strings below are binding.
- Colour is a slot, never a hex: `colorSlot: 0 | 1 | 2 | 3 | null`; `null` = automatic (index in the code-sorted list, mod 4).
- The guide starts only for a role with `settings.manage` (owner), only on a **new**-record form opened with `?guide=<step>` matching that form's step.
- "Next" never validates; only the last card (the form's own submit) does.
- `apiVersion` 0.8.0 (`apps/api/package.json`).
- Accessibility: every new touch target ≥ 44 dp (`MIN_TOUCH`); the form under the guide stays reachable by TalkBack; reduce motion respected (no animated card moves when `useReduceMotion()`).
- Scripts work in Git Bash and PowerShell.

## Review Focus

1. **Leaving the form by navigation mid-guide** (hardware back on the form's header, a notification link): the guide must end, never float over Home. → Task 8 test `ends the guide when the guided form unmounts`.
2. **Save succeeds but the setup refetch fails (offline / 5xx)**: the record is saved, so behave like the plain form (toast, go back), never hang on the last card. → Task 9 test `falls back to the plain form exit when setup cannot be read`.
3. **`?guide=` on an edit route or for a non-owner** (shared deep link, city staff): no guide, normal form. → Task 9 tests `ignores guide on an edit route` and `ignores guide for city staff`.
4. **App locked or a sheet opened while guided**: the layer hides and resumes on the same card. → Task 8 test `hides while locked or a sheet is open and resumes on the same card`.
5. **A company code not in the list** (company just created, list not refetched; deleted company on an old order): `companySlot` falls back to slot 0, never throws or returns NaN. → Task 1 test `unknown code falls back to slot 0`.

---

## File Structure

Shared / backends (colour)
- `packages/shared/src/schemas/org.ts` — `colorSlot` on company, create, update.
- `packages/shared/src/rules/companyColor.ts` (+ `.test.ts`) — `companySlot`, `companySlots`; exported from the rules index.
- `packages/contract-tests/src/suites/org.contract.ts` — colour cases.
- `packages/mock-api/src/store.ts`, `handlers/companies.ts`, `views.ts` — field, snapshot fill.
- `apps/api/src/db/schema/org.ts`, `apps/api/drizzle/0012_company_color.sql` (generated), `src/views/org.ts`, `src/routes/companies.ts`, `apps/api/package.json`.

Mobile (colour and company form)
- `apps/mobile/src/api/hooks/companySlots.ts` — `useCompanySlots()`.
- Call sites: `screens/home/HomeScreen.tsx`, `screens/orders/OrdersScreen.tsx`, `screens/dispatch/DispatchScreen.tsx`, `screens/create/LoadingPickerScreen.tsx`, `screens/reports/ReportsScreen.tsx`, `screens/admin/CompaniesScreen.tsx`.
- `apps/mobile/src/screens/admin/CompanyFormScreen.tsx` — Colour row, GSTIN Check, prefix preview.
- `apps/mobile/src/screens/admin/ColourPicker.tsx` — the radio group.

Mobile (guide engine)
- `apps/mobile/src/onboarding/geometry.ts` — `blockersAround`, `placeGuideCard`, `scrollDelta`.
- `apps/mobile/src/onboarding/tourStore.ts` — `guide` state and actions; `overlayOf` gains `'guide'`.
- `apps/mobile/src/onboarding/guideScroll.ts` — `GuideScrollContext`, `useGuideScroll`.
- `apps/mobile/src/ui/layout.tsx` — `Screen` provides `GuideScrollContext`.
- `apps/mobile/src/onboarding/GuideLayer.tsx` — bar, spotlight, blockers, coach card, keyboard, back.
- `apps/mobile/src/onboarding/CoachCard.tsx` — `modal`, `compact`, `firstHint`, `secondary`, `hideNext` props.
- `apps/mobile/src/onboarding/TourProvider.tsx` — mounts `GuideLayer`.
- `apps/mobile/src/onboarding/guides.ts` — the seven guides (data); `TargetId` union in `tours.ts` gains the guide targets.
- `apps/mobile/src/onboarding/useGuidedForm.ts` — start/end, submit registration, `saved()`.
- `apps/mobile/src/screens/setup/stepRoutes.ts` — `guide` option.
- Forms: `CompanyFormScreen`, `PlantFormScreen`, `ProductFormScreen`, `PartyFormScreen`, `InviteScreen`, `new-order/WizardScreen.tsx`, and their route files under `apps/mobile/app/(app)/`.

Tests (mobile, jest): `test/company-colour.test.tsx`, `test/company-form-check.test.tsx`, `test/guide-geometry.test.ts`, `test/guide-layer.test.tsx`, `test/guide-company.test.tsx`, `test/guide-forms.test.tsx`, `test/guide-first-order.test.tsx`, plus the existing a11y audit and dark theme tests.

---

### Task 1: Shared colour slot schema and `companySlot` rule

**Files:**
- Modify: `packages/shared/src/schemas/org.ts`
- Create: `packages/shared/src/rules/companyColor.ts`, `packages/shared/src/rules/companyColor.test.ts`
- Modify: the rules barrel that exports `setup.ts` (same file), and any schema test asserting `companySchema` keys
- Modify: `packages/shared/src/fixtures/sample-world.ts` (companies get `colorSlot: null` if the fixture type is `Company`)

**Interfaces:**
- Produces: `colorSlotSchema = z.number().int().min(0).max(3).nullable()`; `Company.colorSlot: number | null`; `CreateCompanyBody.colorSlot?: number | null` (`.optional()` on create; absent → stored `null`); `UpdateCompanyBody.colorSlot?: number | null`.
- Produces: `companySlot(code: string, companies: ReadonlyArray<Pick<Company, 'code' | 'colorSlot'>>): number` and `companySlots(companies): (code: string) => number` (memo-friendly factory). Rule: if the company with `code` has a non-null `colorSlot`, return it; else its index in the list sorted by `code` (`localeCompare`), mod 4; unknown code → 0.

- [ ] **Step 1: Write the failing tests** in `companyColor.test.ts`:

```ts
const cs = [{ code: 'GSL', colorSlot: null }, { code: 'ALP', colorSlot: null }, { code: 'BSP', colorSlot: 3 }, { code: 'CMP', colorSlot: null }, { code: 'DXP', colorSlot: null }];
it('automatic = index in code-sorted list', () => { expect(companySlot('ALP', cs)).toBe(0); expect(companySlot('CMP', cs)).toBe(2); });
it('wraps after four', () => expect(companySlot('GSL', cs)).toBe(0)); // index 4
it('a stored slot wins', () => expect(companySlot('BSP', cs)).toBe(3));
it('unknown code falls back to slot 0', () => expect(companySlot('ZZZ', cs)).toBe(0));
it('companySlots gives the same answers', () => expect(['ALP','BSP','CMP','ZZZ'].map(companySlots(cs))).toEqual([0, 3, 2, 0]));
```
Plus schema tests: `createCompanyBodySchema` accepts no `colorSlot`, `null`, `0`, `3`; rejects `4`, `-1`, `1.5`, `'2'`; `companySchema` requires the key (nullable).

- [ ] **Step 2: Run** `pnpm --filter @tonnage/shared exec vitest run src/rules/companyColor.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the schema fields and `companyColor.ts`; export from the shared index.
- [ ] **Step 4: Run** `pnpm --filter @tonnage/shared exec vitest run` and `pnpm typecheck` — shared green; typecheck errors elsewhere are expected (mock, API, mobile) and fixed in Tasks 3–5. Note them, do not fix here.
- [ ] **Step 5: Commit** `feat(shared): optional company colour slot and companySlot rule`.

### Task 2: Contract cases for the colour

**Files:**
- Modify: `packages/contract-tests/src/suites/org.contract.ts` (inside `describe('companies')`)

**Interfaces:**
- Consumes: Task 1 schema.

- [ ] **Step 1: Add the failing tests**:
  - `create without colorSlot → 201 colorSlot null; list shows null`.
  - `create with colorSlot 2 → 201 colorSlot 2`.
  - `PATCH colorSlot 1 then null → version + 1 each, value follows`.
  - `colorSlot 4 → 422 VALIDATION details[0].path = ["colorSlot"]` (create and PATCH).
  - `plant head sees colorSlot on their company` (not a money field; same shape as owner's).
- [ ] **Step 2: Run** `pnpm --filter @tonnage/contract-tests exec vitest run -t "colorSlot"` — Expected: FAIL against the mock (field missing).
- [ ] **Step 3: Commit** `test(contract): company colour slot`.

### Task 3: Mock API stores the colour

**Files:**
- Modify: `packages/mock-api/src/store.ts` (`CompanyRec.colorSlot: number | null`; `parseSnapshot`: `for (const c of v.companies) c.colorSlot ??= null;`), `handlers/companies.ts` (create: `body.colorSlot ?? null`; patch: `if (body.colorSlot !== undefined) c.colorSlot = body.colorSlot`), `views.ts`, `fixtures.ts`, and `store.test.ts` (snapshot without the key loads as `null`).

- [ ] **Step 1: Add the failing store test** `older snapshot companies get colorSlot null`.
- [ ] **Step 2: Run** `pnpm --filter @tonnage/mock-api exec vitest run src/store.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter @tonnage/mock-api exec vitest run` and `pnpm --filter @tonnage/contract-tests exec vitest run` — all green, including Task 2.
- [ ] **Step 5: Commit** `feat(mock-api): company colour slot`.

### Task 4: API column, migration, routes (0.8.0)

**Files:**
- Modify: `apps/api/src/db/schema/org.ts` — `colorSlot: smallint('color_slot')` nullable, with a check constraint `color_slot between 0 and 3` (Drizzle `check()` on the table).
- Create (generated): `apps/api/drizzle/0012_company_color.sql` + meta via `pnpm --filter @tonnage/api db:generate --name company_color`; confirm the SQL is `ADD COLUMN "color_slot" smallint` + the check.
- Modify: `src/views/org.ts`, `src/routes/companies.ts` (create inserts `body.colorSlot ?? null`; patch sets it when present), `src/db/seed.ts` (no value = null), `apps/api/package.json` version `0.8.0`, `test/migrate.test.ts`, and any test pinning `apiVersion`.
- Check: `rls.sql` grants on `companies` cover the new column (column-level grants would need it added).

- [ ] **Step 1: Add the failing migrate test**: `companies.color_slot exists, nullable, rejects 4` (an insert with 4 as the owner role errors with a check violation).
- [ ] **Step 2: Run** `pnpm --filter @tonnage/api exec vitest run test/migrate.test.ts` — FAIL.
- [ ] **Step 3: Implement** schema, generate the migration, views, routes, version.
- [ ] **Step 4: Run** `pnpm --filter @tonnage/api exec vitest run test/migrate.test.ts test/contract.test.ts test/org.test.ts` — green, including the Task 2 cases against the API. Then `pnpm --filter @tonnage/api exec vitest run` (full) — green.
- [ ] **Step 5: Commit** `feat(api): company colour slot (0.8.0)`.

### Task 5: Mobile uses the slot everywhere; colour picker on the company form

**Files:**
- Create: `apps/mobile/src/api/hooks/companySlots.ts`, `apps/mobile/src/screens/admin/ColourPicker.tsx`, `apps/mobile/test/company-colour.test.tsx`
- Modify: the six call sites listed in File Structure (delete their local `slotOf` / `findIndex` lookups; `HomeScreen` looks up by code via the company list, not by id index), `CompanyFormScreen.tsx` (form value `colorSlot`, defaults from the company or `null`; included in `toCompanyBody` and `companyPatch`).

**Interfaces:**
- Consumes: `companySlots` (Task 1), `useCompanies()` (existing).
- Produces: `useCompanySlots(): (code: string) => number`; `ColourPicker({ value, onChange }: { value: number | null; onChange(v: number | null): void })` — five options: "Automatic" then four swatches (`unitBarColor(slot, scheme)`), `accessibilityRole="radio"`, labels `Automatic colour`, `Colour 1 (blue)`, `Colour 2 (violet)`, `Colour 3 (teal)`, `Colour 4 (amber)`, selected state ringed. Wrapped in `TourTarget id="company.colour"` (target id added in Task 7; until then no id).

- [ ] **Step 1: Write the failing tests** in `company-colour.test.tsx`:
  - `a company with colorSlot 3 shows its tag in slot 3 on Orders and Dispatch` (render with a mock where ALP has `colorSlot: 3`; assert the `UnitTag` for ALP uses `unitTagColors(3, 'light')`).
  - `automatic companies keep today's colours` (no slots stored → same as index rule).
  - `choosing a colour on a new company sends colorSlot` (Add company → pick Colour 3 → save → mock company has `colorSlot: 2`).
  - `editing back to Automatic sends null`.
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/company-colour.test.tsx` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter mobile exec jest` (full; dark-theme and contrast tests must stay green) and `pnpm typecheck` — green everywhere.
- [ ] **Step 5: Commit** `feat(mobile): company colour on the form and on every unit tag`.

### Task 6: Company form — GSTIN Check and order number preview

**Files:**
- Modify: `apps/mobile/src/screens/admin/CompanyFormScreen.tsx`; copy in `src/copy/` (the file the company form already uses, or `src/copy/companies.ts` if none).
- Create: `apps/mobile/test/company-form-check.test.tsx`

**Interfaces:**
- Consumes: `checkGstin(input): GstinCheck` and `GSTIN_STATES` from shared; the shared order-number rule used by the mock to build order numbers (find it under `packages/shared/src/rules/` — numbering by IST financial year) to render the preview.

- [ ] **Step 1: Write the failing tests**:
  - `Check on a valid GSTIN shows "✓ Valid GSTIN · Chhattisgarh"` (use a GSTIN with state code 22 and a correct check digit; build it in the test with `gstinCheckChar`).
  - `Check on a wrong check digit shows the check's message as the field error`.
  - `Check with an empty field is disabled`.
  - `the preview reads "Orders will read SO-AIP-<yymm>-0001"` for prefix `SO-AIP`, with `Date.now` pinned (`jest.spyOn(Date, 'now')`), using the shared rule's format (if the rule's format differs from the canvas's `SO-AIP-2611-0001`, the rule wins).
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/company-form-check.test.tsx` — FAIL.
- [ ] **Step 3: Implement**: a "Check" button inside the GSTIN field's right side (44 dp, `brs`/`brt` like the canvas), result line under the field in `okt` on success; the preview caption under the prefix field.
- [ ] **Step 4: Run** the test file, then `pnpm --filter mobile exec jest test/a11y` — green.
- [ ] **Step 5: Commit** `feat(mobile): GSTIN check and order number preview on the company form`.

### Task 7: Guide geometry and store (pure)

**Files:**
- Modify: `apps/mobile/src/onboarding/geometry.ts`, `apps/mobile/src/onboarding/tourStore.ts`, `apps/mobile/src/onboarding/tours.ts` (`TargetId` union)
- Create: `apps/mobile/test/guide-geometry.test.ts`

**Interfaces:**
- Produces (geometry):
  - `blockersAround(size: Size, hole: Rect | null, pad = 6): Rect[]` — `hole` null → `[{x:0,y:0,w,h}]`; else four rects (top, bottom, left, right) that together cover everything outside the padded hole, clamped to the screen, zero-size ones dropped.
  - `placeGuideCard(screen: Size, hole: Rect | null, cardH: number, keyboardH: number, topReserve: number): { top: number; compact: boolean }` — available area is `[topReserve, screen.h - keyboardH]`; try below then above the hole inside it (like `placeCard`); if neither fits, `{ top: topReserve, compact: true }`.
  - `scrollDelta(target: Rect, view: { top: number; bottom: number }, margin = 24): number` — 0 when `target` lies within `[view.top + margin, view.bottom - margin]`; else the signed distance that brings it there (positive scrolls content up); a target taller than the view aligns its top.
- Produces (store), in `tourStore`:
  - `guide: ActiveGuide | null` where `ActiveGuide = { step: SetupStepKey; index: number; userId: string }`.
  - `beginGuide(step, userId)`, `guideGo(index)` (clamped to the guide's card count, passed in: `guideGo(index: number, count: number)`), `endGuide(): ActiveGuide | null`.
  - `overlayOf` precedence: `welcome > intro > guide > tour > tip`; `Overlay` gains `'guide'`. `beginGuide` clears `tip`.
- Produces (targets): `TargetId` adds `'guide.save'`, `'company.code' | 'company.name' | 'company.gstin' | 'company.colour' | 'company.prefix'`, `'plant.name' | 'plant.city'`, `'product.category' | 'product.size' | 'product.lengths' | 'product.conversion' | 'product.companies'`, `'party.name' | 'party.gstin' | 'party.city' | 'party.commission' | 'party.contact' | 'party.billTo' | 'party.shipTo'`, `'invite.name' | 'invite.mobile' | 'invite.role' | 'invite.plants'`, `'wizard.customer' | 'wizard.broker' | 'wizard.continue' | 'wizard.addLine' | 'wizard.line' | 'wizard.review'`.

- [ ] **Step 1: Write the failing tests** (`guide-geometry.test.ts`):
  - `blockersAround` with screen 400×800 and hole {x:20,y:100,w:360,h:50}, pad 6: four rects whose union with the padded hole is the screen and none overlaps the padded hole; `null` hole → one full rect; a hole touching the left edge → three rects.
  - `placeGuideCard`: no keyboard, room below → below; keyboard 300 and hole at y 600 → above; nothing fits → `compact: true, top: topReserve`.
  - `scrollDelta`: visible → 0; below view → positive by the overflow + margin; above → negative; taller than view → aligns top.
  - store: `beginGuide` sets overlay `'guide'` and clears a tip; welcome outranks guide; `guideGo(9, 4)` clamps to 3; `endGuide` returns the guide and clears it.
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/guide-geometry.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and `pnpm --filter mobile exec jest test/onboarding` (existing tour tests stay green).
- [ ] **Step 5: Commit** `feat(mobile): guide geometry and guide state`.

### Task 8: The guide layer

**Files:**
- Create: `apps/mobile/src/onboarding/GuideLayer.tsx`, `apps/mobile/src/onboarding/guideScroll.ts`, `apps/mobile/src/onboarding/guides.ts` (types, and the **company** guide's data from Task 9's table so the layer has real content), `apps/mobile/src/onboarding/guideHandlers.ts`, `apps/mobile/test/guide-layer.test.tsx`
- Modify: `apps/mobile/src/ui/layout.tsx` (scroll screens provide `GuideScrollContext` with `{ scrollBy(dy: number): void; viewport(): { top: number; bottom: number } | null }` from a `ScrollView` ref, tracking `contentOffset` via `onScroll` with `scrollEventThrottle={16}`), `CoachCard.tsx`, `TourProvider.tsx`

**Interfaces:**
- Consumes: Task 7 geometry and store; `targetsStore`, `useOverlayFrame`, `toOverlay`, `SpotlightOverlay`, `useReduceMotion`, `onboardingStore.openSheets`, session status.
- Produces (data, `guides.ts`):
  ```ts
  export interface GuideCard { id: string; target?: TargetId; tag: string; title: string; body: string; advanceWhen?: TargetId }
  export interface Guide { step: SetupStepKey; barTitle: string; cards: GuideCard[]; saveLabel: string }
  export const GUIDES: Record<SetupStepKey, Guide>;  // company filled here; others in Tasks 10–13 (until then: company only, typed as Partial during this task, made total in Task 13)
  ```
  The last card of every guide has `target: 'guide.save'` and its button label is `saveLabel`.
- Produces: `GuideLayer()` takes no props. It reads the active guide from `tourStore` and calls the form's handlers from `apps/mobile/src/onboarding/guideHandlers.ts`: `setGuideHandlers(h: GuideHandlers | null): void`, `getGuideHandlers(): GuideHandlers | null`, with `GuideHandlers = { save(): void | Promise<void>; skip?(): void | Promise<void> }`. Forms never call these directly; Task 9's `useGuidedForm` does.
- `CoachCard` new optional props: `modal?: boolean` (default true; guide passes false), `compact?: boolean`, `firstHint?: string` (replaces "Step 1 of N" on the first card), `secondary?: { label: string; onPress(): void }` (Skip this step), `hideNext?: boolean` (cards with `advanceWhen`), `nextLabel?: string`.

Layer behaviour (binding):
- Rendered by `TourProvider` when `overlay === 'guide'` and not paused (paused = not signed in, or `openSheets > 0` — already computed there). The guided screen stays `pointerEvents="auto"` and accessible (do not add `'guide'` to `blocking`).
- Top: the bar — layers icon, `Setup guide · {n} of 7 · {barTitle}` (n = `SETUP_STEPS.indexOf(step) + 1`), background `brs`, text `brt`, height 56 under the safe-area inset; and the **Exit guide** pill (accessibilityRole button, label "Exit guide") → `endGuide()`.
- Spotlight hole from the card's target rect (as the tour does); blockers from `blockersAround` as transparent `Pressable`s that swallow touches; the hole passes touches to the form.
- On each card: `targetsStore.bump()`, then if the target rect is known, `scrollBy(scrollDelta(rect, viewport-with-bar-and-card-reserve))` and bump again after the scroll settles (100 ms).
- Keyboard: `Keyboard.addListener('keyboardDidShow'|'keyboardDidHide')` → `keyboardH`; card placed by `placeGuideCard(size, hole, cardH, keyboardH, barBottom)`.
- `advanceWhen`: when `rects[advanceWhen]` becomes defined, `guideGo(index + 1)`.
- Hardware back: index > 0 → previous card; index 0 → `endGuide()`; returns true while guided.
- First card: `firstHint="Fill it in, then Next"`; if the guide's step is in `SKIPPABLE_STEPS` and a skip handler is registered: `secondary={{ label: 'Skip this step', onPress: skip }}`.
- Last card: next label = `saveLabel`; pressing calls the registered `save()`.

- [ ] **Step 1: Write the failing tests** (`guide-layer.test.tsx`, rendering a small test screen inside `TourProvider` with `TourTarget`s `company.code` (a `TextInput`) and `guide.save`, and a plain `Button` outside):
  - `typing into the highlighted field works while the guide is up` (`changeText` reaches the input's state).
  - `a press outside the hole does not reach the screen` (outside button's handler not called; fire on the blocker).
  - `the bar reads "Setup guide · 1 of 7 · Add company" and Exit guide ends it`.
  - `Next moves to the next card; Back returns; hardware back on the first card ends the guide`.
  - `the last card's button reads "Save & continue" and calls the registered save`.
  - `Skip this step shows only for partners and team, on the first card`.
  - `advanceWhen moves on when that target appears` (mount a `TourTarget id="wizard.addLine"` after start).
  - `hides while locked or a sheet is open and resumes on the same card` (Review Focus 4).
  - `ends the guide when the guided form unmounts` (Review Focus 1: covered by `useGuidedForm` in Task 9 — here assert the layer renders nothing once `endGuide` is called).
  - `scrolls the target into view` (mock `GuideScrollContext` value; assert `scrollBy` called with `scrollDelta`'s result).
  - `the screen under the guide stays accessible; the coach card is not modal`.
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/guide-layer.test.tsx` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter mobile exec jest test/guide-layer.test.tsx test/onboarding test/dark-theme.test.tsx` — green.
- [ ] **Step 5: Commit** `feat(mobile): guide layer with a touchable spotlight`.

### Task 9: `useGuidedForm`, guide routes, and the company guide end to end

**Files:**
- Create: `apps/mobile/src/onboarding/useGuidedForm.ts`, `apps/mobile/test/guide-company.test.tsx`
- Modify: `apps/mobile/src/screens/setup/stepRoutes.ts`, `apps/mobile/app/(app)/companies/[id].tsx` (pass `guide` param), `CompanyFormScreen.tsx` (targets around Code, Company name, GSTIN, Colour, Order number prefix, and the footer button as `guide.save`; success path calls `guided.saved()` when active), `guides.ts` (company copy below)

**Interfaces:**
- Produces: `stepHref(key, s, firstCompanyId, opts?: { guide?: boolean }): Href | null` — with `guide`, adds `params.guide = key` (string routes become `{ pathname, params }`).
- Produces:
  ```ts
  export function useGuidedForm(step: SetupStepKey, o: { requested: boolean; isNew: boolean }): {
    active: boolean;
    register(h: { save(): void | Promise<void> }): void;  // call each render with the form's submit
    saved(fallback: () => void): Promise<void>;
  }
  ```
  Starts the guide on mount when `requested && isNew && can(me.role, 'settings.manage')` and no guide is active; ends it on unmount (only if it is still this step's guide). `register` stores the handlers for the layer (`setGuideHandlers`, Task 8), adding `skip` for skippable steps: `useSkipStep().mutateAsync(step)`, then the same continue logic as `saved` (no fallback needed: on failure, toast the error and stay on the card).
  `saved(fallback)`: if not active → `fallback()`. Else end the guide, `await queryClient.fetchQuery` setup (fresh) and companies; then:
  - `status.next` → `router.replace(stepHref(next, status, firstCompanyId, { guide: true }))`, toast `{Done step label} done. Next: {next step label}.`
  - `status.complete` or `next` null → `router.navigate('/')`, toast `Setup done. You're ready to book orders.`
  - fetch throws → `fallback()` (Review Focus 2).
  Step labels: company "Company", plant "Plant", products "Products", customers "Customers", partners "Brokers", team "Team", firstOrder "First order".
- Field errors: forms already map 422 details to fields; `useGuidedForm` exposes `jumpToError(field: string)` mapping a field name to the card whose `target` is that field's id (`companyFieldTargets: Record<string, TargetId>` lives beside each guide in `guides.ts` as `Guide.fieldTargets`). The form calls it in its error path when active.

Company guide copy (binding):

| id | target | tag | title | body |
|---|---|---|---|---|
| code | company.code | Short code | A short code | Shown on every order, truck and report, like AIP. 2 to 5 capital letters, unique in your business. |
| name | company.name | Name | Company name | The legal name, as on the GST certificate. |
| gstin | company.gstin | GSTIN | GSTIN | Type the 15-character GSTIN and tap Check. We check the format and the check digit. Leave it empty if the company has none. |
| colour | company.colour | Colour | Pick a colour (optional) | Each company can have its own colour, so you can tell units apart on Home and Dispatch. Automatic is fine too. |
| prefix | company.prefix | Prefix | Order number prefix | Every order from this company starts with it. The line below shows how numbers will look. |
| save | guide.save | Save | Save, then add a plant | Your first company is ready. Next the guide helps you add its plant, where trucks are weighed. |

`barTitle` "Add company", `saveLabel` "Save & continue".

- [ ] **Step 1: Write the failing tests** (`guide-company.test.tsx`, full app router with the mock API, signed in as a fresh sign-up owner with an empty business — reuse 3a's setup test helpers):
  - `Start on the setup card opens Add company with the guide on card 1`.
  - `typing through the cards and Save & continue creates the company and opens the plant form guided ("2 of 7 · Add plant")`.
  - `a duplicate code jumps back to the code card with the field error shown`.
  - `Exit guide keeps what was typed`.
  - `ignores guide on an edit route` (`/companies/<id>?guide=company` → no bar) and `ignores guide for city staff` (Review Focus 3).
  - `falls back to the plain form exit when setup cannot be read` (arm a network failure for the next request after the create; expect `router.back` behaviour and the normal toast) (Review Focus 2).
  - `ends the guide when the guided form unmounts` (navigate back from the form; overlay is `'none'`) (Review Focus 1).
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/guide-company.test.tsx` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file, then `pnpm --filter mobile exec jest test/setup` (3a tests) — green.
- [ ] **Step 5: Commit** `feat(mobile): company setup guide with Save & continue`.

### Task 10: Plant and product guides

**Files:**
- Modify: `app/(app)/companies/plant.tsx`, `PlantFormScreen.tsx`, `app/(app)/products/form.tsx` (whatever route file renders `ProductFormScreen`), `ProductFormScreen.tsx`, `guides.ts`
- Create: `apps/mobile/test/guide-forms.test.tsx` (this task adds plant and products cases; Tasks 11–12 add theirs)

Copy (binding):

Plant (`barTitle` "Add plant"):
| target | tag | title | body |
|---|---|---|---|
| plant.name | Plant | Plant name | The plant where trucks are loaded and weighed, like Siltara. |
| plant.city | City | Town or city | Shown beside the plant name on trucks and tasks. |
| guide.save | Save | Save, then add products | Next: the products you sell. |

Products (`barTitle` "Add a product"):
| target | tag | title | body |
|---|---|---|---|
| product.category | Category | Pick a category | Like TMT or Ingot. Tap + New to add your own. |
| product.size | Grade and size | Grade and size | Together they name the product on orders, like Fe 500D 12 mm. |
| product.lengths | Lengths | Standard lengths | The lengths you sell it in. Add one with New length. |
| product.conversion | Conversion | Conversion per MT | Added to the basic rate on orders for this product. |
| product.companies | Companies | Which companies sell it | Tick the companies that sell this product. |
| guide.save | Save | Save, then add a customer | Next: your first customer. |

If `ProductFormScreen` has no "which companies" field, drop that card (the field list in the form wins; note it in the commit).

- [ ] **Step 1: Write the failing tests**: `plant guide: cards follow the fields and Save & continue opens Add a product guided (3 of 7)`; `product guide: + New category opens a sheet, the guide hides and comes back on the same card`; `product guide: Save & continue opens the customer form guided (4 of 7)`.
- [ ] **Step 2: Run** `pnpm --filter mobile exec jest test/guide-forms.test.tsx` — FAIL.
- [ ] **Step 3: Implement** (targets around the fields, `useGuidedForm`, success paths call `saved`).
- [ ] **Step 4: Run** the file — green.
- [ ] **Step 5: Commit** `feat(mobile): plant and product setup guides`.

### Task 11: Customer and broker guides

**Files:** `app/(app)/parties/form.tsx` (passes `guide`), `PartyFormScreen.tsx`, `guides.ts`, `test/guide-forms.test.tsx`

`PartyFormScreen` serves both: `step = type === 'customer' ? 'customers' : 'partners'`; the guide is requested only when `guide` equals that step (a `?type=transporter` form is never guided).

Customer (`barTitle` "Add a customer"):
| target | tag | title | body |
|---|---|---|---|
| party.name | Customer | Business name | The name you bill, as on their GST certificate. |
| party.gstin | GSTIN | GSTIN | Optional. We check the format and the check digit. |
| party.city | City | City | Helps you tell parties with similar names apart. |
| party.contact | Contacts | Who to call | Add a contact and their number. Tick WhatsApp to send vehicle requests there. |
| party.billTo | Bill to | Bill-to address | Printed on loading slips. |
| party.shipTo | Ship to | Ship-to sites | Add each delivery site. Orders pick one of these. |
| guide.save | Save | Save, then add a broker | Next: a broker or transporter. |

Broker (`barTitle` "Add a broker"):
| target | tag | title | body |
|---|---|---|---|
| party.name | Broker | Business name | The broker's firm or their own name. |
| party.commission | Commission | Default commission per MT | Earned on every dispatch through them, fixed at dispatch in their ledger. |
| party.contact | Contacts | Who to call | Their number, with WhatsApp ticked if they use it. |
| guide.save | Save | Save, then invite your team | Next: invite the people who work with you. |

- [ ] **Step 1: Write the failing tests**: `customer guide covers its cards and continues to the broker guide (5 of 7)`; `broker guide: Skip this step skips partners and opens the team guide (6 of 7)`; `a transporter form opened with guide=partners is not guided`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — green.
- [ ] **Step 5: Commit** `feat(mobile): customer and broker setup guides`.

### Task 12: Team guide

**Files:** `app/(app)/users/invite.tsx`, `InviteScreen.tsx`, `guides.ts`, `test/guide-forms.test.tsx`

Team (`barTitle` "Invite your team", `saveLabel` "Send invite & continue"):
| target | tag | title | body |
|---|---|---|---|
| invite.name | Name | Their name | As they will see it in Tonnage. |
| invite.mobile | Mobile | Mobile number | They sign in with this number. Nothing is sent: tell them to open Tonnage. |
| invite.role | Role | What they do | Each role sees only what it needs. The preview shows what they can do. |
| invite.plants | Plants | Which plants | Supervisors have one plant; plant heads one or more. |
| guide.save | Invite | Send the invite | Next: book your first order. |

- [ ] **Step 1: Write the failing tests**: `team guide sends the invite and continues to the first order guide (7 of 7)`; `Skip this step on the team guide continues to the first order`.
- [ ] **Step 2–4:** run (FAIL), implement, run (green).
- [ ] **Step 5: Commit** `feat(mobile): team setup guide`.

### Task 13: First order guide (the wizard)

**Files:** `app/(app)/order-form.tsx` (guided only with no `orderId`, `draftId` or `partyId`), `new-order/WizardScreen.tsx`, `guides.ts` (make `GUIDES` total), `apps/mobile/test/guide-first-order.test.tsx`

Targets: `wizard.customer` and `wizard.broker` (the pickers on page 1), `wizard.continue` (the footer Continue on pages 1–2), `wizard.addLine` (page 2's Add line), `wizard.line` (the first added line row), `wizard.review` (page 3's summary), and the footer's Create order as `guide.save` on page 3 only.

First order (`barTitle` "Book your first order", `saveLabel` "Create order"):
| id | target | advanceWhen | tag | title | body |
|---|---|---|---|---|---|
| customer | wizard.customer | | Customer | Who is buying | Pick the customer you added. |
| broker | wizard.broker | | Broker | Through a broker? | Optional. Pick the broker if the deal came through one. |
| next1 | wizard.continue | wizard.addLine | Continue | Then tap Continue | Next you add what they are buying. |
| addLine | wizard.addLine | wizard.line | Items | Add a line | Pick the product, size and quantity, and the rate. |
| line | wizard.line | | Line | Check the line | Tap a line to change it. Add more lines the same way. |
| next2 | wizard.continue | wizard.review | Continue | Then tap Continue | Last, check the order. |
| review | wizard.review | | Review | Check everything | Quantities, rates and the total, before you create it. |
| save | guide.save | | Create | Create the order | Your first order. Trucks can be assigned from it. |

The wizard's own submit is registered as `save`. On success `saved` sees `complete` → Home with "Setup done. You're ready to book orders." (the wizard's normal path goes to order detail; guided, Home wins because setup finishing is the point; the order is one tap away on Home).

- [ ] **Step 1: Write the failing tests**: `the guide walks page 1, advances to page 2 when Continue is tapped, then page 3`; `adding a line through the sheet advances to the line card`; `Create order on the last card creates the order and lands on Home with the dashboard and "Setup done"`; `a resumed draft (draftId) is not guided`.
- [ ] **Step 2–4:** run (FAIL), implement, run (green).
- [ ] **Step 5: Commit** `feat(mobile): first order setup guide`.

### Task 14: Entry points, copy, accessibility sweep

**Files:** `apps/mobile/src/screens/setup/SetupHome.tsx` (Start → `stepHref(…, { guide: true })`; card line `Each step opens with a guide beside you.`), `apps/mobile/src/screens/orders/FirstRun.tsx` and the other `FirstRunEmpty` callers that open a step (`Guide me` / `Continue setup` → guided), Help & tour's Set up Tonnage (unchanged: it shows the card; the card's Start is guided), `test/a11y/audit.ts` screen list (a guided company form), `test/dark-theme.test.tsx` (guided company form in Graphite).

- [ ] **Step 1: Write the failing tests**: `setup card Start opens the step guided`; `empty Orders "Guide me" opens the missing step guided`; the a11y audit over the guided company form (bar, Exit guide, coach card buttons ≥ 44 dp, header present); dark theme: no colour outside the palette on the guided form; update 3a's snapshot of the card line.
- [ ] **Step 2–4:** run (FAIL), implement, run (green).
- [ ] **Step 5: Full verification**: `pnpm lint`, `pnpm typecheck`, `pnpm test` — all green; record the test counts per package.
- [ ] **Step 6: Commit** `feat(mobile): setup guides from the card and empty states`.

### Task 15: Docs, PR, Notion

**Files:** `CHANGELOG.md` (0.8.0: company colour; setup guides), `CLAUDE.md` (status line adds TON-62 PR 3b and `apiVersion` 0.8.0; the Setup guide bullet gains the guide layer, `useGuidedForm`, `guides.ts`, `?guide=` rules, Save & continue chaining, colour slot + `companySlot`), the 3b spec status line.

- [ ] **Step 1:** Update the docs; run `pnpm lint` (markdown untouched by lint, but run the full gate once more: `pnpm test`).
- [ ] **Step 2: Commit** `docs: TON-62 PR 3b changelog and CLAUDE.md (0.8.0)`.
- [ ] **Step 3:** Push `feat/setup-guides`, open the PR against `feat/setup-guide` (stacked on #22) with a summary, test counts and the review focus list; end the body with the Claude Code attribution line.
- [ ] **Step 4:** Add a dated Progress note on the TON-62 Notion card (PR number, what shipped, test counts, next: PR 4 demo removal + docs).
