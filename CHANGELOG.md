# Changelog

All notable changes to Tonnage are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Each milestone is tagged on its merge commit.

## [Unreleased]

### Added

- Email sign-in in the app (TON-65 PR 2, canvas 47 and E1–E5): Get started, Sign in with email and password (show/hide, tries left, locked for 15 minutes), Create account with the password rules as you type, Verify email with the 6-digit code (expiry and resend countdowns, Open email app), Forgot and Reset password (signs out your other phones). The account screens (New here, Create business, Invitations, Choose business) name the account by its email. Invite takes the person's email; the Users list shows it. Settings → Security and the supervisor's Profile show the email, the mobile with Change, and Change password (after Confirm it's you). Demo tools → Emailed codes shows the last code the mock sent.

- Email + password sign-in (TON-65 PR 1), on the mock and the API; the app still signs in by phone until PR 2. A person now signs in by email (`POST /v1/auth/register`, `/verify-email`, `/verify-email/resend`, `/login`, `/password/forgot`, `/password/reset`, and `/password/change` for a signed-in person); every sign-in answers the session as before. Passwords: 8–128 characters, not a common password, not the person's name or the email's name, Argon2id. Email codes: 6 digits, 10 minutes, 5 tries, a new one after 30 s; a verify code works only on the phone that asked for it. Register, resend, forgot and wrong codes answer the same for every email (decoy codes where nothing is mailed), and 10 wrong passwords lock an email for 15 minutes whether or not it has an account. Limits per email, phone and IP (`TRUST_PROXY`: off or a hop count). Reset and change password sign out every other phone. Invitations go to an email and are offered and accepted only by the person who verified it (`EMAIL_EXISTS`); joining takes the contact mobile from the person's profile, and `PATCH /v1/me/person` changes it on the person and every membership. Emails are sent by log, SMTP or Resend (`EMAIL_PROVIDER`). Migration 0013; contract suite M8 green on both backends; `apiVersion` 0.9.0.

- Sign-up page for new owners, separate from Sign in (design 2026-12-08; replaced by Create account in TON-65 PR 2): a welcome that says what Tonnage does and what the three steps are, then Business details, Mobile and Verify with a labelled progress bar, then "{business} is ready" and Start setup into Home's setup card. A number that already uses Tonnage ends on "You already have an account" and signs in instead of getting a second business. Minimal, enterprise-grade look in both themes; steps ease in (not with Remove animations); Back keeps what was typed. Sign in links to it ("New to Tonnage? Create a business account") and drops its owner notes.

- Setup guides (TON-62 PR 3b, screen 53): each setup step opens its real form with a guide over it: a bar "Setup guide · n of 7 · {step}" with Exit guide, a spotlight that moves field by field while the owner types into the real field (touches pass through the lit field only), a coach card that stays clear of the keyboard, and the form scrolled to each field. The last card, Save & continue, saves with the form's own checks and opens the next step's guide; after the first order the owner lands on Home ("Setup done"). A field the form or the server refuses reopens its card; Exit guide keeps what was typed; brokers and team have Skip this step. Seven guides: company, plant, product, customer, broker, team invite and the order wizard (it moves on by itself when Continue opens the next page). Guides start only for the owner, on a new record, from the setup card, the empty Orders screen or a `?guide=` link.
- Company colour (optional): a company can take one of the four unit colours, or stay Automatic (as before). It shows on every unit tag and on Home's pending bar; one shared rule (`companySlot`) replaces each screen's own lookup. `colorSlot` (0–3 or null) on companies in the shared schema, the mock and the API (migration 0012, check 0–3); org contract cases; `apiVersion` 0.8.0.
- The company form checks the GSTIN as it is typed (length, state, check digit), like the customer form; a wrong check digit warns but does not block.

- Setup guide (TON-62 PR 3a): the owner of a business created by sign-up sees "Let's set up {business}" on Home, a 7-step checklist (company, plant, products, customers, brokers or transporters, team, first order) that ticks itself from real data, with Start on the next step, Skip for steps 5 and 6, and Hide guide with Undo (back from Help & tour). Empty lists (Orders, Dispatch, Parties, Products, Broker ledger, Notifications) say why they are empty, offer only what the role can do, and lead the owner back to setup; the Orders checklist is the same 7 steps and no longer mentions Excel. An invited supervisor or plant head with nothing assigned sees "You're in" with a one-minute tour. New owner routes `GET /v1/setup`, `POST /v1/setup/skip|unskip|dismiss|show`; migration 0011; contract suite M7; `apiVersion` 0.7.0.
- Quick unlock (TON-62 PR 2): Tonnage unlocks with the phone's own lock (face, fingerprint, or the phone's PIN, pattern or password), on every cold start and after auto-lock (Immediately, 1, 5 or 15 minutes in the background; default 5). Nothing reaches the server, and the stored login is not read, until the unlock. On a phone without a screen lock, owner and city staff must set one; plant head and supervisor set a 4-digit Tonnage PIN (weak PINs refused, 5 wrong tries sign the phone out, Forgot PIN via OTP). Confirm it's you (owner, city staff) before deleting an order, reversing a payment, deactivating a user or signing out another phone. Settings → Security: how this phone unlocks, auto-lock, change Tonnage PIN, signed-in phones (`GET /v1/devices`, `DELETE /v1/devices/:id`; verify takes `deviceName`), sign out of this phone. The app is hidden in recent apps while locked. A supervisor's phone keeps syncing while locked with a sync-only token (`POST /v1/auth/refresh` with `scope: 'sync'`; accepted only on the sync routes, 401 `SCOPE` elsewhere). Contract suite M6; `apiVersion` 0.6.0.
- Sign-up and switching business (TON-62 PR 1), on the mock and the API: anyone can sign up with their phone. A **person** (one per mobile) sits above the per-business memberships (`users` rows); OTP verify gives a **person token** and the session (`GET /v1/session`: businesses by last use, pending invitations), and `POST /v1/session/tenant` gives a business token. New: create a business (`POST /v1/tenants`: default settings, you are owner, the same name within 10 minutes returns the first, at most 5 owned), accept or decline an invitation (expires after 7 days), leave a business (`POST /v1/me/leave`), refresh into a named business (`tenantId: null` when it is no longer yours). Refresh tokens belong to a person on one phone; reuse after the grace window signs out that phone only. Suspension is per business: the person's sessions end only when no active business is left. OTP sends are limited (5 an hour and 10 a day per number, 10 a day per phone; 429 `RATE_LIMITED` with `Retry-After`), and a code is now texted to any number. Migrations 0008–0010 (people, person devices, membership columns, person refresh tokens, OTP sends; everyone signs in once more). The app: screens 47–51 (Sign in notes, New here, Create business, Invitations, Choose business) and Switch business in More / Profile; a person without a business sees only these screens; switching clears cached data and moves push to the new business. Contract suite M5 (identity) is green on both backends; `apiVersion` 0.5.0.

