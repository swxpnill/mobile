# B4 Money, Reports & Notifications on Postgres Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The real API serves everything the mock still serves alone:
- broker money: dues, ledger, statement, record payment, reverse payment;
- the seven reports;
- notifications: the list, read state, push tokens, the aged-orders digest, and the rows every business write produces;
- delivery after commit: a notification outbox drained by a pg-boss worker to Expo push, and WhatsApp messages through a log-only `Notifier`.

It passes the contract suites `ledger`, `reports` and `notifications` (the new `M4_SUITES`) that the mock passes, un-skips B3's one notifications case, and brings the route table to parity with the mock: 64 → 76 routes.

**Architecture:**
- The B1–B3 foundation stays: `defineRoute`, RLS on every `tenant_id` table, composite tenant FKs, the `Clock`, redaction, idempotency, per-event transactions, the change clock, forward-only migrations.
- One additive migration (`0007_money_notifications`) adds notifications, the outbox, push devices and digest claims. `broker_ledger` already exists in its final shape (B3 Ruling 5).
- The mock's modules are ported, calling the same shared code:
  - `packages/mock-api/src/handlers/brokers.ts` + `ledger-views.ts` → `apps/api/src/services/money/*`, on `packages/shared/src/rules/ledger.ts`;
  - `report-facts.ts` → SQL fact loaders, fed to the shared aggregators in `packages/shared/src/reports/`;
  - `notifications.ts` + `handlers/notifications.ts` → `apps/api/src/services/notify/*`, on `packages/shared/src/notifications/` (`recipientsFor`, `deepLinkFor`, `notificationSchema`, `renderNotification`).
- B2's `orderEffects` and B3's `dispatchEffects` no-ops are filled in. Each writes notification rows and outbox rows inside the business transaction. Nothing is sent before commit (spec §5.7).

**Tech Stack:** as in B1–B3 (Fastify 5, Drizzle + drizzle-kit, `pg`, zod, Vitest, embedded Postgres 16 locally, `postgres:16` in CI), plus:
- `pg-boss` ^12 (needs Node ≥ 22.12; the repo runs 22.18);
- `expo-server-sdk` ^8.

**Spec:** `docs/superpowers/specs/2026-11-04-tonnage-design.md`:
- §1 and §2: the architecture (pg-boss worker in-process on the free tier, Expo Push, `Notifier`);
- §4: Money and cross-cutting tables (`broker_ledger`, `notifications`, `notification_outbox`);
- §5.4: money; §5.7: the dispatch transaction enqueues the outbox, and the worker sends after commit;
- §8.5: reports, computed server-side; §8.6: notifications (push kinds, WhatsApp events);
- §13 open item 11: WhatsApp stays log-only.

The binding addenda:
- the F4 plan (`2026-11-17-f4-money-reports.md`): ledger and report rulings;
- the F5 plan (`2026-11-19-f5-notifications-dark-a11y.md`): Rulings 1–7 and 11, covering kinds, recipients, copy, deep links, list, digest, tokens and hard delete;
- TON-57 Ruling 21: `truck.arrived`, with a row only for the office.

Behaviour is defined by the reference mock and the contract suites. Where they disagree with this plan, the contract decides.

## Global Constraints

- Everything in the Global Constraints of B1, B2 and B3 still holds:
  - composite tenant FKs, RLS, UUIDv7;
  - time from the `Clock`;
  - 404 rather than 403 for anything out of scope;
  - strict response schemas;
  - a returned non-2xx rolls back;
  - `bigint(…, { mode: 'number' })` for kg and ₹;
  - the lock order: change clock → order → sub-orders → lines → trucks → rejections;
  - CI's `drizzle-kit check` and its generate-makes-no-diff step.
- Money is integer rupees and quantities are integer kg. Ledger maths goes through `packages/shared/src/rules/ledger.ts`, and report maths through `packages/shared/src/reports/`, never a re-derived formula.
- `broker_ledger` is append-only. Only a payment can be reversed, once. The hard delete of B3 stays the only removal.
- Plant heads and supervisors never receive a money key. They get 403 on the five money routes and every report kind. A notification's `data` for them carries no ₹ field: `dataFor(user)` gives each person their own payload. A kind that is out of scope sends nothing, never a redacted copy.
- The actor is never told about their own action. Recipients come only from the shared `recipientsFor`.
- Nothing leaves the server before the write that caused it commits. Push and WhatsApp are sent only from `notification_outbox`, by the worker.
- Business time zone is `Asia/Kolkata`. Report ranges and digest days are IST dates.

## Rulings (decided while planning)

