# TON-62 PR 3a: Setup status, the Home setup card, empty states, "You're in" — design

Status: draft for approval (2026-12-07). PR 3 is split (owner's decision): **3a** (this document) ships setup status and every first-run surface, with each step opening its normal form; **3b** adds the seven spotlight guides (screen 53) on top. Sources: the TON-62 Notion card (screens 52, 54, 55), `docs/superpowers/plans/signup-fresh-start.md` §6 and decisions D4, the design canvas boards `SetupHome`, `EmptyOrders`, `WaitingRole`.

## 1. Intent

A business created by sign-up starts completely empty. Today its owner lands on a Home of zeros, and every list shows a generic "nothing here". The owner has to guess the order in which things must exist: a company before a plant, a product and a customer before an order. Invited staff with nothing assigned see the same blank screens and can't tell whether something is wrong.

PR 3a turns that first hour into a short, visible path:

- The owner sees **"Let's set up {business}"** with a 7-step checklist that ticks itself from real data.
- Every empty list says **why** it's empty and what to do next.
- Invited staff see **"You're in"** with what will appear and when.

### Goals

1. `GET /v1/setup` tells the owner which of the 7 steps are done, skipped or to do, with a one-line summary of what was added. It's identical on the mock and the API (contract tests first).
2. The owner can skip steps 5 (brokers or transporters) and 6 (team), and can hide the guide, from any phone.
3. Home (owner, new business) shows the setup card (canvas `SetupHome`) until all steps are done or skipped, or the guide is hidden. After that it shows the normal dashboard.
4. Empty states on Orders, Dispatch, Parties, Products, Reports, Broker ledger and Notifications: the reason, the next step, and for the owner of a business still in setup, a way back to the checklist.
5. A supervisor or plant head with nothing assigned sees "You're in, {first name}" and a link to their role's tour (canvas `WaitingRole`).
6. Help & tour gets "Set up Tonnage", which shows the checklist again even after it was hidden.

### Non-goals (3a)

- The spotlight guides inside the forms (screen 53): PR 3b. In 3a a step's Start opens the normal form.
- Excel import: dropped by the client. The canvas's "Import from Excel" button on empty Orders is not built, and the existing "arrives in a later update" line is removed.
- Live GSTIN lookup: later, behind its own route.
- The analytics funnel: no SDK. The milestones are recorded as activity rows (§3.4).

### Anti-goals

- Nagging an established business. Existing businesses, including the sample and Agrawal worlds, must not suddenly show a setup card on Home.
- A checklist that lies, such as a step ticked on one phone but not another, or ticked by a click rather than by data.
- An empty state that offers an action the person can't take (a city staff member offered "Invite your team").

## 2. Constraints

- Contract tests first; the mock and the API to the same contract; `packages/shared` free of React Native.
- RLS: the API reads counts inside the caller's tenant transaction (no security-definer functions needed).
- Copy in `src/copy/`, colours from tokens, 44 dp targets, the a11y audit and dark theme over every new surface.
- Expo Go only (nothing native is new here).

## 3. Server: setup status (approach 1, chosen)

### 3.1 Which businesses are offered the guide

A new column `tenants.setup_guide boolean not null default false`. `POST /v1/tenants` (create business) sets it to `true`. Existing tenants, and every seeded world, stay `false`.

`GET /v1/setup` works for any business (Help & tour can always show the checklist). **Home shows the card only when `offered` is true**, so an established business is never nagged (anti-goal 1). This is the designer's call; see §9.

### 3.2 The seven steps (pure rules, `packages/shared/src/rules/setup.ts`)

| # | `key` | Done when (active records only) | `summary` when done | Skippable |
|---|---|---|---|---|
| 1 | `company` | ≥ 1 company | "{short name} · {CODE}" of the first created ("Aarav Ispat · AIP") | no |
| 2 | `plant` | ≥ 1 plant | "{plant}, {location}" of the first | no (D4: dispatch needs one) |
| 3 | `products` | ≥ 1 product | "1 product" / "{n} products" | no |
| 4 | `customers` | ≥ 1 party of type customer | "{n} customer(s)" | no |
| 5 | `partners` | ≥ 1 broker or transporter | "{b} broker(s), {t} transporter(s)" (zero parts left out) | **yes** |
| 6 | `team` | ≥ 1 membership other than the caller's, joined or invited (not declined) | "{n} people" | **yes** |
| 7 | `firstOrder` | ≥ 1 order, any status | the first order's number | no |

- **State:** `done` if the rule holds (done always wins), else `skipped` if the key is in `tenants.setup_skipped`, else `todo`.
- **`waitingFor`** (step 7 only): `['products','customers']` minus those done. The card shows "After a product and a customer" while that list isn't empty.
- **`next`:** the first step whose state is `todo` and whose `waitingFor` is empty (the highlighted row with Start), else null.
- **`complete`:** every step `done` or `skipped`.
- **`doneCount`:** steps `done` or `skipped` (D4: skipped counts as done for "x of 7").

The rules take plain counts (a `SetupFacts` object) and return the `SetupStatus`. Both backends gather the facts and call the same function, the way reports already work.

### 3.3 Routes (owner: action `settings.manage`)

- `GET /v1/setup` → `200 SetupStatus`:
  ```
  { offered: boolean, dismissed: boolean, complete: boolean, doneCount: number, total: 7,
    next: StepKey | null,
    steps: [{ key, state: 'done'|'skipped'|'todo', summary: string|null, skippable: boolean, waitingFor: StepKey[] }] }
  ```
- `POST /v1/setup/skip` `{ step: 'partners'|'team' }` → `200 SetupStatus`. Any other step is 422 `VALIDATION` (`step`). Idempotent with `Idempotency-Key`.
- `POST /v1/setup/unskip` `{ step }` → `200 SetupStatus` (a skipped row shows "Add later", which un-skips and opens the form).
- `POST /v1/setup/dismiss` → `200 SetupStatus` (sets `setup_dismissed_at`).
- `POST /v1/setup/show` → `200 SetupStatus` (clears it; Help & tour).
- City staff, plant head, supervisor → 403 (the policy matrix covers it). There's no money anywhere in it.

### 3.4 Activity

`setup.step_skipped`, `setup.step_unskipped`, `setup.dismissed` and `setup.shown` are written in the same transaction. A step becoming done is derived from data and needs no event: the funnel is answered by the master records' `created_at` against `tenants.created_at`.

### 3.5 Storage

- **API:** migration `0011_setup_guide.sql` adds `tenants.setup_guide`, `setup_dismissed_at timestamptz` and `setup_skipped text[] not null default '{}'`. `createTenant` sets `setup_guide = true`.
- **Mock:** the same three fields on `TenantRec`; `parseSnapshot` fills them for older snapshots (`??=`, the established pattern); `POST /v1/tenants` sets `setupGuide: true`.

### 3.6 Contract suite M7 "setup" (both backends)

1. A business created by sign-up: `offered` true, every step `todo`, `next = company`, `doneCount` 0.
2. Adding a company, then a plant, then a product and a customer ticks 1–4 with the summaries above. Step 7's `waitingFor` empties only after both 3 and 4.
3. Skip `partners` → `skipped`, `doneCount` +1. Adding a broker afterwards → `done` (done wins). Unskip → `todo`.
4. Skipping `company` → 422 `VALIDATION`.
5. An invitation to someone else ticks `team`; a declined invitation alone does not.
6. Dismiss, then show → `dismissed` false.
7. The sample world: `offered` false.
8. City staff, plant head and supervisor → 403.
9. `complete` once all are done or skipped.

## 4. App

### 4.1 Data

`src/api/hooks/setup.ts`:
- `useSetup()`: owner only, enabled while signed in and `can(role, 'settings.manage')`, key `['setup', identity]`.
- `useSkipStep()`, `useUnskipStep()`, `useDismissSetup()`, `useShowSetup()`: each sets the query data from the response.
- Every mutation that adds a company, plant, product, party, invitation or order invalidates `['setup']`, so the card is fresh when the owner comes back.

### 4.2 Home (screen 52, canvas `SetupHome`)

When `useSetup().data` is `offered && !dismissed && !complete`, Home renders `SetupHome` instead of the dashboard:

- The business pill (opens Choose business, as today), Help and the profile avatar.
- The date, then the title "Let's set up {business}".
- The card: "Set up Tonnage", "**x** of 7 done", a progress bar, and "Each step opens the right screen." (3a's wording; 3b changes it to the canvas's "with a guide beside you").
- Seven rows:
  - Done rows: tick, struck-through label, summary.
  - The `next` row is highlighted, with [Start].
  - Other todo rows open their form on tap.
  - Skipped rows show "Skipped · Add later".
  - Steps 5 and 6 also offer "Skip for now" (a small text button) while todo.
  - Step 7 shows "After a product and a customer" while waiting.
- Under the card: "Hide guide — find it later in Help & tour". It hides immediately (optimistic) and shows "Guide hidden. Find it in Help & tour." with Undo for 5 s.

Where each step goes (3a; 3b adds the guide around the same screens):

| Step | Opens |
|---|---|
| company | `/companies/new` |
| plant | `/companies/{first}/plants/new` (no company: Start is not offered; step 1 comes first) |
| products | `/products/new` |
| customers | `/parties/new?type=customer` |
| partners | `/parties/new?type=broker` |
| team | `/users/invite` |
| firstOrder | `/order-form` |

(Exact route names: the plan checks them against `app/`.)

Offline or loading: the card shows a skeleton from the last cached status. If none is cached, the dashboard shows as today. A failed request never blocks Home.

### 4.3 Empty states (screen 54)

One shared component, `FirstRunEmpty`: icon, title, a reason line, a primary action the role can take, and, for the owner while `offered && !complete`, a "Continue setup · x of 7" row back to Home's card. Per screen:

| Screen | Title | Reason / body | Primary action (role must be allowed) |
|---|---|---|---|
| Orders | No orders yet | Needs a product and a customer first. (when either is missing) / Book your first order. | Create first order (`order.create`), else the missing step's form |
| Dispatch | No trucks yet | Trucks appear here once an order has a vehicle assigned. | Assign vehicle (`truck.assign`, when an order with pending quantity exists) |
| Parties | No customers or brokers yet | Customers and brokers you add are used on every order. | Add customer (`masters.manage`) |
| Products | Add your products | Each product's conversion is added to the basic rate on orders. (kept) | Add product (`masters.manage`) |
| Reports | Nothing to report yet | Reports fill in after your first dispatch. | none |
| Broker ledger | No brokers yet | (kept) | Add broker (`masters.manage`) |
| Notifications | No notifications yet | (kept, plus) Alerts about trucks and payments show here. | none |

The Orders `FirstRun` checklist (4 steps, 1 of 4) is replaced by the same 7 steps (one source of truth), shown compactly for the owner. Its "Import from Excel" line is removed. Plant roles keep their plain "No orders yet" text.

### 4.4 "You're in" (screen 55, canvas `WaitingRole`)

- **Supervisor**, on Tasks, when there are no tasks and nothing done today: the counts stay (0 / 0 / 0), and the empty area shows:
  - "You're in, {first}"
  - "No trucks for {plant} yet. When your owner assigns one, it appears here and your phone buzzes."
  - a row "Joined {business} as Supervisor" (tick)
  - a row "Learn how weighing works · 1 min" that starts the supervisor tour (the existing `stepsFor(role)` engine)
- **Plant head**, on Home with no orders for their plants: the same card with "No orders for {plant} yet. They appear here when the office books one." and "See how Tonnage works · 1 min".
- **Shown while** the person hasn't finished their role tour (`tourDone` on this phone). After the tour, the plain empty state shows (designer's call, §9).

