import { createFakeClock } from '@tonnage/mock-api';
import { type Notification, SAMPLE_WORLD, istDateOf } from '@tonnage/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seed } from '../src/db/seed.ts';
import * as digest from '../src/services/notify/digest.ts';
import { TEST_NOW, bearerFor, buildTestApp, closeTestApps, type TestApp } from './helpers.ts';
import { waitForLockWaiters, withLockHolder } from './support/lockWait.ts';
import { createMasters, krmOrder } from './support/masters.ts';
import { apiSide } from './support/parity.ts';

afterEach(() => {
  vi.restoreAllMocks();
  return closeTestApps();
});

/** B4 Task 4: the aged-orders digest (Ruling 6, F5 Ruling 6). */

const T = SAMPLE_WORLD.ids.tenant;
const U = SAMPLE_WORLD.ids.users;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let t: TestApp;
let clock: ReturnType<typeof createFakeClock>;

beforeEach(async () => {
  clock = createFakeClock(TEST_NOW);
  t = await buildTestApp({ clock });
  await t.reset();
  await seed(t.ownerDb, clock);
});

/** Moves the clock to hh:mm IST, `days` after TEST_NOW's IST day. */
function toIst(days: number, hh: number, mm: number): void {
  const [y, m, d] = istDateOf(TEST_NOW).split('-').map(Number) as [number, number, number];
  const target = Date.UTC(y, m - 1, d + days, hh, mm) - 330 * MINUTE;
  clock.advance(target - clock.now());
}

async function bookOrder(): Promise<void> {
  const headers = await bearerFor(t, T, U.rajesh);
  const side = apiSide(t, () => headers);
  const res = await side.call('POST', '/v1/orders', { body: krmOrder(await createMasters(side)) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

async function aged(userId: string): Promise<Notification[]> {
  const res = await t.app.inject({ method: 'GET', url: '/v1/notifications', headers: await bearerFor(t, T, userId) });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { items: Notification[] }).items.filter((n) => n.kind === 'orders.aged');
}

const digestRows = async () =>
  (await t.ownerDb.$client.query(`select user_id from notifications where kind = 'orders.aged' order by user_id`)).rows.map(
    (r: { user_id: string }) => r.user_id,
  );

describe('the aged-orders digest (B4 Task 4)', () => {
  it('none at 08:59 IST; one at 09:00 for owner and city staff only; still one three hours later', async () => {
    await bookOrder();
    toIst(12, 8, 59);
    expect(await aged(U.rajesh)).toEqual([]);

    clock.advance(MINUTE);
    const mine = await aged(U.rajesh);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.data).toMatchObject({ count: 1, days: 10 });
    expect(mine[0]!.deepLink).toBe('/orders?aged=1');
    expect(await aged(U.priya)).toHaveLength(1);
    expect(await aged(U.kiran)).toEqual([]);
    expect(await digestRows()).toEqual([U.rajesh, U.priya, U.amit].sort());

    clock.advance(3 * 60 * MINUTE);
    expect(await aged(U.rajesh)).toHaveLength(1);
    expect(await digestRows()).toHaveLength(3);
  });

  it('no aged order: the day is claimed and nothing is written', async () => {
    toIst(1, 9, 30);
    expect(await aged(U.rajesh)).toEqual([]);
    const claims = await t.ownerDb.$client.query(`select tenant_id, ist_date::text as day from digest_runs`);
    expect(claims.rows).toEqual([{ tenant_id: T, day: istDateOf(clock.now()) }]);
    expect(await digestRows()).toEqual([]);
  });

  it('runDailyDigest is false before 09:00 and on a day already claimed', async () => {
    await bookOrder();
    toIst(12, 8, 0);
    expect(await digest.maybeRunDigest(t.db, T, clock.now())).toBe(false);
    toIst(12, 9, 0);
    expect(await digest.maybeRunDigest(t.db, T, clock.now())).toBe(true);
    expect(await digest.maybeRunDigest(t.db, T, clock.now() + DAY / 4)).toBe(false);
    expect(await digestRows()).toHaveLength(3);
  });

  it('Review Focus 4: two triggers at once at 09:05 make one digest', async () => {
    await bookOrder();
    toIst(12, 9, 5);
    const day = istDateOf(clock.now());
    await withLockHolder(t.ownerDb, async (holder, track) => {
      await holder.query(`insert into digest_runs (tenant_id, ist_date, created_at) values ($1, $2, now())`, [T, day]);
      const a = track(digest.maybeRunDigest(t.db, T, clock.now()));
      const b = track(digest.maybeRunDigest(t.db, T, clock.now()));
      await waitForLockWaiters(t.ownerDb, 2);
      await holder.query('rollback');
      expect([await a, await b].sort()).toEqual([false, true]);
    });
    expect(await digestRows()).toHaveLength(3);
  });

  it('a digest failure does not fail the request', async () => {
    await bookOrder();
    toIst(12, 9, 0);
    const spy = vi.spyOn(digest, 'maybeRunDigest').mockRejectedValue(new Error('digest down'));
    const res = await t.app.inject({ method: 'GET', url: '/v1/notifications', headers: await bearerFor(t, T, U.rajesh) });
    expect(res.statusCode, res.body).toBe(200);
    expect(spy).toHaveBeenCalled();
    expect(await digestRows()).toEqual([]);
  });
});