1. **Scope is 12 routes; the route table goes from 64 to 76.** The actions, `idempotent` flags and 422 paths are copied from the mock's declarations:
   - money (`money.view`; payments `broker.pay`, idempotent and transactional):
     - `GET /v1/brokers/dues`;
     - `GET /v1/brokers/:id/ledger`;
     - `GET /v1/brokers/:id/statement`;
     - `POST /v1/brokers/:id/payments`;
     - `POST /v1/ledger/:id/reverse`.
   - reports (`reports.view`): `GET /v1/reports/:kind`.
   - notifications (`self.view`):
     - `GET /v1/notifications`;
     - `GET /v1/notifications/unread-count`;
     - `POST /v1/notifications/read-all`;
     - `POST /v1/notifications/:id/read`;
     - `POST /v1/notifications/push-token`;
     - `DELETE /v1/notifications/push-token/:deviceId`.

2. **Migration `0007_money_notifications`** (additive):
   - `notifications(id, tenant_id, user_id, kind, data jsonb, deep_link, order_id null, read_at null, created_at)`:
     - indexed on `(tenant_id, user_id, created_at desc, id desc)` and `(tenant_id, order_id)`;
     - a check that `kind` is one of `NOTIFICATION_KINDS`;
     - composite FK to `users`;
     - no FK on `order_id`, because hard delete removes the rows explicitly (Ruling 7).
     - The spec's `title`/`body` columns are replaced by `kind` + `data`, because copy is rendered on the device in the viewer's unit basis (F5 Ruling 3). The worker renders a title and body only for the push payload (Ruling 8).
   - `notification_outbox(id, tenant_id, channel push|whatsapp, user_id null, notification_id null, order_id null, payload jsonb, status pending|sent|failed, attempts int default 0, next_attempt_at, last_error null, ticket_ids jsonb null, created_at, sent_at null)`:
     - indexed on `(status, next_attempt_at)` and `(tenant_id, order_id)`;
     - FK to `notifications` with `on delete cascade`.
   - `push_devices(tenant_id, user_id, device_id, token, updated_at)`:
     - PK `(tenant_id, device_id)`, unique `(tenant_id, token)`.
   - `digest_runs(tenant_id, ist_date date, created_at)`, PK `(tenant_id, ist_date)`: the claim for the aged-orders digest (Ruling 6).
   - RLS covers all four tables automatically (`rls.sql` loops over `tenant_id` tables); the test asserts it.
   - Two `security definer` functions owned by the migration role, in the style of `auth_lookup_mobile`, are the worker's only way to cross tenants:
     - `public.outbox_due_tenants(p_now timestamptz) returns setof uuid`: tenants with `pending` rows due at `p_now`;
     - `public.active_tenant_ids() returns setof uuid`.

3. **Environment** (`src/env.ts`):
   - `WORKER`: `on|off`, default `on`. The tests and the contract target run with `off` and call the job functions directly.
   - `PUSH_PROVIDER`: `log|expo`, default `log`.
   - `EXPO_ACCESS_TOKEN`: optional; used by `expo` when set.
   - WhatsApp has no switch: `LogNotifier` is the only implementation (open item 11).
   - pg-boss connects with `MIGRATION_DATABASE_URL` and keeps to its own schema, `pgboss`, which it creates and migrates at start. Its jobs do business work only through the app pool as `tonnage_app` and `withTenant`, one tenant at a time, with the tenant list from Ruling 2's functions.

4. **`ctx.afterCommit(fn)`** is a new `RouteCtx` capability (in `src/http/route.ts`).
   - Callbacks run once, after the request transaction has committed and the response is decided as 2xx.
   - They never run after a rollback or a returned non-2xx.
   - For `eventTransactions` routes (sync), they run after the whole request.
   - `deliver` (Ruling 5) registers `kickOutbox()` through it. `kickOutbox()` sends a pg-boss job `outbox.drain` with `singletonKey: 'outbox'`, and is a no-op when `WORKER=off`.

5. **One delivery function, a port of the mock's `deliver`:** `deliver(tx, c: NotifyCtx, d: Delivery<K>)`.
   1. It loads the tenant's recipient users once per transaction: active users with role, plant ids and unit basis.
   2. It calls `recipientsFor(d.event, users)`.
   3. For each recipient with a non-null `d.dataFor(user)`, it inserts a `notifications` row with `deepLinkFor(content, role)`, first checking it with `notificationSchema.parse` (a payload that breaks the contract is a bug, not a row).
   4. Then it inserts push outbox rows by delivery:
      - `row`: none;
      - `row-and-push`: one alert row;
      - `row-and-sync`: an alert row and a sync row.
   - `queueSync(tx, c, plantIds, orderId)` adds sync rows for the active supervisors of those plants, as the mock does.
   - The `notify*` functions keep the mock's names and payloads. They live in `services/notify/events.ts`, and the effect hooks call them.

6. **The aged-orders digest has one function with two triggers.** `runDailyDigest(tx, tenantId, now): Promise<boolean>`:
   - It returns false before 09:00 IST.
   - It claims `(tenant_id, istDateOf(now))` in `digest_runs` with `on conflict do nothing returning`; if another run has the claim, it returns false.
   - It counts aged orders with B2's order summaries (`isAged`, `totals.pendingKg`).
   - It delivers `orders.aged` with `actorId: 'system'` only when the count is above 0.

   The triggers:
   - **(a) lazily:** in the auth hook, on the first authed request of the IST day from 09:00, in its own `withTenant` transaction before the request's. This is how the mock does it and what the contract case drives with its fake clock. It also covers a free-tier server that slept through 09:00. A per-process `Map<tenantId, istDate>` skips the DB call once the day is settled.
   - **(b) on a schedule:** a pg-boss schedule `digest.daily`, cron `0 9 * * *`, tz `Asia/Kolkata`, which loops over `active_tenant_ids()`.

   The claim makes concurrent triggers produce one digest.

