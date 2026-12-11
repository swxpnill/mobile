import { createFakeClock } from '@tonnage/mock-api';
import { tokenPairSchema, type TokenPair } from '@tonnage/shared';
import { eq } from 'drizzle-orm';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { people, personDevices, refreshTokens, users } from '../src/db/schema/index.ts';
import {
  TEST_NOW,
  buildTestApp,
  closeTestApps,
  ownerInsertTenant,
  ownerInsertUser,
  type TestApp,
} from './helpers.ts';

afterEach(closeTestApps);

const RAHUL = '+919100000012';
const EMAIL = 'rahul.mehta@acme.example';
const PASSWORD = 'steel-raipur-26';
const DEVICE = '019a4c00-0000-7000-8000-00000000d001';

async function seed(t: TestApp) {
  await t.reset();
  const tenantId = await ownerInsertTenant(t.ownerDb, 'Acme Group');
  const userId = await ownerInsertUser(t.ownerDb, tenantId, {
    mobile: RAHUL,
    name: 'Rahul Mehta',
    email: EMAIL,
    password: PASSWORD,
  });
  return { tenantId, userId };
}

const post = (t: TestApp, path: string, payload: object) =>
  t.app.inject({ method: 'POST', url: `/v1/auth/${path}`, payload });

async function signIn(t: TestApp, password = PASSWORD): Promise<TokenPair> {
  const res = await post(t, 'login', { email: EMAIL, password, deviceId: DEVICE });
  expect(res.statusCode).toBe(200);
  return tokenPairSchema.parse(res.json());
}

describe('auth: database behaviour', () => {
  let t: TestApp;
  let ids: { tenantId: string; userId: string };

  beforeEach(async () => {
    t = await buildTestApp({ clock: createFakeClock(TEST_NOW) });
    ids = await seed(t);
  });

  it('refresh tokens are stored hashed, never in plaintext', async () => {
    const p1 = await signIn(t);
    const refreshed = await post(t, 'refresh', { refreshToken: p1.refreshToken, deviceId: DEVICE });
    expect(refreshed.statusCode).toBe(200);
    const p2 = tokenPairSchema.parse(refreshed.json());

    const tokenRows = await t.ownerDb.select().from(refreshTokens);
    expect(tokenRows).toHaveLength(2);
    const dump = JSON.stringify(tokenRows);
    // The sealed successor is bytes; search those raw.
    const sealed = Buffer.concat(tokenRows.flatMap((r) => (r.successorEnc ? [r.successorEnc] : [])));
    expect(sealed.length).toBeGreaterThan(0);
    for (const secret of [p1.refreshToken, p2.refreshToken, p2.accessToken]) {
      expect(dump).not.toContain(secret);
      expect(sealed.includes(Buffer.from(secret))).toBe(false);
    }
    for (const r of tokenRows) expect(r.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a refresh reuse after the grace window commits its revocation even though the response is 401', async () => {
    const clock = createFakeClock(TEST_NOW);
    const t2 = await buildTestApp({ clock });
    await seed(t2);
    const p1 = await signIn(t2);
    await post(t2, 'refresh', { refreshToken: p1.refreshToken, deviceId: DEVICE });
    clock.advance(30_000);
    const reuse = await post(t2, 'refresh', { refreshToken: p1.refreshToken, deviceId: DEVICE });
    expect(reuse.statusCode).toBe(401);
    const rows = await t2.ownerDb.select().from(refreshTokens);
    expect(rows.every((r) => r.revokedAt?.getTime() === TEST_NOW + 30_000)).toBe(true);
    expect(rows.every((r) => r.successorEnc === null)).toBe(true);
  });

  it('login records the phone; a second login reuses it; sign-out revokes only that session', async () => {
    const p1 = await signIn(t);
    const [person] = await t.ownerDb.select().from(people);
    expect(person).toMatchObject({ mobile: RAHUL, email: EMAIL });
    const [user] = await t.ownerDb.select().from(users).where(eq(users.id, ids.userId));
    expect(user?.personId).toBe(person?.id);
    expect(await t.ownerDb.select().from(personDevices)).toEqual([
      expect.objectContaining({ id: DEVICE, personId: person?.id, lastSeenAt: new Date(TEST_NOW), revokedAt: null }),
    ]);
    const [token] = await t.ownerDb.select().from(refreshTokens);
    expect(token).toMatchObject({ personId: person?.id, deviceId: DEVICE });

    const clock = t.clock as ReturnType<typeof createFakeClock>;
    clock.advance(31_000);
    const p2 = await signIn(t);
    expect(await t.ownerDb.select().from(people)).toHaveLength(1);
    const phones = await t.ownerDb.select().from(personDevices);
    expect(phones).toHaveLength(1);
    expect(phones[0]?.lastSeenAt).toEqual(new Date(TEST_NOW + 31_000));

    const out = await post(t, 'sign-out', { refreshToken: p2.refreshToken });
    expect(out.statusCode).toBe(204);
    expect(out.body).toBe('');
    const rows = await t.ownerDb.select().from(refreshTokens).where(eq(refreshTokens.revokedAt, new Date(TEST_NOW + 31_000)));
    expect(rows).toHaveLength(1);
    expect((await post(t, 'refresh', { refreshToken: p2.refreshToken, deviceId: DEVICE })).statusCode).toBe(401);
    // The other session on the phone is untouched by signing out of this one.
    expect((await post(t, 'refresh', { refreshToken: p1.refreshToken, deviceId: DEVICE })).statusCode).toBe(200);
  });

  it('sign-out with an unknown token → 204', async () => {
    const res = await post(t, 'sign-out', { refreshToken: 'rt_nothing' });
    expect(res.statusCode).toBe(204);
  });

  it('no log line contains the password or a token', async () => {
    const lines: string[] = [];
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const t2 = await buildTestApp({ env: { LOG_LEVEL: 'trace' }, logStream });
    await seed(t2);
    const p1 = await signIn(t2);
    const res = await post(t2, 'refresh', { refreshToken: p1.refreshToken, deviceId: DEVICE });
    const p2 = tokenPairSchema.parse(res.json());
    await post(t2, 'sign-out', { refreshToken: p2.refreshToken });

    const all = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    expect(all).toContain('/v1/auth/login');
    for (const secret of [PASSWORD, p1.accessToken, p1.refreshToken, p2.accessToken, p2.refreshToken]) {
      expect(all).not.toContain(secret);
    }
  });
});