### 4.5 Help & tour

A "Set up Tonnage" row for the owner: it calls `POST /v1/setup/show` and goes to Home, so the card reappears until complete. A business that was never offered the guide (`offered` false) shows the checklist there as a read-only list with links.

## 5. Approaches considered

| | Approach | Verdict |
|---|---|---|
| 1 | **Server works out setup status** (`GET /v1/setup`, skip/dismiss stored on the business) | **Chosen** (owner, 2026-12-07): the same on every phone, one request, contract-tested, events where they happen |
| 2 | The app works it out from the lists it already loads; skip/hide per phone | Rejected: about seven requests per card, hidden on one phone but shown on another, untested by the contract |

Also rejected: putting `setup` inside `/v1/me` (the earlier plan's sketch). Every role fetches and caches `/v1/me` offline; setup is owner-only and changes often.

## 6. Testing

- **shared:** the setup rules: every step's done rule, done-wins-over-skipped, `waitingFor`, `next`, `doneCount`, `complete`, the summaries' singular and plural forms.
- **contract M7** (§3.6) on both backends; the policy matrix and route parity gain the five routes; the money-leak check runs over `GET /v1/setup`.
- **API:** migration test (columns, defaults, existing tenants `false`); `createTenant` sets `setup_guide`.
- **mobile (jest):**
  - Home renders the card for an offered business and the dashboard otherwise
  - rows tick as data is added (mutations invalidate)
  - Start goes to the right form
  - Skip and Add later
  - Hide with Undo
  - offline with a cached status
  - each empty state per role (the action shown only when allowed; Continue setup only for the owner in setup)
  - "You're in" for a supervisor and a plant head, and hidden after the tour
  - Help & tour → show
  - the a11y audit and dark theme over the new surfaces

## 7. Delivery

Branch `feat/setup-guide`, from `feat/quick-unlock` (PR #21) until that merges. One PR, test-first, a commit per task:

1. shared rules and schemas
2. contract M7
3. mock
4. API with the migration
5. app hooks and invalidation
6. Home card
7. empty states
8. "You're in"
9. Help & tour
10. docs (CHANGELOG, CLAUDE.md, `apiVersion` 0.7.0, the Notion card)

## 8. For PR 3b (recorded so 3a leaves room)

The setup card's Start opens the same routes, with `?guide=<step>`. 3b's guide mode reads that parameter and wraps the form in the coach card and spotlight.

## 9. Calls made by the designer (check these)

- **Only businesses created by sign-up are offered the guide** (`setup_guide`). Existing ones, including the sample and Agrawal worlds, never see the Home card, but can open the checklist from Help & tour.
- **Step 6 "team" counts invitations**, not only people who joined: the owner did their part by inviting.
- **"x of 7"** counts skipped steps as done (D4).
- **Steps open the normal forms** in 3a; the spotlight guides come in 3b.
- **"You're in" shows until the person finishes their role tour**, then the plain empty state.
- **Excel import is left out** of the empty Orders screen, and the "arrives in a later update" line is removed.
- **`apiVersion` 0.7.0.**