### Changed

- **Breaking: email is the only sign-in** (TON-65 PR 2). Phone OTP is gone from the app, the mock and the API: `POST /v1/auth/request-code` and `/v1/auth/verify` answer 404, `OTP_PROVIDER` and `DEV_OTP_CODE` are no longer read, and the `OTP_*` error codes are removed. Migration 0014 drops the OTP tables and `people.mobile_unproven`, makes `people.email` required and removes people without an email (their phones and logins go, their memberships stay but are unlinked and inactive). An invitation needs an email; a mobile may be shared by members of one business. The seed gives every sample membership its email (the invited supervisor too). The app's mock storage key is now `tonnage.mockState.v5`, so demo data is rebuilt once. `apiVersion` 0.10.0.
- Sample data (DATA-1 / TON-64): code, tests, docs, the contract suite and the API seed use a neutral sample business (Acme Group). The app can show local dev data instead: `apps/mobile/dev-world.local.json` (gitignored) renames sample values via `renameSampleWorld` (same ids) and Metro loads it through the `tonnage-dev-world` alias; without it the app shows the sample world. The mock takes `createMockApi({ fixtures })`; the app's storage key is new and older saved worlds are deleted on start. Demo tools read names from the running mock.
- The F1.7 fingerprint lock (opt-in, 15 minutes idle) and its switches on the code screen and in Settings are replaced by quick unlock.
- Dispatch board: the Request vehicle button is gone; only Assign vehicle stays (Request vehicle remains on order detail).
- Users list: invitations show Declined and Expired (an expired or declined invitation can be sent again).
- The old "Which company group?" picker after the code is gone (Choose business replaces it).

### Fixed

