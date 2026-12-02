import { createFakeClock } from '@tonnage/mock-api';
import { SAMPLE_WORLD, tokenPairSchema } from '@tonnage/shared';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../src/db/client.ts';
import { notificationOutbox, notifications, pushDevices, users } from '../src/db/schema/index.ts';
import { deliver, queueSync } from '../src/services/notify/deliver.ts';
import { seed } from '../src/db/seed.ts';
import { TEST_NOW, bearerFor, buildTestApp, closeTestApps, type TestApp } from './helpers.ts';

afterEach(closeTestApps);

const T = SAMPLE_WORLD.ids.tenant;
const U = SAMPLE_WORLD.ids.users;
const PL = SAMPLE_WORLD.ids.plants;
const DAY = 24 * 60 * 60 * 1000;
const DEVICE_A = '019a4c00-0000-7000-8000-00000000d00a';

let t: TestApp;
let clock: ReturnType<typeof createFakeClock>;
beforeEach(async () => {
  clock = createFakeClock(TEST_NOW);
  t = await buildTestApp({ clock });
  await t.reset();
  await seed(t.ownerDb, t.clock);
});

const as = (userId: string) => bearerFor(t, T, userId);
const get = async (userId: string, url: string) => t.app.inject({ method: 'GET', url, headers: await as(userId) });
const post = async (userId: string, url: string, payload?: object) =>
  t.app.inject({ method: 'POST', url, headers: await as(userId), ...(payload ? { payload } : {}) });

/** A `truck.assigned` row for a person, aged `ageMs`. */
async function insertRow(userId: string, ageMs: number, n = 0) {
  const id = uuidv7();
  await t.ownerDb.insert(notifications).values({
    id,
    tenantId: T,
    userId,
    kind: 'orders.aged',
    data: { count: 1 + n, days: 10, pendingKg: 1000 },
    deepLink: '/orders?aged=1',
    orderId: null,
    readAt: null,
    createdAt: new Date(t.clock.now() - ageMs),
  });
  return id;
}

describe('deliver (B4 Task 2)', () => {
  it('truck.assigned: the plant supervisor gets an alert row and a sync row, the plant head an alert; the actor nothing', async () => {
    const truckId = uuidv7();
    await withTenant(t.db, T, (tx) =>
      deliver(
        tx,
        { tenantId: T, actorId: U.pooja, now: t.clock.now(), afterCommit: null },
        {
          orderId: null,
          event: { kind: 'truck.assigned', actorId: U.pooja, plantIds: [PL.birchwood] },
          dataFor: () => ({
            truckId,
            orderId: uuidv7(),
            vehicleNo: 'CG 04 AA 1111',
            plannedKg: 10_000,
            partyName: 'Sunrise',
            plantName: 'Birchwood',
          }),
        },
      ),
    );
    const rows = await t.ownerDb.select().from(notifications);
    const byUser = new Map(rows.map((r) => [r.userId, r]));
    expect([...byUser.keys()].sort()).toEqual([U.kavya, U.rohit].sort());
    expect(byUser.get(U.rohit)).toMatchObject({ kind: 'truck.assigned', deepLink: '/tasks' });
    expect(byUser.get(U.kavya)).toMatchObject({ deepLink: `/trucks/${truckId}` });

    const outbox = await t.ownerDb.select().from(notificationOutbox);
    const rohit = outbox.filter((o) => o.userId === U.rohit);
    expect(rohit.map((o) => o.payload).sort((a, b) => String(a.type).localeCompare(String(b.type)))).toEqual([
      { type: 'alert' },
      { type: 'sync', reason: 'tasks' },
    ]);
    expect(rohit.find((o) => o.payload.type === 'alert')?.notificationId).toBe(byUser.get(U.rohit)!.id);
    expect(outbox.filter((o) => o.userId === U.kavya)).toHaveLength(1);
    expect(outbox.every((o) => o.channel === 'push' && o.status === 'pending')).toBe(true);
  });

  it('a payload that breaks the contract is a bug, not a row', async () => {
    await expect(
      withTenant(t.db, T, (tx) =>
        deliver(
          tx,
          { tenantId: T, actorId: U.pooja, now: t.clock.now(), afterCommit: null },
          {
            orderId: null,
            event: { kind: 'orders.aged', actorId: 'system', plantIds: [] },
            dataFor: () => ({ count: -1, days: 10, pendingKg: 1 }),
          },
        ),
      ),
    ).rejects.toThrow();
    expect(await t.ownerDb.select().from(notifications)).toEqual([]);
  });

  it('queueSync adds a sync row for each active supervisor of the plants, nobody else', async () => {
    await withTenant(t.db, T, (tx) =>
      queueSync(tx, { tenantId: T, actorId: U.pooja, now: t.clock.now(), afterCommit: null }, [PL.birchwood], null),
    );
    const outbox = await t.ownerDb.select().from(notificationOutbox);
    expect(outbox.map((o) => o.userId)).toEqual([U.rohit]);
    expect(outbox[0]!.payload).toEqual({ type: 'sync', reason: 'tasks' });
    expect(await t.ownerDb.select().from(notifications)).toEqual([]);
  });

  it('registers the kick after commit once, and only when it wrote an outbox row', async () => {
    const calls: number[] = [];
    const afterCommit = (fn: () => void | Promise<void>) => {
      calls.push(1);
      void fn;
    };
    const c = { tenantId: T, actorId: U.pooja, now: t.clock.now(), afterCommit };
    await withTenant(t.db, T, async (tx) => {
      await queueSync(tx, c, [PL.birchwood], null);
      await queueSync(tx, c, [PL.birchwood], null);
      await queueSync(tx, c, ['019a4c00-0002-7000-8000-0000000000ff'], null);
    });
    expect(calls).toHaveLength(1);
    const none: number[] = [];
    await withTenant(t.db, T, (tx) =>
      queueSync(tx, { ...c, afterCommit: () => void none.push(1) }, ['019a4c00-0002-7000-8000-0000000000ff'], null),
    );
    expect(none).toEqual([]);
  });
});

