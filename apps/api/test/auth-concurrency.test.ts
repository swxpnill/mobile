import { tokenPairSchema } from '@tonnage/shared';
import { createFakeClock } from '@tonnage/mock-api';
import { isNotNull, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { refreshTokens } from '../src/db/schema/index.ts';
import {
  TEST_NOW,
  bearerFor,
  buildTestApp,
  closeTestApps,
  ownerInsertTenant,
  ownerInsertUser,
  type TestApp,
} from './helpers.ts';
import { waitForLockWaiters, withLockHolder } from './support/lockWait.ts';

afterEach(closeTestApps);

const RAHUL = '+919100000012';
const RAHUL_EMAIL = 'rahul.mehta@acme.example';
const PASSWORD = 'steel-raipur-26';
const DEVICE = '019a4c00-0000-7000-8000-00000000d001';
const DEVICE_B = '019a4c00-0000-7000-8000-00000000d002';

let t: TestApp;
let clock: ReturnType<typeof createFakeClock>;
let tenantId: string;
let ownerId: string;

beforeEach(async () => {
  // A real pool (default size 10), requests in flight together: the database decides the order.
  clock = createFakeClock(TEST_NOW);
  t = await buildTestApp({ clock });
  await t.reset();
  tenantId = await ownerInsertTenant(t.ownerDb, 'Acme Group');
  ownerId = await ownerInsertUser(t.ownerDb, tenantId, { mobile: RAHUL, name: 'Rahul Mehta', email: RAHUL_EMAIL, password: PASSWORD });
});

const post = (path: string, payload: object) =>
  t.app.inject({ method: 'POST', url: `/v1/auth/${path}`, payload });

/**
 * Makes the race deterministic: the test holds a row lock (owner connection) and sends the requests
 * in stages, waiting after each stage until all requests sent so far are blocked on a lock; then it
 * lets go. Every request is in flight, in the stated order, whatever the pool or the scheduler does.
 */
async function raceBehindRowLock<T>(
  lockSql: string,
  params: unknown[],
  ...stages: (() => Promise<T>[])[]
): Promise<T[]> {
  return withLockHolder(t.ownerDb, async (holder, track) => {
    const locked = await holder.query(lockSql, params);
    expect(locked.rowCount).toBe(1);
    const inFlight: Promise<T>[] = [];
    for (const stage of stages) {
      inFlight.push(...stage().map(track));
      await waitForLockWaiters(t.ownerDb, inFlight.length);
    }
    await holder.query('commit');
    return Promise.all(inFlight);
  });
}

describe('auth under concurrency', () => {
  it('Review Focus 1: two concurrent refreshes of one token → both 200 with the identical pair; no tokens revoked', async () => {
    const p1 = tokenPairSchema.parse(
      (await post('login', { email: RAHUL_EMAIL, password: PASSWORD, deviceId: DEVICE })).json(),
    );

    const [a, b] = await raceBehindRowLock(
      'select 1 from refresh_tokens where person_id = (select id from people where email = $1) for update',
      [RAHUL_EMAIL],
      () => [
        post('refresh', { refreshToken: p1.refreshToken, deviceId: DEVICE }),
        post('refresh', { refreshToken: p1.refreshToken, deviceId: DEVICE }),
      ],
    );
    if (!a || !b) throw new Error('two responses expected');
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(a.json()).toEqual(b.json());
    expect(tokenPairSchema.parse(a.json()).refreshToken).not.toBe(p1.refreshToken);

    expect(await t.ownerDb.select().from(refreshTokens).where(isNotNull(refreshTokens.revokedAt))).toEqual([]);
    expect(await t.ownerDb.select().from(refreshTokens)).toHaveLength(2); // one rotation, not two
  });

  it('revoke-all (deactivating the last business) cannot miss a token another phone is rotating', async () => {
    const POOJA = '+919100000013';
    const POOJA_EMAIL = 'pooja.kapoor@acme.example';
    const poojaId = await ownerInsertUser(t.ownerDb, tenantId, {
      mobile: POOJA,
      name: 'Pooja Kapoor',
      role: 'city_staff',
      email: POOJA_EMAIL,
      password: PASSWORD,
    });
    const signInOn = async (deviceId: string) => {
      const res = await post('login', { email: POOJA_EMAIL, password: PASSWORD, deviceId });
      expect(res.statusCode).toBe(200);
      return tokenPairSchema.parse(res.json());
    };
    await signInOn(DEVICE);
    clock.advance(31_000);
    const tablet = await signInOn(DEVICE_B);
    const owner = await bearerFor(t, tenantId, ownerId);

    // Stage 1: the tablet's rotation waits on Pooja's person row. Stage 2: her deactivation (her only
    // business, so every refresh token of hers goes) queues on the same row.
    const [rotation, deactivate] = await raceBehindRowLock(
      'select 1 from people where email = $1 for update',
      [POOJA_EMAIL],
      () => [post('refresh', { refreshToken: tablet.refreshToken, deviceId: DEVICE_B, tenantId })],
      () => [t.app.inject({ method: 'POST', url: `/v1/users/${poojaId}/deactivate`, headers: owner })],
    );
    expect(deactivate?.statusCode).toBe(200);
    expect([200, 401]).toContain(rotation?.statusCode);
    expect(await t.ownerDb.select().from(refreshTokens).where(isNull(refreshTokens.revokedAt))).toEqual([]);
  });
});
