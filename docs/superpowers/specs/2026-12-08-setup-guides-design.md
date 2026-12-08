# Setup guides (TON-62 PR 3b) — design

Status: built (2026-12-08, branch `feat/setup-guides`), with the owner's change: an optional company colour (5.8). As built: the GSTIN check is live under the field (no Check button) and there is no order-number preview (company prefixes are not used in order numbers, F2 ruling). Builds on PR 3a (`2026-12-07-setup-guide-design.md`, PR #22). Sources: the TON-62 Notion card (screen 53), the design canvas board `GuidedCompany` (53), the existing tour engine in `apps/mobile/src/onboarding/`.

## 1. Intent

A new owner who taps Start on the Home setup card should not land on a bare form and guess. The real form opens with a guide beside it: a spotlight moves field by field, a coach card says what the field is for, and the owner types into the real field. The last card saves and goes straight into the next step's guide, so the owner can go from an empty business to a first order in one sitting.

## 2. Goals, non-goals, anti-goals

Goals
1. Seven guides, one per setup step: company, plant, products, customers, partners (broker), team (invite), first order (the order wizard).
2. Each guide wraps the **real** form: what the owner types is saved by the form's normal save, with its normal validation and errors.
3. "Save & continue" saves, the step ticks (3a's server status), and the next not-done step's guide opens.
4. The owner can leave the guide at any time without losing what they typed.

Non-goals
- No live GSTIN lookup. The canvas's Fetch becomes **Check**: format, state code and check digit (`checkGstin`, already in shared), with the state shown on success.
- No server change beyond the company colour (5.8).

Anti-goals (failure even if it works)
- The guide blocks typing, or the keyboard hides the field being explained.
- Exiting or a failed save loses typed values.
- Guides appear for anyone not in setup (staff, established businesses) or outside the `?guide=` entry points.

## 3. Constraints

- Expo Go only; the existing spotlight (`SpotlightOverlay`, `TourTarget`, `targetsStore`, `geometry.ts`) is reused.
- Tokens only for colour; copy in `src/onboarding/guides.ts` (data, like `tours.ts`).
- Accessibility: the form stays usable with TalkBack while the guide is up; coach card 44 dp targets; reduce-motion respected.
- Tests first (jest + RNTL), as in CLAUDE.md.

## 4. Approaches

- **A. Guides over the existing fields (chosen), plus an optional company colour (owner's change).** Steps are data `{ target, tag, title, body }` pointing at `TourTarget`s added around the forms' existing fields. Small, no server work, and guides stay in step with the forms.
- **B. Guides only, no colour.** Smaller, but the owner asked for the canvas's colour (optional).
- **C. Separate "wizard" screens for setup instead of guiding the real forms.** Duplicates every form and its validation; drifts from the forms. Rejected.

## 5. Design

### 5.1 Entry and the guide bar

- 3a's `stepHref(key, …)` gains a `guide` flag; the setup card's Start, empty states' "Guide me" / "Continue setup" and Help & tour → Set up Tonnage open the same routes with `?guide=<step>`.
- A form opened with `guide` shows, above its content, the bar from the canvas: layers icon, "Setup guide · n of 7 · {Step}" (n = the step's position in the 7), and an **Exit guide** pill. The guide only starts for the owner (`settings.manage`); for anyone else the param is ignored.
- Bar copy per step: Add company, Add plant, Add a product, Add a customer, Add a broker, Invite your team, Book your first order.

### 5.2 The guide layer (engine change)

A new overlay kind `guide` in `tourStore` beside `tour`, with `{ step: SetupStepKey, cards: GuideCard[], index }`. Differences from the tour layer:

1. **Touches pass through the hole.** Instead of one full-screen blocker, four blockers are laid out around the hole (top, bottom, left, right), so the highlighted field takes taps and typing. A step with no target blocks everything but the card.
2. **The app underneath stays accessible**; the coach card is not `accessibilityViewIsModal`. TalkBack still moves focus to the card's title on each new card.
3. **Scroll into view.** `Screen` publishes its `ScrollView` through a small context (`GuideScrollContext`). On each card the layer asks the target's rect; if it is outside the visible area, or would sit under the card, it scrolls by the difference and re-measures (`targetsStore.bump`).
4. **Keyboard.** While the keyboard is up the available height is the frame minus the keyboard; `placeCard` places the card above or below the hole within that height. If neither fits, the card collapses to a compact one-line form (tag, title, Next) at the top.
5. **Sheets.** While a sheet is open (`openSheets > 0`, e.g. the product form's "New category") the layer hides and resumes on close, as the tour does.
6. **Hardware back**: previous card; on the first card it exits the guide (the form stays).
7. **Next never validates.** The first card reads "Fill it in, then Next" where Back would be (canvas).

### 5.3 Save & continue

- The last card of each guide is **Save & continue**. Forms register their submit with `useGuide({ submit })`; the button calls it.
- Each form's success path calls `guide.saved()` instead of `router.back()` when guided. `saved()` waits for the setup status refetch (3a already refetches after every mutation), then:
  - next step = the status's `next` → `router.replace(stepHref(next, { guide: true }))`, toast "{Step} done. Next: {next step}".
  - no next (complete) → Home, toast "Setup done. You're ready to book orders." (Home then shows the dashboard).
- **Save fails with field errors** (422): the guide jumps to the first card whose target has an error and the form shows its normal message. Other failures: the form's normal message; the guide stays on the last card.
- **The plant step needs a company id**: `stepHref` already passes the first company; after the company guide it is the one just saved.

### 5.4 Exit and skip

- **Exit guide** ends the guide; the form stays open with everything typed and works as a normal form. (Canvas sends it to Home; keeping the form avoids losing input. Designer's call.)
- Partners and team (the skippable steps): the first card has a secondary **Skip this step**, which calls 3a's `POST /v1/setup/skip` and moves to the next step's guide.

### 5.5 Form additions (for everyone, not only the guide)

- **Company GSTIN: Check** button in the field (canvas Fetch). Runs `checkGstin`: success line "✓ Valid GSTIN · {state}" in `okt`; failure shows the check's reason as the field error. Offline-safe.
- **Company order prefix preview**, if the form lacks it: "Orders will read {prefix}-{yymm}-0001" from the shared numbering rule.
- `TourTarget`s around the fields listed in 5.6 (no layout change).

### 5.6 The guides (cards; copy refined in the plan)

| Guide | Cards (target → message) |
|---|---|
| Company | Code → 3-letter short code shown on every order, truck and report · Company name → the legal name as on GST · GSTIN → type it and tap Check · Colour (optional) → tell units apart on Home and Dispatch · Order number prefix → every order starts with it, preview below · Save & continue → "Next the guide helps you add its plant." |
| Plant | Plant name → where trucks are weighed · Town or city · Save & continue → "Next: your products." |
| Products | Category (chips, + New) · Grade and size · Standard lengths · Conversion → added to the basic rate on orders · Save & continue |
| Customers | Business name · GSTIN (optional) · City · Contact person and number, WhatsApp tick → used for Request vehicle · Bill-to address · Ship-to sites · Save & continue |
| Partners (broker) | Business name · Default commission per MT → fixed at dispatch in the ledger · Contact and number · Save & continue; first card offers Skip this step |
| Team | Full name · Mobile number → they sign in with it · Role → what each role sees (the live preview) · Plant access · Save & continue ("Send invite"); first card offers Skip this step |
| First order | Wizard page 1: Customer, Broker → Continue · page 2: Add line, rate → Continue · page 3: Review → Create order. Cards on a page that ends in Continue have **no Next**: the guide advances when the next page's first target appears (`advanceOn: 'target'`). The last card is the wizard's own Create order; on success → Home, "Setup done". |

### 5.8 Company colour (optional)

- Stored as a **colour slot** `colorSlot: 0 | 1 | 2 | 3 | null` on the company, not a hex value, so every colour stays a theme token (light and dark, contrast tests unchanged). `null` = automatic: today's rule, the company's index in the code-sorted list mod 4.
- One pure rule `companySlot(company, companies)` in shared replaces the six screens' own `slotOf` lookups (Home, Orders, Dispatch, Loading picker, Reports, Companies).
- Company form: a "Colour" row with **Automatic** plus the four swatches (a radio group). Create and edit accept it; omitted on create = `null`.
- API: column `companies.color_slot smallint null`, check 0–3 (migration 0012). Mock: the same field, older snapshots filled with `null`. Contract (org suite): default `null`, set, clear, out of range 422 on `colorSlot`. `apiVersion` 0.8.0.
- Two companies may pick the same colour; that is the owner's choice.

### 5.7 Copy changes from 3a

- Setup card line: "Each step opens the right screen." → "Each step opens with a guide beside you." (canvas).

## 6. Testing

jest (RNTL), test-first:
- guide store: start, next/back bounds, advanceOn target, end.
- layer: a `TextInput` under the hole takes text while the guide is up; a button outside the hole does not take a press; no target → everything blocked but the card.
- scroll-into-view calls the registered scroll with the right offset (pure function `scrollDelta`).
- keyboard placement (pure `placeCard` with keyboard height).
- company guide end to end on the mock: Start on Home → guided form → type → Save & continue → plant guide opens with the bar "2 of 7".
- 422 jumps to the field's card; Exit keeps typed values; Skip on partners calls skip and opens the team guide.
- Check button: valid, wrong check digit, bad state code.
- the a11y audit over a guided form; dark theme test.
- the param is ignored for a non-owner.

## 7. Delivery

Branch `feat/setup-guides` from `feat/setup-guide` (PR #22) until that merges. One PR, a commit per task: engine (store, layer, scroll, keyboard) → `useGuide` + bar → company (with Check, preview) → plant → products → customers → partners → team → first order → entry points and copy → CHANGELOG, CLAUDE.md. Notion TON-62 updated at each PR milestone.

## 8. Calls made by the designer (check these)

- **Colour is a slot (4 choices or Automatic), not a free colour; Fetch is Check** (no live lookup).
- **Exit guide keeps the form open** with what was typed (canvas goes to Home).
- **Save & continue goes straight into the next step's guide**, not back to Home.
- **The partners guide uses the broker form**; a transporter added any other way still ticks the step.
- **Next never validates**; only Save checks the form.
- **The guide starts only for the owner** and only from `?guide=`.