7. **Hard delete** (F5 Ruling 11): `afterOrderDeleted` also deletes the order's `notifications` rows and its outbox rows that are not yet `sent`. The cascade from `notification_id` takes the alert rows; the explicit `order_id` delete takes sync and WhatsApp rows.

8. **The worker** (`src/worker/*`, started by `main.ts` when `WORKER=on`, stopped on shutdown). It runs three jobs.

   **`outbox.drain`** is kicked after commit, plus a `* * * * *` sweep schedule. For each tenant from `outbox_due_tenants(now)`, in `withTenant`:
   1. Claim up to 100 due rows `for update skip locked`, so two drains never send a row twice.
   2. Push rows: expand to the user's `push_devices` tokens.
      - alert: render `renderNotification(n, user.preferences.unitBasis)` for the title and body. The data is the shared `PushMessage['message']`: `{ type: 'alert', notification }`.
      - sync: a data-only, high-priority message, `{ type: 'sync', reason: 'tasks' }`.
      - A user with no device makes the row `sent` with nothing sent, like the mock's drain.
   3. WhatsApp rows go to `Notifier.send`.
   4. Success sets `sent` and `sent_at`, and keeps Expo ticket ids in `ticket_ids`.
   5. A failure increments `attempts` and sets `next_attempt_at = now + 30 s × 2^attempts` (at most 1 h). After 6 attempts the row is `failed`, with `last_error`.
   6. A `DeviceNotRegistered` ticket deletes that `push_devices` row.

   **`push.receipts`** (every 15 min) checks the tickets of the last 24 h with `getPushNotificationReceiptsAsync`. `DeviceNotRegistered` there also drops the device.

   **`outbox.purge`** (daily, 03:00 IST) deletes `sent` outbox rows older than 7 days and notifications older than 30 days (the list already hides them).

   `PushSender` is an interface with two implementations:
   - `LogPushSender`: logs and accepts every message. It is the default, and it is the only one that accepts `mock:` tokens.
   - `ExpoPushSender`: `expo-server-sdk`; it skips tokens that fail `Expo.isExpoPushToken`.

   Tests use a `FakePushSender` that records messages.

9. **WhatsApp events (spec §8.6), log-only** (`Notifier`, `LogNotifier` logs `{ to, template, vars }` at info with `channel: 'whatsapp'`).
   - Recipients: the contact numbers of the order's customer and broker that are WhatsApp-tagged and pass `normalizeIndianMobile`. For a payment, the broker's.
   - Templates, held in one module (`services/notify/whatsapp.ts`) because open item 11 will change them. No rates or ₹ go to a customer.

   | Template | When | Vars |
   |---|---|---|
   | `order_created` | `afterOrderCreated` | `orderNumber`, `totalKg` |
   | `truck_dispatched` | `afterDispatched` | `orderNumber`, `vehicleNo`, `netKg`, `loadingSlip` |
   | `order_closed` | short close, or a dispatch / tolerance close that leaves the order's derived status `completed` | `orderNumber`, `status: 'completed' \| 'short_closed'` |
   | `broker_payment` | payment recorded (broker only) | `paidRupees`, `mode`, `utr` |

   Rows are enqueued in the business transaction, like push.

10. **Reports read SQL facts and aggregate with the shared functions.**
    - `services/reports/facts.ts` builds the shared `ReportFacts` with one SQL query per fact kind (`truckLines`, `openSubOrders`, `bookedLines`, `brokers`), loading only the kinds that `kind` reads, as the mock's `reportFacts` does.
    - IST dates are computed in SQL as `(ts at time zone 'Asia/Kolkata')::date`.
    - Date-keyed facts are pre-filtered in SQL to the requested inclusive range on the same date the aggregator uses, and the aggregator filters again.
    - `brokers` loads the whole ledger, because due spans all time; `openSubOrders` ignores the range.
    - The route then calls the shared `buildReport(kind, facts, filter)`, with the same range checks as the mock.
    - Rows are capped at `REPORT_ROW_CAP` (5,000) with `truncated`, by the aggregator.

11. **Ledger reads** port `ledger-views.ts`:
    - `entryDateOf`: an earning's date is its truck's `dispatchedAt` IST day, and a correction's rows count on their own date;
    - `toLedgerEntry`, `brokerSummary`;
    - the newest-first ordering with the mock's opaque `before` cursor, the same encoding so bodies compare equal;
    - the statement's `statementTotals`.

    A broker that is not a broker of this tenant is 404. The rows are loaded with the trucks' `dispatched_at` in one query per broker; dues aggregate per broker in SQL (`sum(amount_rupees) group by broker_id`) and match `brokerDue`.