- Setup guides: the bar is readable over the dim, and a guide opened by a link while the app starts (cold start) no longer closes itself at once.
- Two app tests that raced on a slow CI runner (Create sheet tiles, the empty Orders reason) now wait for their data.
- Weighment sync: the same events in two requests at once (different Idempotency-Keys) are applied once; the second used to fail with 500 on the tare.
- Move quantity gives the source and target sub-orders a new version, so a short close from an older screen is 409 `STALE`.
- A repeated order number (a format without `YYMM` after the financial year resets) is 409 `ORDER_NUMBER_TAKEN`, not 500.
- An order edit that repeats a line id is 422 `VALIDATION`.

### Added

- B4 (money, reports and notifications on Postgres): the M4 routes run on the API: broker dues, ledger and statement, record and reverse payment, the seven reports (SQL facts fed to the shared aggregators, so their ₹ and kg match the mock's), and notifications (list, unread count, read, read all, push token). Order and dispatch writes notify the right people inside the business transaction, with an outbox drained after commit by an in-process pg-boss worker to Expo push (`PUSH_PROVIDER=log|expo`); WhatsApp is log-only. The aged-orders digest runs once per tenant per IST day from 09:00. The app registers an Expo push token in real mode. The M1–M4 contract suites, the permission matrix and the money-leak check (now over notifications too) are green against the API; `apiVersion` 0.4.0.
- B3 (dispatch and sync on Postgres): the M3 routes run on the API: trucks (assign, edit, cancel, approve, correct weight, detail, recent vehicles, the Dispatch board), the phone's weighment sync with one transaction per event, the tasks pull and Done today, Needs attention (list, count, restore, dismiss) and vehicle requests. A per-tenant change clock keeps the phone's pull cursor from skipping a change written by a slow transaction. Approval writes the loading slip and the broker earning; a weight correction after dispatch reverses and rewrites the earning and re-judges the tolerance close. A hard delete leaves `deleted` truck tombstones for the phones. The M1–M3 contract suites are green against the API (the notifications case waits for B4); `apiVersion` 0.3.0.
- Seamless launch: a branded splash (the T glyph on the welcome background, light and dark) held until Welcome back has drawn the same logo in the same place; Welcome back then animates the logo into its tile and brings the words in, holds 1.5 s and fades into the app. Home shows a skeleton of its layout instead of a spinner while it loads (reusable `Skeleton` in `src/ui`).
- Welcome, role tours and first-visit tips (canvas 41–46): Welcome back when the app is reopened or unlocked, a first sign-in intro, spotlight tours over the real screens for owner, city staff, plant head and supervisor, one-time tips on nine screens, and More / Profile → Help & tour (replay, the team's tours, How do I…, tips on or off). Progress is per person on the phone; Demo tools → Replay first sign-in shows it again.
- B2 (orders on Postgres): the M2 routes (parties, products, orders, drafts, Home and the order lifecycle) run on Postgres with RLS; the M1 and M2 contract suites are green against the API; a generated permission matrix and a money-leak check over every GET; the masters seed with the mock's ids; `apiVersion` in `GET /v1/meta`.
- API database timeouts: every request transaction sets `lock_timeout` and `statement_timeout` (`DB_LOCK_TIMEOUT_MS`, default 5 s; `DB_STATEMENT_TIMEOUT_MS`, default 15 s); a deadlock, serialization failure or lock timeout answers 503 `BUSY` with `Retry-After`.
- Delivery lifecycle: this changelog, a pull request template, Dependabot, and CI that cancels superseded runs and caches the pnpm store.

## 2026-11-25

- Request vehicle: call or WhatsApp the broker or customer for an order's pending material, with an offline queue.

## 2026-11-23

- B1 (API foundation): Fastify and Drizzle on Postgres with RLS, auth, the request pipeline and the M1 routes (auth, me, companies, plants, users, settings).

## 2026-11-21

- F5 (notifications and polish): notifications list and simulated push, background sync for supervisors, Graphite dark theme, accessibility pass, the Create sheet, and TON-57 (Vehicle arrived, per-line weights, approval, supervisor contact).

## 2026-11-18

- F4 (money and reports): broker dues, ledger, record and reverse payment, and the seven reports.
- F3 (dispatch and offline weighment): assign vehicle, Dispatch board, supervisor capture with outbox and sync, Needs attention.

## 2026-11-13

- F2 (masters and orders): customers, brokers, transporters, products, Home, Orders, order detail, the new-order wizard and the order lifecycle.

## 2026-11-06

- F1 (app foundation): sign-in, app shell, admin screens and demo tools.
