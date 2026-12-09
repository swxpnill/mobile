import { ERROR_MESSAGES } from '@tonnage/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeClock } from '@tonnage/mock-api';
import { buildTestApp, closeTestApps, TEST_NOW } from './helpers.ts';

afterEach(closeTestApps);

describe('rate limit on /v1/auth/*', () => {
  it('the 11th request in a minute from one address → 429 RATE_LIMITED in the contract shape', async () => {
    const t = await buildTestApp({ env: { RATE_LIMIT: 'on' } });
    await t.reset();
    // Different (unknown) numbers, so no request is refused for any other reason.
    for (let i = 0; i < 10; i++) {
      const res = await t.app.inject({
        method: 'POST',
        url: '/v1/auth/request-code',
        payload: { mobile: `98000000${String(i).padStart(2, '0')}` },
      });
      expect(res.statusCode).toBe(200);
    }
    const res = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/request-code',
      payload: { mobile: '9800000099' },
    });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ code: 'RATE_LIMITED', message: ERROR_MESSAGES.RATE_LIMITED });

    // Only auth is limited.
    const meta = await t.app.inject({ method: 'GET', url: '/v1/meta' });
    expect(meta.statusCode).toBe(200);
  });

  it('is off when RATE_LIMIT=off', async () => {
    const t = await buildTestApp({ env: { RATE_LIMIT: 'off' } });
    await t.reset();
    for (let i = 0; i < 11; i++) {
      const res = await t.app.inject({
        method: 'POST',
        url: '/v1/auth/request-code',
        payload: { mobile: `98000001${String(i).padStart(2, '0')}` },
      });
      expect(res.statusCode).toBe(200);
    }
  });
});

const DEVICE = (n: number) => `019a4c00-00ff-7000-8000-${String(n).padStart(12, '0')}`;
const PASSWORD = 'Quartz-Meadow-482';
const HOUR = 60 * 60_000;

/** One email+password app with rate limiting on (the contract targets run with it off). */
async function limitedApp(env: NodeJS.ProcessEnv = {}) {
  const clock = createFakeClock(TEST_NOW);
  const t = await buildTestApp({ clock, env: { RATE_LIMIT: 'on', ...env } });
  await t.reset();
  const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
    t.app.inject({ method: 'POST', url, payload, headers });
  return { t, clock, post };
}

const seen = (res: { statusCode: number; body: string; headers: Record<string, unknown> }) => ({
  status: res.statusCode,
  body: res.body,
  retryAfter: res.headers['retry-after'] ?? null,
});

describe('per-IP limits on the email routes (RATE_LIMIT=on)', () => {
  it('login: the 51st in an hour from one address is 429 RATE_LIMITED with retry-after', async () => {
    const { post } = await limitedApp();
    for (let i = 0; i < 50; i++) {
      const res = await post('/v1/auth/login', { email: `nobody-${i}@x.example`, password: PASSWORD, deviceId: DEVICE(1) });
      expect(res.statusCode).toBe(401);
    }
    const res = await post('/v1/auth/login', { email: 'nobody-x@x.example', password: PASSWORD, deviceId: DEVICE(1) });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ code: 'RATE_LIMITED', message: ERROR_MESSAGES.RATE_LIMITED });
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('register: the 21st in an hour from one address is 429; forgot has its own 20', async () => {
    const { post } = await limitedApp();
    for (let i = 0; i < 20; i++) {
      const res = await post('/v1/auth/register', {
        name: 'Asha Verma',
        email: `reg-${i}@x.example`,
        mobile: '9800000001',
        password: PASSWORD,
        deviceId: DEVICE(100 + i),
      });
      expect(res.statusCode).toBe(201);
    }
    const res = await post('/v1/auth/register', {
      name: 'Asha Verma',
      email: 'reg-x@x.example',
      mobile: '9800000001',
      password: PASSWORD,
      deviceId: DEVICE(200),
    });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'RATE_LIMITED' });
    // A route's limit is its own.
    expect((await post('/v1/auth/password/forgot', { email: 'reg-0@x.example', deviceId: DEVICE(300) })).statusCode).toBe(202);
  });

  it('behind 1 trusted hop the key is the address the proxy saw, and a forged left-most X-Forwarded-For changes nothing', async () => {
    const { post } = await limitedApp({ TRUST_PROXY: '1' });
    // The proxy appends the client it saw (the right-most entry); anything left of it is the client's own claim.
    const via = (claimed: string, seenByProxy: string) => ({ 'x-forwarded-for': `${claimed}, ${seenByProxy}` });
    for (let i = 0; i < 20; i++) {
      const res = await post('/v1/auth/password/forgot', { email: `f-${i}@x.example`, deviceId: DEVICE(400 + i) }, via(`10.0.0.${i}`, '203.0.113.7'));
      expect(res.statusCode).toBe(202);
    }
    // A new forged claim each time: still the same client, still limited.
    const forged = await post('/v1/auth/password/forgot', { email: 'f-x@x.example', deviceId: DEVICE(500) }, via('10.9.9.9', '203.0.113.7'));
    expect(forged.statusCode).toBe(429);
    // Another client the proxy saw has its own budget.
    expect((await post('/v1/auth/password/forgot', { email: 'f-y@x.example', deviceId: DEVICE(501) }, via('10.0.0.1', '203.0.113.8'))).statusCode).toBe(202);
  });

  it('with TRUST_PROXY=off X-Forwarded-For is ignored: the socket address is the key', async () => {
    const { post } = await limitedApp({ TRUST_PROXY: 'off' });
    for (let i = 0; i < 20; i++) {
      const res = await post('/v1/auth/password/forgot', { email: `g-${i}@x.example`, deviceId: DEVICE(600 + i) }, { 'x-forwarded-for': `198.51.100.${i}` });
      expect(res.statusCode).toBe(202);
    }
    const res = await post('/v1/auth/password/forgot', { email: 'g-x@x.example', deviceId: DEVICE(700) }, { 'x-forwarded-for': '198.51.100.99' });
    expect(res.statusCode).toBe(429);
  });
});