12. **Payments and reversal:**
    - Record: lock the broker party row `for no key update`, then insert the payment with `amount_rupees = paymentAmount(paid, tds)`, which is negative.
    - It writes activity `broker.payment_recorded`, `notifyPayment` and the `broker_payment` WhatsApp row (Ruling 9), and returns 201 `PaymentResult`.
    - Validation: whole rupees, TDS ≤ paid, a UTR (4–30 letters or digits) for NEFT/UPI, `paidOn` not in the future nor more than 365 days back. The paths are the mock's.
    - Reverse:
      1. Lock the target row `for update`.
      2. Refuse anything that is not a payment: 409 `NOT_REVERSIBLE`.
      3. Insert the exact negation with `reverses_id`; the reason must be 3–200 characters.
      - `broker_ledger_one_reversal_key` is the race guard: its unique violation maps to 409 `ALREADY_REVERSED` in `pg-error.ts`.

13. **The contract target registers `M4_SUITES = [ledger, reports, notifications]`** as well as M1–M3, and declares `capabilities.notifications: true`, which un-skips B3's "who is told" case. `api-fixtures.ts` needs no new fixture: the suites build money through `addTruck` and the real routes.

14. **App: the real-mode `PushChannel`** (`apps/mobile/src/notifications/pushChannel.ts`; the one seam, F5 Ruling 1).
    - In `http` mode, `token(deviceId)` returns the Expo push token from `Notifications.getExpoPushTokenAsync({ projectId })`, resolved once at `getPushChannel()`. Where that throws (Expo Go, which has no remote push), it returns `null`, and the list and badge keep polling as today.
    - `subscribe` maps `addNotificationReceivedListener` data to `PushMessage['message']` with `pushMessageSchema`; anything else is ignored.
    - The mock mode is unchanged. The token type widens from `mock:{deviceId}` to any string, so `PushChannel.token` returns `string | null` as it already declares.

15. **Seed.** No demo money, notifications or digests are seeded. As in B2 and B3, demo data comes from the mock's builder. The smoke test (Task 10) creates them through the app.

16. **Delivery** as in B3 Ruling 11:
    - a PR with the template and green `verify`;
    - CHANGELOG `[Unreleased]`;
    - `apiVersion` `0.4.0`;
    - an annotated tag `b4` on the merge commit;
    - the Notion B4 milestone card moved to Completed.

## Review Focus

1. **A write that rolls back after it notified:** an approval that ends in 409, a payment whose handler throws after `notifyPayment`, a sync event that is rejected. The rolled-back write leaves no notification row, no outbox row and no push; the rejection's own `rejection.created` row commits with the rejection. → Task 3 and Task 6.
2. **Two reversals of the same payment at once:** exactly one 201 and one 409 `ALREADY_REVERSED`, with one reversal row and the due moved once. → Task 6 concurrency test, staged with `waitForLockWaiters`.
3. **The server dies between commit and send, or Expo is down, or two drains run at once:** each pending row is sent exactly once by the next drain or sweep. A failing send retries with backoff, then becomes `failed`. A dead token is dropped. → Task 8.
4. **The free-tier server sleeps through 09:00, then the cron and the first request fire together:** one digest for the day, for owner and city staff only, and none before 09:00 IST. → Task 4.
5. **One phone switches person (owner → supervisor), or a session is revoked:** the token moves to the new person, and the old person's pushes stop at once. A revoked or signed-out session's device gets nothing more. → Task 2 (token moves, device dropped) and Task 8 (the drain sends to the new owner of the token only).

---

### Task 1: Schema `0007_money_notifications`, env, worker functions

