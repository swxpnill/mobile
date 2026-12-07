import { ERROR_MESSAGES, tokenPairSchema } from '@tonnage/shared';
import { createFakeClock } from '@tonnage/mock-api';
import { eq, isNotNull, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { otpChallenges, people, refreshTokens } from '../src/db/schema/index.ts';
import { v7 as uuidv7 } from 'uuid';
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

const RAJESH = '+919826100012';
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
  tenantId = await ownerInsertTenant(t.ownerDb, 'Agrawal Group');
  ownerId = await ownerInsertUser(t.ownerDb, tenantId, { mobile: RAJESH, name: 'Rajesh Agrawal' });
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
    await post('request-code', { mobile: RAJESH });
    const p1 = tokenPairSchema.parse(
      (await post('verify', { mobile: RAJESH, code: '123456', deviceId: DEVICE })).json(),
    );

    const [a, b] = await raceBehindRowLock(
      'select 1 from refresh_tokens where person_id = (select id from people where mobile = $1) for update',
      [RAJESH],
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

  it('Review Focus 3: five wrong codes in parallel → locked; 123456 then 429 OTP_LOCKED', async () => {
    await post('request-code', { mobile: RAJESH });
    const wrong = await raceBehindRowLock(
      'select 1 from otp_challenges where mobile = $1 for update',
      [RAJESH],
      () => Array.from({ length: 5 }, () => post('verify', { mobile: RAJESH, code: '000000', deviceId: DEVICE })),
    );
    const codes = wrong.map((r) => `${r.statusCode} ${r.json<{ code: string }>().code}`).sort();
    expect(codes).toEqual([
      '401 OTP_INVALID',
      '401 OTP_INVALID',
      '401 OTP_INVALID',
      '401 OTP_INVALID',
      '429 OTP_LOCKED',
    ]);
    const [row] = await t.ownerDb.select().from(otpChallenges).where(eq(otpChallenges.mobile, RAJESH));
    expect(row?.failures).toBe(5);
    expect(row?.lockedUntil).not.toBeNull();

    const right = await post('verify', { mobile: RAJESH, code: '123456', deviceId: DEVICE });
    expect(right.statusCode).toBe(429);
    expect(right.json()).toEqual({ code: 'OTP_LOCKED', message: ERROR_MESSAGES.OTP_LOCKED });
  });

  it('revoke-all (deactivating the last business) cannot miss a token another phone is rotating', async () => {
    const PRIYA = '+919826100013';
    const priyaId = await ownerInsertUser(t.ownerDb, tenantId, { mobile: PRIYA, name: 'Priya Sharma', role: 'city_staff' });
    const signInOn = async (deviceId: string) => {
      expect((await post('request-code', { mobile: PRIYA, deviceId })).statusCode).toBe(200);
      const res = await post('verify', { mobile: PRIYA, code: '123456', deviceId });
      return tokenPairSchema.parse(res.json());
    };
    await signInOn(DEVICE);
    clock.advance(31_000);
    const tablet = await signInOn(DEVICE_B);
    const owner = await bearerFor(t, tenantId, ownerId);

    // Stage 1: the tablet's rotation waits on Priya's person row. Stage 2: her deactivation (her only
    // business, so every refresh token of hers goes) queues on the same row.
    const [rotation, deactivate] = await raceBehindRowLock(
      'select 1 from people where mobile = $1 for update',
      [PRIYA],
      () => [post('refresh', { refreshToken: tablet.refreshToken, deviceId: DEVICE_B, tenantId })],
      () => [t.app.inject({ method: 'POST', url: `/v1/users/${priyaId}/deactivate`, headers: owner })],
    );
    expect(deactivate?.statusCode).toBe(200);
    expect([200, 401]).toContain(rotation?.statusCode);
    expect(await t.ownerDb.select().from(refreshTokens).where(isNull(refreshTokens.revokedAt))).toEqual([]);
  });

  it('two verifies of one new number at once → one 200, one 401, one person', async () => {
    const NEW = '+919899900001';
    expect((await post('request-code', { mobile: NEW })).statusCode).toBe(200);
    const results = await Promise.all([
      post('verify', { mobile: NEW, code: '123456', deviceId: DEVICE }),
      post('verify', { mobile: NEW, code: '123456', deviceId: DEVICE_B }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
    expect(await t.ownerDb.select().from(people).where(eq(people.mobile, NEW))).toHaveLength(1);
  });

  it('the person row is created once even when two transactions ensure it at the same moment', async () => {
    const NEW = '+919899900002';
    const ensure = (id: string) =>
      t.db.$client.query<{ id: string }>('select id from auth_ensure_person($1, $2, $3)', [id, NEW, new Date(TEST_NOW)]);
    const [a, b] = await Promise.all([ensure(uuidv7()), ensure(uuidv7())]);
    expect(a.rows[0]?.id).toBeDefined();
    expect(a.rows[0]?.id).toBe(b.rows[0]?.id);
    expect(await t.ownerDb.select().from(people).where(eq(people.mobile, NEW))).toHaveLength(1);
  });
});