describe('per-email and per-phone send limits (RATE_LIMIT=on)', () => {
  it('register: the 4th in an hour for one email is 429, the same for a verified account and a new email', async () => {
    const { clock, post } = await limitedApp({ TRUST_PROXY: '1' });
    // A verified account, then an hour later (its own sends no longer count).
    const known = 'known@x.example';
    const body = (email: string, d: number) => ({ name: 'Asha Verma', email, mobile: '9800000001', password: PASSWORD, deviceId: DEVICE(d) });
    expect((await post('/v1/auth/register', body(known, 1))).statusCode).toBe(201);
    expect((await post('/v1/auth/verify-email', { email: known, code: '123456', deviceId: DEVICE(1) })).statusCode).toBe(200);
    clock.advance(HOUR);

    const sequence = async (email: string, firstDevice: number) => {
      const out = [];
      // Another client each time (the address one trusted proxy reports), so the per-IP limit never answers.
      for (let i = 0; i < 4; i++) {
        out.push(seen(await post('/v1/auth/register', body(email, firstDevice + i), { 'x-forwarded-for': `198.51.100.${firstDevice + i}` })));
      }
      return out;
    };
    const verified = await sequence(known, 10);
    const fresh = await sequence('fresh@x.example', 20);
    expect(verified.map((r) => r.status)).toEqual([201, 201, 201, 429]);
    expect(fresh).toEqual(verified);
    expect(JSON.parse(verified[3]!.body)).toMatchObject({ code: 'RATE_LIMITED' });
    expect(verified[3]!.retryAfter).toBe('3600');
  });

  it('forgot: the 4th send in an hour for one email is 429, for a real account and an unknown email alike', async () => {
    const { clock, post } = await limitedApp({ TRUST_PROXY: '1' });
    const known = 'known@x.example';
    await post('/v1/auth/register', { name: 'Asha Verma', email: known, mobile: '9800000001', password: PASSWORD, deviceId: DEVICE(1) });
    await post('/v1/auth/verify-email', { email: known, code: '123456', deviceId: DEVICE(1) });
    const sequence = async (email: string, firstDevice: number) => {
      const out = [];
      for (let i = 0; i < 4; i++) {
        out.push(seen(await post('/v1/auth/password/forgot', { email, deviceId: DEVICE(firstDevice + i) })));
        clock.advance(30_000); // past the resend window, so each one would send
      }
      return out;
    };
    const real = await sequence(known, 10);
    const unknown = await sequence('nobody@x.example', 20);
    expect(real.map((r) => r.status)).toEqual([202, 202, 202, 429]);
    expect(unknown).toEqual(real);
  });

  it('forgot: one phone may ask for 10 emails an hour; the 11th is 429', async () => {
    const { post } = await limitedApp({ TRUST_PROXY: '1' });
    for (let i = 0; i < 10; i++) {
      expect((await post('/v1/auth/password/forgot', { email: `p-${i}@x.example`, deviceId: DEVICE(7) })).statusCode).toBe(202);
    }
    const res = await post('/v1/auth/password/forgot', { email: 'p-x@x.example', deviceId: DEVICE(7) });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('are off with RATE_LIMIT=off (the contract targets): a 4th register of one email is 201', async () => {
    const t = await buildTestApp({ env: { RATE_LIMIT: 'off' } });
    await t.reset();
    for (let i = 0; i < 4; i++) {
      const res = await t.app.inject({
        method: 'POST',
        url: '/v1/auth/register',
        payload: { name: 'Asha Verma', email: 'same@x.example', mobile: '9800000001', password: PASSWORD, deviceId: DEVICE(i) },
      });
      expect(res.statusCode).toBe(201);
    }
  });
});
