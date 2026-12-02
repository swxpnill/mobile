import { createFakeClock } from '@tonnage/mock-api';
import { type Notification, type Order, SAMPLE_WORLD, renderNotification } from '@tonnage/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../src/db/client.ts';
import { notificationOutbox, notifications } from '../src/db/schema/index.ts';
import { seed } from '../src/db/seed.ts';
import type { Notifier } from '../src/notify/notifier.ts';
import type { PushMessageOut, PushSender, PushTicket } from '../src/push/sender.ts';
import { deliver } from '../src/services/notify/deliver.ts';
import { drainOutbox, purgeOld } from '../src/worker/drain.ts';
import { TEST_NOW, bearerFor, buildTestApp, closeTestApps, type TestApp } from './helpers.ts';
import { canvasOrder, createMasters, type Masters } from './support/masters.ts';
import { apiSide } from './support/parity.ts';

afterEach(closeTestApps);

/** B4 Task 8: the outbox drain (Ruling 8, Review Focus 3 and 5). */

const T = SAMPLE_WORLD.ids.tenant;
const U = SAMPLE_WORLD.ids.users;
const DAY = 24 * 60 * 60_000;
const TOKEN_A = 'ExponentPushToken[device-a]';
const DEVICE_A = 'device-a-0000-0001';

/** Records what it is asked to send; can be told to throw or to answer DeviceNotRegistered. */
class FakePushSender implements PushSender {
  sent: PushMessageOut[] = [];
  mode: 'ok' | 'throw' | 'dead' = 'ok';
  async send(msgs: PushMessageOut[]): Promise<PushTicket[]> {
    if (this.mode === 'throw') throw new Error('expo is down');
    this.sent.push(...msgs);
    return msgs.map(() => (this.mode === 'dead' ? { ok: false, error: 'DeviceNotRegistered' } : { ok: true, id: uuidv7() }));
  }
}
const noWhatsApp: Notifier = { send: async () => undefined };

let t: TestApp;
let clock: ReturnType<typeof createFakeClock>;
let masters: Masters;
let order: Order;