describe('list and read (B4 Task 2)', () => {
  it('31 rows page 30 + 1, newest first; a 31-day-old row is absent; a bad cursor is 422', async () => {
    for (let i = 0; i < 31; i++) await insertRow(U.rahul, i * 1000, i);
    await insertRow(U.rahul, 31 * DAY);
    const p1 = (await get(U.rahul, '/v1/notifications')).json();
    expect(p1.items).toHaveLength(30);
    expect(p1.nextCursor).not.toBeNull();
    const times = p1.items.map((n: { createdAt: string }) => Date.parse(n.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const p2 = (await get(U.rahul, `/v1/notifications?cursor=${encodeURIComponent(p1.nextCursor)}`)).json();
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    expect(new Set([...p1.items, ...p2.items].map((n: { id: string }) => n.id)).size).toBe(31);

    for (const bad of ['nonsense', 'a|b|c', '2026-11-03T00:00:00.000Z|not-an-id']) {
      const res = await get(U.rahul, `/v1/notifications?cursor=${encodeURIComponent(bad)}`);
      expect(res.statusCode).toBe(422);
      expect(res.json().details[0].path).toEqual(['cursor']);
    }
    expect((await get(U.rahul, '/v1/notifications/unread-count')).json()).toEqual({ count: 31 });
  });

  it('a person sees only their own rows', async () => {
    await insertRow(U.rahul, 0);
    expect((await get(U.pooja, '/v1/notifications')).json().items).toEqual([]);
  });

  it('read sets readAt once and the time does not move; another person’s id is 404; read-all clears the count', async () => {
    const id = await insertRow(U.rahul, 0);
    await insertRow(U.rahul, 1000);
    const first = await post(U.rahul, `/v1/notifications/${id}/read`);
    expect(first.statusCode).toBe(200);
    const at = first.json().readAt;
    expect(at).toBe(new Date(t.clock.now()).toISOString());
    clock.advance(60_000);
    expect((await post(U.rahul, `/v1/notifications/${id}/read`)).json().readAt).toBe(at);
    expect((await get(U.rahul, '/v1/notifications/unread-count')).json()).toEqual({ count: 1 });

    expect((await post(U.kavya, `/v1/notifications/${id}/read`)).statusCode).toBe(404);
    expect((await post(U.rahul, `/v1/notifications/${uuidv7()}/read`)).statusCode).toBe(404);
    expect((await post(U.rahul, '/v1/notifications/not-a-uuid/read')).statusCode).toBe(404);

    expect((await post(U.rahul, '/v1/notifications/read-all')).statusCode).toBe(200);
    expect((await get(U.rahul, '/v1/notifications/unread-count')).json()).toEqual({ count: 0 });
    // Another person's rows are not touched by read-all.
    const other = await insertRow(U.pooja, 0);
    await post(U.rahul, '/v1/notifications/read-all');
    const [row] = await t.ownerDb.select().from(notifications).where(eq(notifications.id, other));
    expect(row!.readAt).toBeNull();
  });
});

describe('push devices (B4 Task 2, Review Focus 5)', () => {
  const register = async (userId: string, deviceId: string, token: string) =>
    post(userId, '/v1/notifications/push-token', { deviceId, token });
  const devices = () => t.ownerDb.select().from(pushDevices);

  it('the same device registered for Rohit, then Rahul: one row, owned by Rahul; the token too', async () => {
    expect((await register(U.rohit, DEVICE_A, 'ExponentPushToken[aaa]')).statusCode).toBe(200);
    expect((await register(U.rahul, DEVICE_A, 'ExponentPushToken[aaa]')).statusCode).toBe(200);
    expect(await devices()).toMatchObject([{ userId: U.rahul, deviceId: DEVICE_A, token: 'ExponentPushToken[aaa]' }]);
    // A new token for the same phone replaces the old; the same token on another phone moves.
    await register(U.rahul, DEVICE_A, 'ExponentPushToken[bbb]');
    expect(await devices()).toMatchObject([{ token: 'ExponentPushToken[bbb]' }]);
    await register(U.pooja, '019a4c00-0000-7000-8000-00000000d00b', 'ExponentPushToken[bbb]');
    expect(await devices()).toMatchObject([{ userId: U.pooja, deviceId: '019a4c00-0000-7000-8000-00000000d00b' }]);
  });

  it('delete removes only the caller’s row for that device, and is idempotent', async () => {
    await register(U.rohit, DEVICE_A, 'ExponentPushToken[aaa]');
    expect((await t.app.inject({ method: 'DELETE', url: `/v1/notifications/push-token/${DEVICE_A}`, headers: await as(U.rahul) })).statusCode).toBe(200);
    expect(await devices()).toHaveLength(1);
    for (let i = 0; i < 2; i++) {
      const res = await t.app.inject({ method: 'DELETE', url: `/v1/notifications/push-token/${DEVICE_A}`, headers: await as(U.rohit) });
      expect(res.json()).toEqual({ deviceId: DEVICE_A });
    }
    expect(await devices()).toEqual([]);
  });

  it('deactivating a user removes their devices', async () => {
    await register(U.rohit, DEVICE_A, 'ExponentPushToken[aaa]');
    await register(U.rohit, '019a4c00-0000-7000-8000-00000000d00b', 'ExponentPushToken[bbb]');
    await register(U.kavya, '019a4c00-0000-7000-8000-00000000d00c', 'ExponentPushToken[ccc]');
    expect((await post(U.rahul, `/v1/users/${U.rohit}/deactivate`)).statusCode).toBe(200);
    expect(await devices()).toMatchObject([{ userId: U.kavya }]);
  });

  it('signing out the session removes that device only; a stale session does not touch the phone’s new owner', async () => {
    const signIn = async (mobile: string) => {
      await t.app.inject({ method: 'POST', url: '/v1/auth/request-code', payload: { mobile } });
      const res = await t.app.inject({ method: 'POST', url: '/v1/auth/verify', payload: { mobile, code: '123456', deviceId: DEVICE_A } });
      expect(res.statusCode).toBe(200);
      return tokenPairSchema.parse(res.json());
    };
    const [rohit] = await t.ownerDb.select().from(users).where(eq(users.id, U.rohit));
    const [rahul] = await t.ownerDb.select().from(users).where(eq(users.id, U.rahul));
    const p1 = await signIn(rohit!.mobile);
    await register(U.rohit, DEVICE_A, 'ExponentPushToken[aaa]');
    const p2 = await signIn(rahul!.mobile);
    await register(U.rahul, DEVICE_A, 'ExponentPushToken[aaa]');
    // Rohit's old session signs out: the phone is Rahul's now.
    await t.app.inject({ method: 'POST', url: '/v1/auth/sign-out', payload: { refreshToken: p1.refreshToken } });
    expect(await devices()).toMatchObject([{ userId: U.rahul }]);
    await t.app.inject({ method: 'POST', url: '/v1/auth/sign-out', payload: { refreshToken: p2.refreshToken } });
    expect(await devices()).toEqual([]);
  });

  it('a revoked session (refresh reuse) drops the person’s devices', async () => {
    await register(U.rohit, DEVICE_A, 'ExponentPushToken[aaa]');
    await withTenant(t.db, T, async (tx) => {
      const { createTokens } = await import('../src/auth/tokens.ts');
      const [rohit] = await t.ownerDb.select({ personId: users.personId }).from(users).where(eq(users.id, U.rohit));
      await createTokens('test-secret-test-secret-test-secret-0123').revokeAllForPerson(tx, rohit!.personId!, t.clock.now());
    });
    expect(await devices()).toEqual([]);
  });

  it('only this tenant’s rows are touched by the unique token', async () => {
    await register(U.rohit, DEVICE_A, 'ExponentPushToken[aaa]');
    const rows = await t.ownerDb
      .select()
      .from(pushDevices)
      .where(and(eq(pushDevices.tenantId, T), eq(pushDevices.deviceId, DEVICE_A)));
    expect(rows).toHaveLength(1);
  });
});
