# Sign-up Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A separate owner sign-up flow (Welcome → Business details → Mobile → Verify → Created, or Already have an account), linked from Sign in.

**Architecture:** One route `app/(auth)/sign-up.tsx` renders `SignUpScreen`, driven by a pure step machine (`signUpFlow.ts`). The verify result is held by the screen; for a new person the business is created with the person's access token (`api(..., { token })`) and the session is entered once, on Start setup, from the create response, so the auth layout's redirect never cuts the flow short. An existing person goes through the same after-verify routing as Verify (`completeVerify`).

**Tech Stack:** Expo Router, React Native (Animated), zustand session, TanStack Query, jest + RNTL, the mock API.

**Spec:** `docs/superpowers/specs/2026-12-08-sign-up-page-design.md`

## Global Constraints

- Mobile only; no API, schema or contract change.
- Copy in `apps/mobile/src/copy/account.ts` (`signUp` section); the spec's §4.1 strings are binding.
- Tokens only (lint); 44 dp targets; TalkBack header per step reads "Step n of 3, {title}".
- Motion: incoming step translateY 24 → 0 and opacity 0 → 1 over 220 ms; progress segments fill; `useReduceMotion()` → no animation.
- Names: `createTenantBodySchema` rules (2–60); mobile: `normalizeIndianMobile`.
- Tests first; Conventional Commits; branch `feat/sign-up-page`.

## Review Focus

1. **Back from Verify after a code was sent, then forward again**: no second business, no stale code; resend timer keeps running. → Task 3 test `back from verify keeps the number and does not resend on return`.
2. **Create fails after a good code (offline)**: the code is spent; retry must create, not ask for a new code. → Task 3 test `create offline keeps the verified result and Retry creates the business`.
3. **Double tap on Start setup / auto-submit racing the button**: one business, one sign-in. → Task 3 test `the sixth digit and a tap on the button create one business`.
4. **A number with an invitation (staff) signing up**: no business; it lands on Invitations. → Task 3 test `an invited number lands on Invitations, no business created`.
5. **Hardware back on Created**: must not return to Verify with a spent code; it does nothing (Created has no back). → Task 3 test `hardware back on Created stays on Created`.

---

### Task 1: The step machine

**Files:** Create `apps/mobile/src/screens/account/signUpFlow.ts`, `apps/mobile/test/sign-up-flow.test.ts`

**Interfaces — Produces:**
```ts
export type SignUpStep = 'welcome' | 'details' | 'mobile' | 'verify' | 'created' | 'existing';
export interface SignUpState { step: SignUpStep; personName: string; tenantName: string; mobile: string }
export const SIGN_UP_START: SignUpState;              // step 'welcome', empty fields
export function signUpBack(s: SignUpState): SignUpState | 'leave'; // welcome → 'leave'; details → welcome; mobile → details; verify → mobile; created/existing → s (no back)
export function signUpStepNumber(step: SignUpStep): 1 | 2 | 3 | null; // details 1, mobile 2, verify 3, else null
export function detailsProblem(s: SignUpState): { field: 'personName' | 'tenantName'; message: string } | null; // via createTenantBodySchema
```

- [ ] Step 1: tests — `back walks the steps and keeps values`; `welcome back leaves`; `created and existing have no back`; `step numbers`; `details problems: empty name → personName "Enter your name"; 1-letter business → tenantName message from the schema`.
- [ ] Step 2: run `pnpm --filter mobile exec jest test/sign-up-flow.test.ts` → FAIL (module missing).
- [ ] Step 3: implement.
- [ ] Step 4: run → PASS. Step 5: commit `feat(mobile): sign-up step machine`.

### Task 2: `api` token option and shared after-verify routing