const as = async (userId: string) => apiSide(t, ((h) => () => h)(await bearerFor(t, T, userId)));
const register = async (userId: string, deviceId: string, token: string) => {
  const res = await (await as(userId)).call('POST', '/v1/notifications/push-token', { body: { deviceId, token } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const assign = async () => {
  const res = await (await as(U.rahul)).call('POST', `/v1/sub-orders/${order.subOrders[0]!.id}/trucks`, {
    body: {
      vehicleNo: 'CG 04 MK 2291',
      transporterId: masters.transporter.id,
      driverName: 'Mahesh',
      driverPhone: '9425210877',
      lrNo: '',
      plan: [{ orderLineId: order.subOrders[0]!.lines[0]!.id, plannedKg: 14_000 }],
    },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};
const rows = async () =>
  (await t.ownerDb.$client.query(`select status, attempts, next_attempt_at, last_error, user_id from notification_outbox order by created_at, id`)).rows;
const drain = (push: PushSender) => drainOutbox(t.db, clock.now(), { push, notifier: noWhatsApp });

beforeEach(async () => {
  clock = createFakeClock(TEST_NOW);
  t = await buildTestApp({ clock });
  await t.reset();
  await seed(t.ownerDb, clock);
  const pooja = await as(U.pooja);
  masters = await createMasters(pooja);
  const res = await pooja.call('POST', '/v1/orders', { body: canvasOrder(masters) });
  expect(res.status).toBe(201);
  order = res.body as Order;
});

describe('drainOutbox (B4 Task 8)', () => {
  it('after an assign, Rohit gets the alert as rendered in his unit basis plus a data-only sync; the rows are sent', async () => {
    await register(U.rohit, DEVICE_A, TOKEN_A);
    await assign();
    const push = new FakePushSender();
    const result = await drain(push);
    const mine = push.sent.filter((m) => m.token === TOKEN_A);
    const alert = mine.find((m) => m.data.type === 'alert')!;
    const n = (alert.data as { notification: Notification }).notification;
    expect(n.kind).toBe('truck.assigned');
    expect({ title: alert.title, body: alert.body }).toEqual(renderNotification(n, 'mt'));
    expect(mine.filter((m) => m.data.type === 'sync')).toEqual([
      { token: TOKEN_A, data: { type: 'sync', reason: 'tasks' }, priority: 'high' },
    ]);
    expect(mine).toHaveLength(2);
    expect((await rows()).every((r) => r.status === 'sent')).toBe(true);
    expect(result.failed).toBe(0);
    expect(result.sent).toBe((await rows()).length);
    // Drained once: nothing more to send.
    expect(await drain(push)).toEqual({ sent: 0, failed: 0 });
  });

  it('Review Focus 5: device A moves from the owner to Rohit; only Rohit’s rows reach it', async () => {
    await register(U.rahul, DEVICE_A, TOKEN_A);
    await register(U.rohit, DEVICE_A, TOKEN_A);
    await assign();
    const push = new FakePushSender();
    await drain(push);
    const kinds = push.sent.filter((m) => m.token === TOKEN_A).map((m) => (m.data.type === 'alert' ? m.data.notification.kind : 'sync'));
    expect(kinds.sort()).toEqual(['sync', 'truck.assigned']);
  });

  it('Review Focus 3: two drains at once send each row once', async () => {
    await register(U.rohit, DEVICE_A, TOKEN_A);
    await register(U.rahul, 'device-b-0000-0001', 'ExponentPushToken[device-b]');
    await assign();
    const push = new FakePushSender();
    const [a, b] = await Promise.all([drain(push), drain(push)]);
    expect(a.sent + b.sent).toBe((await rows()).length);
    const keys = push.sent.map((m) => `${m.token} ${m.data.type === 'alert' ? m.data.notification.id : 'sync'}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('Review Focus 3: a failing send backs off 60 s, then is failed after 6 attempts', async () => {
    await register(U.rohit, DEVICE_A, TOKEN_A);
    await assign();
    const push = new FakePushSender();
    push.mode = 'throw';
    await drain(push);
    const rohit = async () => (await rows()).filter((r) => r.user_id === U.rohit);
    for (const r of await rohit()) {
      expect(r).toMatchObject({ status: 'pending', attempts: 1, last_error: 'expo is down' });
      expect(new Date(r.next_attempt_at).getTime()).toBe(clock.now() + 60_000);
    }
    for (let i = 2; i <= 6; i++) {
      clock.advance(60 * 60_000);
      await drain(push);
    }
    for (const r of await rohit()) expect(r).toMatchObject({ status: 'failed', attempts: 6, last_error: 'expo is down' });
  });

  it('Review Focus 3: a DeviceNotRegistered ticket drops the device', async () => {
    await register(U.rohit, DEVICE_A, TOKEN_A);
    await assign();
    const push = new FakePushSender();
    push.mode = 'dead';
    await drain(push);
    expect((await t.ownerDb.$client.query(`select count(*)::int as n from push_devices`)).rows).toEqual([{ n: 0 }]);
  });

  it('nothing is sent before commit: rows written by a transaction that fails never reach the drain', async () => {
    await register(U.rohit, DEVICE_A, TOKEN_A);
    await t.ownerDb.$client.query(`update notification_outbox set status = 'sent'`);
    await expect(
      withTenant(t.db, T, async (tx) => {
        await deliver(tx, { tenantId: T, actorId: U.rahul, now: clock.now(), afterCommit: null }, {
          orderId: null,
          event: { kind: 'orders.aged', actorId: U.rahul, plantIds: [] },
          dataFor: () => ({ count: 1, days: 10, pendingKg: 1_000 }),
        });
        throw new Error('the write failed');
      }),
    ).rejects.toThrow('the write failed');
    const push = new FakePushSender();
    expect(await drain(push)).toEqual({ sent: 0, failed: 0 });
    expect(push.sent).toEqual([]);
  });

  it('purgeOld removes sent rows older than 7 days and notifications older than 30 days', async () => {
    const at = (ago: number) => new Date(clock.now() - ago);
    const note = async (ago: number) => {
      const id = uuidv7();
      await t.ownerDb.insert(notifications).values({
        id, tenantId: T, userId: U.rahul, kind: 'orders.aged', data: { count: 1, days: 10, pendingKg: 1 }, deepLink: '/orders?aged=1', orderId: null, readAt: null, createdAt: at(ago),
      });
      return id;
    };
    const box = async (ago: number, status: 'sent' | 'pending') => {
      const id = uuidv7();
      await t.ownerDb.insert(notificationOutbox).values({
        id, tenantId: T, channel: 'push', userId: U.rahul, notificationId: null, orderId: null, payload: { type: 'sync', reason: 'tasks' }, status, attempts: 0, nextAttemptAt: at(ago), createdAt: at(ago),
      });
      return id;
    };
    await t.ownerDb.$client.query('delete from notification_outbox');
    await t.ownerDb.$client.query('delete from notifications');
    const [oldNote, newNote] = [await note(31 * DAY), await note(29 * DAY)];
    const [oldSent, newSent, oldPending] = [await box(8 * DAY, 'sent'), await box(6 * DAY, 'sent'), await box(8 * DAY, 'pending')];
    await purgeOld(t.db, clock.now());
    const ids = async (table: string) => (await t.ownerDb.$client.query(`select id from ${table}`)).rows.map((r) => r.id).sort();
    expect(await ids('notifications')).toEqual([newNote]);
    expect(await ids('notification_outbox')).toEqual([newSent, oldPending].sort());
    expect(oldNote).not.toBe(oldSent);
  });
});
