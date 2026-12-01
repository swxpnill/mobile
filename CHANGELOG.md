# Changelog

All notable changes to Tonnage are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Each milestone is tagged on its merge commit.

## [Unreleased]

### Fixed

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
