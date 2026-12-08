# Sign-up page — design

Status: built (2026-12-08, branch `feat/sign-up-page`). Mockups: `.superpowers/brainstorm/10826-1796724613/content/signup-a-v2.html` (direction A, refined). Changes canvas board 47's "one screen for sign in and sign up".

## 1. Intent

New owners find the first screen confusing. Today one Sign in screen serves everyone, and only after the code does the app work out that a number is new (then New here → I run a steel business → Create your business). A new owner's first impression should be a calm, clear sign-up that says what they are creating and how many steps it takes, in an enterprise-grade, minimal style.

## 2. Goals, non-goals, anti-goals

Goals
1. A separate sign-up flow for owners, reached from Sign in ("New to Tonnage? Create a business account").
2. Welcome → 1 Business details → 2 Mobile → 3 Verify → Created → Home (with the setup card).
3. Minimal, enterprise-grade look: one accent, generous space, labelled progress, quiet trust lines, smooth transitions.

Non-goals
- No API or contract change: the flow uses `POST /v1/auth/request-code`, `/v1/auth/verify` and `POST /v1/tenants` as they are.
- Invited staff keep signing in (their owner adds their number); no staff sign-up.
- Sign in, New here, Invitations and Choose business keep working as today (New here still catches a new number that signs in instead of signing up).

Anti-goals
- A number that already has a business must never get a second one silently.
- Losing what was typed when going back a step or when the network drops.
- Motion that ignores the phone's Remove animations.

## 3. Approaches (chosen with the owner)

- **A. Welcome, then three labelled steps (chosen)**, refined to minimal and enterprise-grade. Explains the most, which is the point.
- B. One form with a code sheet: fastest, explains least.
- C. A two-choice front door: fixes "where do I start", but adds a screen for everyone, including daily sign-ins.

## 4. Design

### 4.1 Screens (copy binding; layout per the mockup)

1. **Welcome** — mark; "Create your business account"; "Run orders, trucks and broker dues for all your companies in one place."; a numbered list: Business details (Your name and your group's name) · Mobile number (You'll sign in with it) · Verify (A 6-digit code, then a guided setup); lock line "No password to remember. Your data stays inside your business, visible only to the people you add."; [Get started]; "Already use Tonnage? Sign in"; "By continuing you agree to the Terms and Privacy Policy." (plain text until those pages exist).
2. **Business details · Step 1 of 3** — back, "Step 1 of 3", a three-part progress bar labelled Business · Mobile · Verify; "Business details" / "This is how your team will see your business."; Your full name; Business group name (helper "Add each company with its own GSTIN after this step."); a live card: initials, business name, "Owner · {name}"; [Continue]. Rules: the existing `createTenantBodySchema` (names 2–60).
3. **Mobile · Step 2** — "Your mobile number" / "You'll use it to sign in to {business}. We'll text a 6-digit code."; +91 field, "✓ Valid Indian mobile" when `normalizeIndianMobile` accepts it; lock line "Used only for sign-in and for your team to reach you. Never shared."; [Send code] → `request-code` (its rate-limit errors shown as today).
4. **Verify · Step 3** — "Enter the code" / "Sent to +91 99000 •••77. Change" (Change = back to step 2); six boxes (paste fills all; `autoComplete="sms-otp"` / `textContentType="oneTimeCode"`: best effort in Expo Go); "Resend code in 0:30" (same timer as today); the sixth digit submits by itself; [Create business account] for retries. Wrong code: one shake, cleared, the server's message (tries left).
5. **Created** — tick, "{business} is ready", "You're the owner. Next, a short guided setup: your companies, plants and products."; [Start setup] → enters the business and lands on Home (its setup card); "You can finish it later from Home."
6. **Already have an account** (after verify, when the number already has a business or an invitation) — "You already have an account" / "+91 … is already part of Tonnage." [Continue to sign in] → signs the person in and routes with `nextAccountRoute` (their business, invitations or Choose business). No business is created.

### 4.2 Behaviour

- One route, `app/(auth)/sign-up.tsx`, rendering `SignUpScreen` with a pure step machine (`src/screens/account/signUpFlow.ts`: steps, transitions, what Back does). Back (‹ and hardware back) goes one step back and keeps every value; Back on Welcome returns to Sign in.
- Transitions: the incoming step slides 24 px and fades in over 220 ms, the progress bar animates; `useReduceMotion()` → instant swap.
- Keyboard: the step's first field is focused on arrival; return moves to the next field, then submits; the footer button rides above the keyboard (`Screen keyboard`).
- Validation: quiet until a field is left or Continue is pressed; the button stays enabled and a press shows the reason under the field.
- Session ordering (the auth layout redirects a `person` or `signedIn` session away from `(auth)`): verify's result is held by the screen, not put in the session, until the flow decides. New person (no tenants, no invitations): create the business with the person's access token, show Created, and only on Start setup enter the business (`enterTenant`) and land on Home. Existing person: Already have an account; Continue signs in as Verify does today.
- Offline or 5xx at any step: the step's message, the values kept, the button retries. Create is a person route (no Idempotency-Key): a retry with the same names within 10 minutes returns the business already made (server dedupe); Back from Verify after the code was accepted starts the verification over, so changed names or a changed number need a new code, and a number that meanwhile has a business ends on Already have an account. A 401 after the code (the 15-minute person token ran out) sends the person back for a new code.
- Sign in: the three "owners create a business…" notes go; one line "New to Tonnage? Create a business account" links to sign-up. New here keeps its "I run a steel business" path.

### 4.3 Look

App tokens only (light and Graphite dark), Inter; one accent (`inv`); inputs with a focus ring (`inv` + `brs`); fine print in `tx3`; 44 dp targets; TalkBack reads "Step 1 of 3, Business details" as the header and the progress as text.

## 5. Testing

jest + RNTL: the step machine (pure); the full flow on the mock (new number → Home with setup card, the business exists, name and owner right); Back keeps values; wrong code; resend timer; an existing number ends on Already have an account and signs in to its business; a number with an invitation goes to Invitations; offline on create keeps the values and retries once; Sign in shows the link and no notes; a11y audit and dark theme over each step; reduce motion = no animation.

## 6. Delivery

Branch `feat/sign-up-page` from `main`. Mobile only. CHANGELOG, CLAUDE.md (auth layout section), Notion TON-62 note.

## 7. Calls made by the designer (check these)

- The business is created when the sixth digit lands; the button is for retries.
- An existing number never gets a second business here; it signs in instead.
- Terms and Privacy are plain text until real pages exist.
- SMS autofill is best effort (Expo Go has no SMS Retriever).
- Created holds the new business until Start setup, so the screen is not skipped by the auth redirect.
