import { createFakeClock } from '@tonnage/mock-api';
import { tokenPairSchema, verifyResponseSchema } from '@tonnage/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { ACCESS_TTL_MS, REFRESH_GRACE_MS, createTokens } from '../src/auth/tokens.ts';
import { createOtpHasher, createSuccessorBox } from '../src/auth/crypto.ts';
import { refreshTokens } from '../src/db/schema/index.ts';
import {
  TEST_NOW,
  buildTestApp,
  closeTestApps,
  ownerInsertTenant,
  ownerInsertUser,
  type TestApp,
} from './helpers.ts';

afterEach(closeTestApps);

const SECRET = 'test-secret-test-secret-test-secret-0123';
const PERSON = '019a4c00-0000-7000-8000-0000000000c1';
const USER = {
  id: '019a4c00-0000-7000-8000-0000000000a1',
  tenantId: '019a4c00-0000-7000-8000-0000000000b1',
  personId: PERSON,
};
const DEVICE = '019a4c00-0000-7000-8000-00000000d001';
const tokens = createTokens(SECRET);

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('access tokens (fake clock)', () => {
  it('access token is valid at 15 min − 1 ms and rejected at 15 min', async () => {
    const { token, expiresAt } = await tokens.issueTenantAccess(USER, DEVICE, TEST_NOW);
    expect(expiresAt).toBe(new Date(TEST_NOW + ACCESS_TTL_MS).toISOString());
    expect(await tokens.verifyAccess(token, TEST_NOW + ACCESS_TTL_MS - 1)).toEqual({
      kind: 'tenant',
      userId: USER.id,
      tenantId: USER.tenantId,
      personId: PERSON,
      deviceId: DEVICE,
      scope: 'full',
    });
    expect(await tokens.verifyAccess(token, TEST_NOW + ACCESS_TTL_MS)).toBeNull();
  });

  it('never outlives the expiry it reports, when issued between whole seconds', async () => {
    const now = TEST_NOW + 750;
    const { token, expiresAt } = await tokens.issueTenantAccess(USER, DEVICE, now);
    const reported = Date.parse(expiresAt);
    expect(reported).toBeLessThanOrEqual(now + ACCESS_TTL_MS);
    expect(await tokens.verifyAccess(token, reported - 1)).not.toBeNull();
    expect(await tokens.verifyAccess(token, reported)).toBeNull();
  });

  it('a tenant token carries sub, tid, pid, did, iat and exp', async () => {
    const { token } = await tokens.issueTenantAccess(USER, DEVICE, TEST_NOW);
    const [header, payload] = token.split('.');
    expect(JSON.parse(Buffer.from(header ?? '', 'base64url').toString())).toMatchObject({ alg: 'HS256' });
    expect(JSON.parse(Buffer.from(payload ?? '', 'base64url').toString())).toEqual({
      sub: USER.id,
      tid: USER.tenantId,
      pid: PERSON,
      did: DEVICE,
      iat: TEST_NOW / 1000,
      exp: (TEST_NOW + ACCESS_TTL_MS) / 1000,
    });
  });

  it('a person token carries pid and did but no tid, and verifies as a person', async () => {
    const { token, expiresAt } = await tokens.issuePersonAccess(PERSON, DEVICE, TEST_NOW);
    expect(expiresAt).toBe(new Date(TEST_NOW + ACCESS_TTL_MS).toISOString());
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
    expect(payload).toEqual({
      sub: PERSON,
      pid: PERSON,
      did: DEVICE,
      iat: TEST_NOW / 1000,
      exp: (TEST_NOW + ACCESS_TTL_MS) / 1000,
    });
    expect(await tokens.verifyAccess(token, TEST_NOW + 1)).toEqual({ kind: 'person', personId: PERSON, deviceId: DEVICE });
  });

  it('a token signed with another secret, alg none, or tampered payload → null', async () => {
    const now = TEST_NOW + 1000;
    const other = await createTokens('another-secret-another-secret-another-1').issueTenantAccess(USER, DEVICE, TEST_NOW);
    expect(await tokens.verifyAccess(other.token, now)).toBeNull();

    const claims = { sub: USER.id, tid: USER.tenantId, pid: PERSON, did: DEVICE, iat: TEST_NOW / 1000, exp: TEST_NOW / 1000 + 900 };
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`;
    expect(await tokens.verifyAccess(none, now)).toBeNull();

    const hs512 = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS512' })
      .sign(new TextEncoder().encode(SECRET.repeat(2)));
    expect(await tokens.verifyAccess(hs512, now)).toBeNull();

    const { token } = await tokens.issueTenantAccess(USER, DEVICE, TEST_NOW);
    const [h, , sig] = token.split('.');
    const tampered = `${h}.${b64({ ...claims, tid: '019a4c00-0000-7000-8000-0000000000b2' })}.${sig}`;
    expect(await tokens.verifyAccess(tampered, now)).toBeNull();

    expect(await tokens.verifyAccess('not-a-jwt', now)).toBeNull();
  });

  it('a validly signed token missing a claim → null', async () => {
    const partial = await new SignJWT({ sub: USER.id, tid: USER.tenantId, did: DEVICE })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt(TEST_NOW / 1000)
      .setExpirationTime(TEST_NOW / 1000 + 900)
      .sign(new TextEncoder().encode(SECRET));
    expect(await tokens.verifyAccess(partial, TEST_NOW + 1000)).toBeNull();
  });
});

describe('sealed successor pair', () => {
  const pair = { accessToken: 'a.b.c', refreshToken: 'rt_xyz', accessExpiresAt: '2026-11-03T04:45:00.000Z', tenantId: null };

  it('round-trips, with a fresh IV each time, and refuses another key or a flipped bit', () => {
    const box = createSuccessorBox(SECRET);
    const a = box.sealSuccessor(pair);
    const b = box.sealSuccessor(pair);
    expect(a.equals(b)).toBe(false);
    expect(a.includes(Buffer.from('rt_xyz'))).toBe(false);
    expect(box.openSuccessor(a)).toEqual(pair);

    expect(() => createSuccessorBox('another-secret-another-secret-another-1').openSuccessor(a)).toThrow();
    const flipped = Buffer.from(a);
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 1;
    expect(() => box.openSuccessor(flipped)).toThrow();
  });
});

describe('OTP code hash', () => {
  it('is an HMAC bound to the number and the key, checked in constant time', () => {
    const hasher = createOtpHasher(SECRET);
    const h = hasher.hashCode('+919100000012', '123456');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hasher.codeMatches(h, '+919100000012', '123456')).toBe(true);
    expect(hasher.codeMatches(h, '+919100000012', '123457')).toBe(false);
    expect(hasher.codeMatches(h, '+919100000013', '123456')).toBe(false);
    expect(createOtpHasher('another-secret-another-secret-another-1').hashCode('+919100000012', '123456')).not.toBe(h);
    expect(hasher.codeMatches('not-hex', '+919100000012', '123456')).toBe(false);
  });
});

describe('person tokens and refresh (database)', () => {
  const RAHUL = '+919100000012';
  const PHONE = '019a4c00-0000-7000-8000-00000000d011';
  const TABLET = '019a4c00-0000-7000-8000-00000000d012';
  let t: TestApp;
  let clock: ReturnType<typeof createFakeClock>;

  async function world() {
    clock = createFakeClock(TEST_NOW);
    t = await buildTestApp({ clock });
    await t.reset();
    const a = await ownerInsertTenant(t.ownerDb, 'Acme Group');
    const b = await ownerInsertTenant(t.ownerDb, 'Kumar Steels');
    const inA = await ownerInsertUser(t.ownerDb, a, { mobile: RAHUL, name: 'Rahul Mehta' });
    const inB = await ownerInsertUser(t.ownerDb, b, { mobile: RAHUL, name: 'Rahul Mehta', role: 'city_staff' });
    return { a, b, inA, inB };
  }
  const post = (path: string, payload: object) => t.app.inject({ method: 'POST', url: `/v1/auth/${path}`, payload });
  async function signInOn(deviceId: string) {
    expect((await post('request-code', { mobile: RAHUL, deviceId })).statusCode).toBe(200);
    const res = await post('verify', { mobile: RAHUL, code: '123456', deviceId });
    expect(res.statusCode).toBe(200);
    return verifyResponseSchema.parse(res.json());
  }
  const me = (accessToken: string) =>
    t.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${accessToken}` } });

  it('a person token is refused by a tenant route (401); a refresh into a business gives one that works', async () => {
    const w = await world();
    const v = await signInOn(PHONE);
    expect(v.tenantId).toBeNull();
    expect(v.session.tenants.map((m) => m.tenantId).sort()).toEqual([w.a, w.b].sort());
    expect((await me(v.accessToken)).statusCode).toBe(401);

    const res = await post('refresh', { refreshToken: v.refreshToken, deviceId: PHONE, tenantId: w.b });
    expect(res.statusCode).toBe(200);
    const pair = tokenPairSchema.parse(res.json());
    expect(pair.tenantId).toBe(w.b);
    const who = await me(pair.accessToken);
    expect(who.statusCode).toBe(200);
    expect(who.json()).toMatchObject({ id: w.inB, role: 'city_staff' });
  });

  it('refresh into a business the person left (deactivated) or never had → tenantId null, still a person pair', async () => {
    const w = await world();
    const v = await signInOn(PHONE);
    await t.ownerDb.$client.query('update users set active = false where id = $1', [w.inB]);
    const left = tokenPairSchema.parse(
      (await post('refresh', { refreshToken: v.refreshToken, deviceId: PHONE, tenantId: w.b })).json(),
    );
    expect(left.tenantId).toBeNull();
    expect((await me(left.accessToken)).statusCode).toBe(401);

    const stranger = await ownerInsertTenant(t.ownerDb, 'Someone Else');
    const none = await post('refresh', { refreshToken: left.refreshToken, deviceId: PHONE, tenantId: stranger });
    expect(none.statusCode).toBe(200);
    expect(tokenPairSchema.parse(none.json()).tenantId).toBeNull();
  });

  it('reuse after grace revokes only that phone; the tablet still rotates', async () => {
    await world();
    const phone = await signInOn(PHONE);
    clock.advance(30_000); // past the resend wait for the second code
    const tablet = await signInOn(TABLET);
    expect((await post('refresh', { refreshToken: phone.refreshToken, deviceId: PHONE })).statusCode).toBe(200);
    clock.advance(REFRESH_GRACE_MS);
    const reuse = await post('refresh', { refreshToken: phone.refreshToken, deviceId: PHONE });
    expect(reuse.statusCode).toBe(401);

    const live = await t.ownerDb.select().from(refreshTokens).where(isNull(refreshTokens.revokedAt));
    expect(live.map((r) => r.deviceId)).toEqual([TABLET]);
    const rotated = await post('refresh', { refreshToken: tablet.refreshToken, deviceId: TABLET });
    expect(rotated.statusCode).toBe(200);
    expect(
      await t.ownerDb
        .select()
        .from(refreshTokens)
        .where(and(eq(refreshTokens.deviceId, PHONE), isNull(refreshTokens.revokedAt))),
    ).toEqual([]);
  });
});