**Files:** Modify `apps/mobile/src/api/client.ts` (`ApiInit.token?: string`: sent as the bearer instead of the session's; no refresh retry on 401), `apps/mobile/src/screens/account/enter.ts` (add `completeVerify`), `apps/mobile/src/screens/VerifyScreen.tsx` (use it). Test: `apps/mobile/test/sign-up-enter.test.tsx`.

**Interfaces — Produces:**
```ts
// enter.ts
export async function completeVerify(router: Router, verified: VerifyResponse): Promise<void>; // today's VerifyScreen branch, moved
export function isNewPerson(verified: VerifyResponse): boolean; // no tenants and no invitations
```
- [ ] Step 1: tests — `api with token sends that bearer and does not refresh on 401`; `isNewPerson`; `completeVerify: one business → signed in to it; invitations → /invitations` (mock).
- [ ] Step 2: FAIL. Step 3: implement; VerifyScreen calls `completeVerify`. Step 4: run the new test + `test/verify*.test.tsx test/account*.test.tsx` → PASS. Step 5: commit `refactor(mobile): completeVerify; api token option`.

### Task 3: SignUpScreen and route

**Files:** Create `apps/mobile/src/screens/account/SignUpScreen.tsx` (screen + step views; split `SignUpSteps.tsx` if over ~350 lines), `apps/mobile/app/(auth)/sign-up.tsx`; modify `apps/mobile/src/copy/account.ts` (`signUp`), `apps/mobile/src/ui/Icon.tsx` (a `lock` icon if missing). Test: `apps/mobile/test/sign-up.test.tsx`.

**Behaviour (binding):**
- Welcome / details / mobile / verify / created / existing as spec §4.1; the progress bar (3 labelled segments) only on details, mobile, verify.
- Mobile → `POST /v1/auth/request-code` (`auth: false`); verify → `/v1/auth/verify` (`auth: false`, `deviceId`, `deviceName`), result held in state (`verified`).
- New person: `POST /v1/tenants` with `{ token: verified.accessToken, idempotencyKey }` (one key per verified result, kept across retries) → `made` held → step `created`. Start setup: `useSession.signIn({ ...verified, accessToken: made.accessToken, accessExpiresAt: made.accessExpiresAt, tenantId: made.tenantId })` then `landIn(router, 'owner')`, single-flight.
- Existing person (`!isNewPerson`) → step `existing`; Continue → `completeVerify(router, verified)`.
- Sixth digit submits; `useSingleFlight` guards submit and Start setup.
- Hardware back: `signUpBack`; `'leave'` → `router.back()` (or `/sign-in` if it cannot go back).
- Motion per Global Constraints; each step's first field `autoFocus`.

- [ ] Step 1: tests (mock, wrapped like `test/setup-home.test.tsx`):
  - `a new number signs up: welcome → details → mobile → code → created → Start setup lands on Home as owner of Kumar Steels` (assert `GET /v1/me` role owner, tenant name, `router.replace('/home')` via `landIn`).
  - `details: Continue with an empty name shows "Enter your name" and stays`.
  - `back keeps values through every step`.
  - `back from verify keeps the number and does not resend on return` (RF1).
  - `a wrong code shakes clear and shows the server message; the business is not created`.
  - `create offline keeps the verified result and Retry creates the business` (RF2; transport fails `POST /v1/tenants` once).
  - `the sixth digit and a tap on the button create one business` (RF3).
  - `an existing owner's number ends on Already have an account; Continue signs in to their business` (sample owner 9100000012).
  - `an invited number lands on Invitations, no business created` (RF4; 9100000017).
  - `hardware back on Created stays on Created` (RF5).
  - `progress reads "Step 2 of 3" and the header reads the step title`.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: PASS + `pnpm --filter mobile exec jest test/sign-up` . Step 5: commit `feat(mobile): sign-up flow for new owners`.

### Task 4: Sign in links to sign-up

**Files:** Modify `apps/mobile/src/screens/SignInScreen.tsx`, `apps/mobile/src/copy/account.ts` (drop `signInNotes`, add `signIn.newHere`), tests that read the notes.

- [ ] Step 1: test `Sign in shows "New to Tonnage? Create a business account" and no owner notes; the link opens /sign-up`.
- [ ] Step 2: FAIL. Step 3: implement. Step 4: PASS + sign-in tests. Step 5: commit `feat(mobile): Sign in links to the new sign-up`.

### Task 5: Accessibility, theme, motion

**Files:** `apps/mobile/test/sign-up.test.tsx` (more cases), screen fixes as needed.

- [ ] Step 1: tests — a11y audit on each step; dark and light: only palette colours on each step; with reduce motion the step view has no transform/opacity animation (assert the Animated value is set to its end at once).
- [ ] Step 2–4: FAIL/fix/PASS. Step 5: commit `test(mobile): sign-up a11y, theme and motion`.

### Task 6: Docs, verification, PR

- [ ] CHANGELOG (Added: sign-up page), CLAUDE.md (auth routes: `(auth)/sign-up`; New here unchanged), canvas note in the spec status.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm --filter mobile test` green; emulator check of the full flow.
- [ ] Final whole-branch review (fresh reviewer), fixes test-first; push; PR; Notion note.