**Files:**
- Create: `apps/api/src/db/schema/notify.ts` (Ruling 2's tables, exported from `schema/index.ts`).
- Generate: `drizzle/0007_money_notifications.sql`. Append Ruling 2's two `security definer` functions by hand in a following statement block, so they survive `generate`.
- Modify: `apps/api/src/env.ts` (Ruling 3), `apps/api/.env.example`.
- Test: `apps/api/test/migrate.test.ts`, `apps/api/test/notify-schema.test.ts`, `apps/api/test/env.test.ts`.

**Interfaces:**
- Produces: the Drizzle tables `notifications`, `notificationOutbox`, `pushDevices`, `digestRuns`, and `Env` gaining `WORKER`, `PUSH_PROVIDER` and `EXPO_ACCESS_TOKEN?`.

- [ ] **Step 1: Write the failing tests:**
  - every new table has RLS enabled, and `tonnage_app` cannot read another tenant's rows;
  - a cross-tenant `user_id` in `notifications` or `push_devices` fails its composite FK;
  - deleting a notification cascades to its outbox rows;
  - `outbox_due_tenants(now)` run as `tonnage_app` returns only tenants with due `pending` rows, across tenants; `active_tenant_ids()` lists both test tenants;
  - a second `digest_runs` row for the same tenant and date fails;
  - env: `WORKER` defaults to `on`, `PUSH_PROVIDER` to `log`, and `PUSH_PROVIDER=sms` is refused;
  - `drizzle-kit check` passes, and `generate` produces no diff.
- [ ] **Step 2: Run them and confirm they fail.** `pnpm --filter @tonnage/api exec vitest run test/notify-schema.test.ts test/migrate.test.ts test/env.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass.**
- [ ] **Step 5: Commit.** `feat(api): notifications, outbox, push devices and digest schema`

---

### Task 2: Notification core: delivery, list and read, push tokens, `afterCommit`

**Files:**
- Modify: `apps/api/src/http/route.ts` (`afterCommit`, Ruling 4).
- Create:
  - `apps/api/src/services/notify/deliver.ts`: `deliver`, `queueSync`, `recipientUsers`;
  - `src/services/notify/kick.ts`: `kickOutbox`, a no-op until Task 8 wires pg-boss;
  - `src/routes/notifications.ts`: the six routes of Ruling 1, ported from `mock-api/src/handlers/notifications.ts` with the same `createdAt|id` cursor, page 30 and the 30-day window.
- Modify:
  - `src/routes/auth.ts`: sign-out deletes the session's `push_devices` row;
  - `src/services/users.ts`: deactivation and session revocation delete the user's devices (the mock's `dropDevice`).
- Test: `apps/api/test/notifications.test.ts`, `apps/api/test/pipeline.test.ts`.

**Interfaces:**
- Produces:
  - `RouteCtx.afterCommit(fn: () => void | Promise<void>): void`;
  - `NotifyCtx = { tenantId: string; actorId: string | 'system'; now: number; afterCommit: RouteCtx['afterCommit'] | null }` (`null` for the worker and the digest, which kick themselves);
  - `deliver<K extends NotificationKind>(tx: Tx, c: NotifyCtx, d: { orderId: string | null; event: NotifyEvent & { kind: K }; dataFor(u: RecipientUserRow): DataOf<K> | null }): Promise<void>`;
  - `queueSync(tx: Tx, c: NotifyCtx, plantIds: readonly string[], orderId: string | null): Promise<void>`;
  - `RecipientUserRow = RecipientUser & { name: string; unitBasis: UnitBasis }`.

- [ ] **Step 1: Write the failing tests:**
  - `afterCommit`: a callback runs after a 2xx commit, and not after a throw or a returned 409;
  - `deliver` for a `truck.assigned` event writes one row each for the plant's supervisor (link `/tasks`, delivery `row-and-sync`: an alert row and a sync row) and its plant head (link `/trucks/{id}`). The actor gets nothing;
  - list: 31 rows paginate 30 + 1 newest first; a 31-day-old row is absent; a bad cursor is 422 `cursor`;
  - read: `POST /:id/read` sets `readAt` once, and the time does not move on a second call; another person's id is 404; `read-all` clears `unread-count`;
  - Review Focus 5: register device A for Rohit, then the same device A for Rahul → one row, owned by Rahul. Sign-out of Rahul's session removes it. Deactivating a user removes their devices.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**, with the `notifications` contract describes "read one…", "pages of 30…" and "push tokens…" against the API.
- [ ] **Step 5: Commit.** `feat(api): notification delivery, list and read state, push tokens`

---

### Task 3: Notify on order and dispatch writes

**Files:**
- Create: `apps/api/src/services/notify/events.ts`, a port of the mock's `notifyOrderCreated`, `notifyTruckAssigned`, `notifyTruckChanged`, `notifyArrived`, `notifyWeighed`, `notifyDispatched`, `notifyOverTolerance`, `notifyShortClosed` and `notifyRejection`, with the same payload builders (`truckContext`, a plant head's part only).
- Modify:
  - `src/services/orderEffects.ts`: `afterOrderCreated`, `afterShortClose` (`notifyShortClosed` plus `queueSync`), and `afterOrderDeleted` (Ruling 7);
  - `src/services/dispatchEffects.ts`: every no-op calls its `notify*`. Their signatures gain `afterCommit` through `OrderWriteCtx`;
  - `apps/api/test/contract.test.ts`: `capabilities.notifications: true`.
- Test: `apps/api/test/notify-events.test.ts`.

**Interfaces:**
- Consumes: `deliver`, `queueSync` (Task 2).
- Produces: `notify*(tx, c: NotifyCtx, …)`, with the mock's argument shapes minus `state`.

- [ ] **Step 1: Write the failing tests.** Run one flow on the API and on `createMockApi()` with the same clock and steps: an order for BRM, assign, AT_GATE, TARE, GROSS, approve over tolerance, a short close, and a refused TARE. Compare per person the `{kind, data, deepLink}` of their rows, which must be equal on both.
  - Review Focus 1: an approval that returns 409 `NOT_AWAITING_APPROVAL` (already approved) adds no row and no outbox row; a GROSS refused as `TRUCK_CANCELLED` adds exactly one `rejection.created` row for the owner.
  - Hard delete of an order with notifications and pending outbox rows → zero `notifications` and zero unsent `notification_outbox` rows with that `order_id`.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**, with the `notifications` contract (except "aged orders", Task 4) and the `approval` suite with "who is told" now running.
- [ ] **Step 5: Commit.** `feat(api): notifications for order and dispatch writes`

---

### Task 4: The aged-orders digest

**Files:**
- Create: `apps/api/src/services/notify/digest.ts` (`runDailyDigest`, `agedOrders`).
- Modify: `src/http/auth-hook.ts`, adding the lazy trigger and its per-process memo (Ruling 6).
- Test: `apps/api/test/digest.test.ts`.

**Interfaces:**
- Produces:
  - `runDailyDigest(tx: Tx, tenantId: string, now: number): Promise<boolean>`;
  - `maybeRunDigest(db: Db, tenantId: string, now: number): Promise<void>`, the lazy wrapper the auth hook calls. Task 8's schedule reuses it per tenant.

- [ ] **Step 1: Write the failing tests:**
  - at 08:59 IST no digest; at 09:00 one, `{ count: 1, days: 10 }`, link `/orders?aged=1`, for Rahul, Pooja and Anil, not for Kavya; three hours later still one;
  - no aged orders → the day is claimed and nothing is written;
  - Review Focus 4: `maybeRunDigest` from two connections at once at 09:05 (staged with `waitForLockWaiters` on the `digest_runs` claim) → one digest;
  - a digest failure does not fail the user's request: the hook logs it and goes on.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**, with the `notifications` contract's "aged orders" case.
- [ ] **Step 5: Commit.** `feat(api): aged-orders digest from 09:00 IST, once per tenant per day`

---

### Task 5: Ledger reads: dues, ledger, statement

**Files:**
- Create:
  - `apps/api/src/services/money/ledgerViews.ts`: `entryDateOf`, `toLedgerEntry`, `brokerSummary`, `ledgerRows` (Ruling 11);
  - `src/routes/brokers.ts`: the three GET routes.
- Test: `apps/api/test/ledger-read.test.ts`.

**Interfaces:**
- Produces:
  - `loadBrokerLedger(tx: Tx, brokerId: string): Promise<LedgerRec[]>`;
  - `ledgerRows(recs: LedgerRec[]): LedgerRow[]`;
  - `brokerSummary(recs, today: string): BrokerLedger['summary']`.

  `LedgerRec` is the `broker_ledger` row plus `truckDispatchedAt: string | null`.

- [ ] **Step 1: Write the failing tests.** Build the same world on both sides (`addTruck` dispatched ×2, a correction): ledger pages, the summary (due, unpaid kg, this month), dues and the statement for 1st of month → today all deep-equal the mock's.
  - A customer id, or a broker of another tenant → 404.
  - The statement with `to` before `from`, `to` tomorrow, or 367 days → 422 on the mock's fields.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**, with the `ledger` contract's read cases ("ledger: due…", "pages…", "dues…", "statement…").
- [ ] **Step 5: Commit.** `feat(api): broker dues, ledger and statement`

---

### Task 6: Record and reverse payments

**Files:**
- Create: `apps/api/src/services/money/payments.ts`.
- Modify:
  - `src/routes/brokers.ts`: `POST /v1/brokers/:id/payments`, `POST /v1/ledger/:id/reverse`;
  - `src/db/pg-error.ts`: `broker_ledger_one_reversal_key` → 409 `ALREADY_REVERSED`;
  - `src/services/notify/events.ts`: `notifyPayment`.
- Test: `apps/api/test/payments.test.ts`.

**Interfaces:**
- Consumes: `deliver` (Task 2), `ledgerRows` and `brokerSummary` (Task 5).
- Produces: `recordPayment(tx, c, brokerId, body: RecordPaymentBody): Promise<PaymentResult>` and `reverseEntry(tx, c, entryId, body: ReverseEntryBody): Promise<PaymentResult>`.

- [ ] **Step 1: Write the failing tests** (Ruling 12):
  - a NEFT payment of ₹50,000 with TDS ₹1,000 → a row of −51,000, the due moved by 51,000, activity `broker.payment_recorded`, and `broker.payment_recorded` rows for owner and city staff only;
  - the same Idempotency-Key replays one payment;
  - a reversal → +51,000 `reversal`; a second reversal → 409 `ALREADY_REVERSED`; reversing an earning → 409 `NOT_REVERSIBLE`; a 2-character reason → 422;
  - Review Focus 2: two reversals at once (`capabilities.concurrency`) → one 201 and one 409, one reversal row;
  - Review Focus 1: a payment whose handler is made to throw after `notifyPayment` (a test-only hook) → no payment, no notification, no outbox row.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**, with the whole `ledger` contract suite.
- [ ] **Step 5: Commit.** `feat(api): record and reverse broker payments`

---

### Task 7: Reports from SQL facts

**Files:**
- Create:
  - `apps/api/src/services/reports/facts.ts`: `loadReportFacts(tx, kind, range)`, with one SQL query per fact kind (Ruling 10);
  - `src/routes/reports.ts`.
- Test: `apps/api/test/reports.test.ts`.

**Interfaces:**
- Produces: `loadReportFacts(tx: Tx, kind: ReportKind, range: { from: string; to: string } | null): Promise<ReportFacts>`. It must deep-equal the mock's `reportFacts(state, tenantId, kind)` after the shared aggregator for the same world.

- [ ] **Step 1: Write the failing tests.** In one world built on both sides (two companies, dispatched trucks either side of IST midnight on 31 Oct, a November correction of an October truck, a short-closed line, a payment with TDS), every one of the seven kinds, for October and for November, equals the mock's body.
  - A truck captured 23:50 IST on 31 Oct is in October.
  - Pending orders ignores the range.
  - With 5,001 truck lines (bulk-inserted with SQL), `truncated: true` and 5,000 rows.
  - An unknown kind → 404; a plant head → 403.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**, with the whole `reports` contract suite.
- [ ] **Step 5: Commit.** `feat(api): the seven reports from SQL facts and the shared aggregators`

---

### Task 8: The worker: pg-boss, outbox drain, Expo push, log-only WhatsApp

**Files:**
- Create:
  - `apps/api/src/worker/boss.ts`: `startWorker(deps)` / `stopWorker()`. It creates pg-boss on `MIGRATION_DATABASE_URL`, schema `pgboss`, registers the jobs and schedules of Ruling 8 plus `digest.daily` (Ruling 6), and sets the `kickOutbox` target;
  - `src/worker/drain.ts`: `drainOutbox(db, now, senders)`, `checkReceipts`, `purgeOld`;
  - `src/push/sender.ts`: `PushSender`, `LogPushSender`, `ExpoPushSender`;
  - `src/notify/notifier.ts`: `Notifier`, `LogNotifier`;
  - `src/services/notify/whatsapp.ts`: Ruling 9's templates and `enqueueWhatsApp`.
- Modify:
  - `src/main.ts`: start the worker when `WORKER=on`, and stop it on shutdown before the pool closes;
  - the effect hooks and `recordPayment`: call `enqueueWhatsApp` (Ruling 9).
- Install: `pg-boss@^12` and `expo-server-sdk@^8` in `apps/api`.
- Test: `apps/api/test/outbox-drain.test.ts`, `apps/api/test/worker.test.ts`, `apps/api/test/whatsapp.test.ts`.

**Interfaces:**
- Consumes: the outbox rows from Tasks 2–6, `maybeRunDigest` (Task 4).
- Produces:
  - `interface PushSender { send(msgs: { token: string; title?: string; body?: string; data: PushMessage['message']; priority: 'high' | 'normal' }[]): Promise<PushTicket[]> }`, with `PushTicket = { ok: true; id?: string } | { ok: false; error: 'DeviceNotRegistered' | string }`;
  - `interface Notifier { send(m: { to: string; template: WhatsAppTemplate; vars: Record<string, string | number> }): Promise<void> }`;
  - `drainOutbox(db: Db, now: number, s: { push: PushSender; notifier: Notifier }): Promise<{ sent: number; failed: number }>`.

- [ ] **Step 1: Write the failing tests** (with `FakePushSender` and a recording `Notifier`):
  - after an assign, `drainOutbox` sends Rohit's phone an alert whose title and body equal `renderNotification` in his unit basis, plus a data-only sync, and marks both rows `sent`;
  - after a person switch on device A (owner → Rohit), only Rohit's token receives (Review Focus 5);
  - Review Focus 3:
    - two `drainOutbox` calls at once send each row once (`skip locked`);
    - a sender that throws → the row stays `pending` with `attempts: 1` and `next_attempt_at` 60 s on; after 6 failures it is `failed` with `last_error`;
    - a `DeviceNotRegistered` ticket deletes the device;
  - nothing sent before commit: a handler that writes a row and then fails leaves nothing for the drain;
  - WhatsApp: a dispatch of an order whose customer has one WhatsApp-tagged number logs one `truck_dispatched` line with no ₹; a payment logs `broker_payment` to the broker only; a number that fails `normalizeIndianMobile` is skipped;
  - `purgeOld` removes `sent` rows older than 7 days and notifications older than 30 days, and keeps the rest;
  - worker: `startWorker` against the test database creates the `pgboss` schema, registers the three schedules and `digest.daily` with tz `Asia/Kolkata`, and `stopWorker` resolves.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass.** Run `pnpm dev:db`, `pnpm dev:api`, create an order, and see one `whatsapp` log line and the drain's `sent` count in the log.
- [ ] **Step 5: Commit.** `feat(api): pg-boss worker, outbox drain to Expo push, log-only WhatsApp`

---

### Task 9: App: the real-mode push channel

**Files:**
- Modify: `apps/mobile/src/notifications/pushChannel.ts` (Ruling 14).
- Test: `apps/mobile/test/push-channel.test.ts`.

- [ ] **Step 1: Write the failing tests** (jest, `expo-notifications` mocked):
  - in `http` mode, `getExpoPushTokenAsync` resolving `ExponentPushToken[x]` → `token()` returns it;
  - when it throws (Expo Go) → `null`, and `usePush` registers nothing;
  - a received notification whose data parses as `pushMessageSchema['message']` reaches the subscriber; malformed data is ignored;
  - mock mode is unchanged (`mock:{deviceId}`).
- [ ] **Step 2: Run them and confirm they fail.** `pnpm --filter mobile exec jest test/push-channel.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and confirm they pass**, with the whole mobile suite.
- [ ] **Step 5: Commit.** `feat(mobile): Expo push token and listeners in real mode`

---

### Task 10: M4 contract green, route parity, permission matrix, money leak, app smoke

**Files:**
- Modify:
  - `packages/contract-tests/src/index.ts`: export `M4_SUITES` (Ruling 13);
  - `apps/api/test/contract.test.ts`: register M1 + M2 + M3 + M4;
  - `apps/api/test/route-parity.test.ts`: a `B4_ROUTES` list of 12, total 76, equal to the mock's whole route table;
  - `apps/api/test/policy-matrix.test.ts` and `money-leak.test.ts`: real ids for a broker, a ledger entry, a notification and a device. The leak walk now covers `/v1/notifications` for Kavya and Rohit after a payment and a dispatch.

- [ ] **Step 1: Run every contract suite against the API (`registerAll`), plus route parity, the matrix and the leak test.** Every case must pass, with nothing skipped. A failure means fix the API; change a suite only if it contradicts the spec, then run the mock again.
- [ ] **Step 2: Run everything.** `pnpm lint && pnpm typecheck && pnpm test`, then push and confirm CI is green.
- [ ] **Step 3: App smoke test against the local API on the emulator.** Use `pnpm dev:db`, `db:migrate`, `db:seed`, `dev:api` (`WORKER=on`, `PUSH_PROVIDER=log`), then Metro with `EXPO_PUBLIC_API_MODE=http` and `adb reverse tcp:3000 tcp:3000`.
  1. As Rahul: book an order with a broker, assign a truck to Birchwood.
  2. As Rohit: Tasks shows it, and the bell has "Truck assigned". Mark it arrived, then weigh it.
  3. As Rahul: the bell has "Awaiting approval". Approve; the broker's ledger shows the earning. Record a NEFT payment; the dues move. Open each of the seven reports for this month.
  4. As Kavya: notifications show with no ₹; Reports and Broker dues are absent.
  5. The API log shows the WhatsApp lines and the drain.

  Record the outcome in the PR.
- [ ] **Step 4: Commit.** `test(api): M4 contract, permission matrix and money leak green against the real API`

---

### Task 11: Delivery (Ruling 16)

**Files:**
- `CHANGELOG.md` (`[Unreleased]`, B4);
- `apps/api/package.json` (`0.4.0`);
- `apps/api/.env.example` (the Ruling 3 variables);
- `CLAUDE.md`: the status line (B4 done); the `apps/api` bullet (money, reports, notifications, the worker); the Push bullet (B4: Expo push in a dev build, Expo Go still polls).

- [ ] **Step 1: Write the failing test:** the API's meta test expects `apiVersion` `0.4.0`.
- [ ] **Step 2: Run it and confirm it fails.**
- [ ] **Step 3: Bump the version and update the docs.**
- [ ] **Step 4: Run it and confirm it passes.** Then run `pnpm lint && pnpm typecheck && pnpm test`.
- [ ] **Step 5: Commit.** `chore: B4 changelog, docs and apiVersion 0.4.0`

The finish (done by the controller, not a task): push, open the PR with the template filled in (including the smoke-test record), wait for `verify` to pass, merge with a merge commit, tag `b4` on it, and move the Notion B4 card to Completed.

## Research notes (why the risky parts are built this way)

- **Transactional outbox.** Notification and outbox rows are written in the business transaction, and a separate worker sends them after commit. That is the standard way to avoid both "sent but rolled back" and "committed but never sent". `for update skip locked` lets several drains run without double sends. pg-boss itself uses `SKIP LOCKED` for its queue; we keep our own outbox table because the spec names it, and because hard delete must reach unsent rows by `order_id`.
- **pg-boss in-process.** The spec's free-tier diagram runs the worker inside the API process. pg-boss schedules are cron with a time zone, and they survive restarts because they live in Postgres. A sleeping free-tier server still misses 09:00, which is why the digest also has the lazy trigger (Ruling 6) and a claim table that makes it once per day whatever fires.
- **Expo push.** `expo-server-sdk` chunks messages, returns tickets, and exposes receipts. `DeviceNotRegistered`, on a ticket or a receipt, means the token is dead and must be dropped. Remote push does not reach Expo Go, so the app keeps polling there (Ruling 14); a dev build gets real pushes with no server change.
