import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TENANT_SETTINGS,
  DEV_PASSWORD,
  normalizeIndianMobile,
  SAMPLE_WORLD,
  companySchema,
  meSchema,
  plantSchema,
  tenantAccessSchema,
  verifyResponseSchema,
  userSchema,
  type HttpMethod,
  type TokenPair,
  type VerifyResponse,
} from '@tonnage/shared';
import { createFakeClock } from './clock.ts';
import { createMockApi, createMemoryStorage, type MockApi } from './index.ts';

const { ids } = SAMPLE_WORLD;
const DEV = '019a4c00-00ff-7000-8000-000000000001';
const DEV2 = '019a4c00-00ff-7000-8000-000000000002';
const RANDOM_ID = '019a4c00-0fff-7000-8000-000000000999';
const MIN = 60_000;

let api: MockApi;
let clock: ReturnType<typeof createFakeClock>;
let keyN = 0;

beforeEach(async () => {
  clock = createFakeClock(Date.UTC(2026, 10, 3, 4, 30));
  api = await createMockApi({ clock });
});

async function call(
  method: HttpMethod,
  path: string,
  opts: { token?: string; body?: unknown; key?: string | true } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.key) headers['idempotency-key'] = opts.key === true ? `k-${++keyN}` : opts.key;
  const res = await api.transport.request({ method, path, headers, body: opts.body });
  return res as { status: number; headers: Record<string, string>; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/**
 * Email sign-in as a person (the token pair has no business yet). `who` is an email, or a sample
 * person's mobile: a joined one logs in with the dev password, the invited one (Dinesh) creates
 * the account with the invited email first.
 */
async function verifyAs(who: string, deviceId = DEV): Promise<VerifyResponse> {
  const sample = who.includes('@')
    ? SAMPLE_WORLD.users.find((u) => u.email === who)
    : SAMPLE_WORLD.users.find((u) => u.mobile === normalizeIndianMobile(who));
  if (!who.includes('@') && !sample) throw new Error(`no sample person with mobile ${who}`);
  const email = sample?.email ?? who;
  if (sample?.status === 'invited') {
    // Signed up already in this test: sign in with the password chosen then.
    const back = await call('POST', '/v1/auth/login', { body: { email, password: 'steel-raipur-26', deviceId } });
    if (back.status === 200) return verifyResponseSchema.parse(back.body);
    const reg = await call('POST', '/v1/auth/register', {
      body: { name: sample.name, email, mobile: sample.mobile, password: 'steel-raipur-26', deviceId },
    });
    expect(reg.status).toBe(201);
    const v = await call('POST', '/v1/auth/verify-email', { body: { email, code: '123456', deviceId } });
    expect(v.status).toBe(200);
    return verifyResponseSchema.parse(v.body);
  }
  const v = await call('POST', '/v1/auth/login', { body: { email, password: DEV_PASSWORD, deviceId } });
  expect(v.status).toBe(200);
  return verifyResponseSchema.parse(v.body);
}

/** Signs in and enters the person's only business (joining a lone pending invitation first). */
async function signIn(mobile: string, deviceId = DEV): Promise<TokenPair> {
  const v = await verifyAs(mobile, deviceId);
  const [inv] = v.session.invitations;
  const res =
    v.session.tenants.length === 0 && inv
      ? await call('POST', `/v1/invitations/${inv.id}/accept`, { token: v.accessToken })
      : await call('POST', '/v1/session/tenant', { token: v.accessToken, body: { tenantId: v.session.tenants[0]!.tenantId } });
  expect(res.status).toBe(200);
  return { ...tenantAccessSchema.parse(res.body), refreshToken: v.refreshToken };
}
const as = async (userId: string) => (await api.controls.signInAs(userId, DEV)).accessToken;

describe('auth', () => {
  it('sign-in → session → join → /me (Dinesh becomes active only by joining)', async () => {
    const v = await verifyAs('+91 91000 00017');
    expect(v.session.invitations.map((i) => i.id)).toEqual([ids.users.dinesh]);
    const before = await call('GET', '/v1/users', { token: await as(ids.users.rahul) });
    expect(before.body.find((u: { id: string }) => u.id === ids.users.dinesh).status).toBe('invited');
    const pair = await signIn('dinesh.nair@acme.example');
    const me = await call('GET', '/v1/me', { token: pair.accessToken });
    expect(meSchema.parse(me.body).name).toBe('Dinesh Nair');
    const users = await call('GET', '/v1/users', { token: await as(ids.users.rahul) });
    expect(users.body.find((u: { id: string }) => u.id === ids.users.dinesh).status).toBe('active');
  });

  it('deactivated user signs in with no business; a second business is entered by choice', async () => {
    const owner = await as(ids.users.rahul);
    expect(
      (await call('POST', `/v1/users/${ids.users.anil}/deactivate`, { token: owner })).status,
    ).toBe(200);
    expect((await verifyAs('9100067890')).session.tenants).toEqual([]);

    const t = await api.fixtures.createTenant('Bansal Metals');
    const other = await signIn(t.ownerEmail);
    const invited = await call('POST', '/v1/users', {
      token: other.accessToken,
      key: true,
      body: { name: 'Rahul A', email: 'rahul.mehta@acme.example', mobile: '9100000012', role: 'city_staff', plantIds: [] },
    });
    expect(invited.status).toBe(201);
    clock.advance(MIN);
    const v = await verifyAs('9100000012');
    expect(v.session.tenants.map((m) => m.tenantName)).toEqual(['Acme Group']);
    expect(v.session.invitations.map((i) => i.tenantName)).toEqual(['Bansal Metals']);
    expect((await call('POST', `/v1/invitations/${invited.body.id}/accept`, { token: v.accessToken })).status).toBe(200);
    const ok = await call('POST', '/v1/session/tenant', { token: v.accessToken, body: { tenantId: t.tenantId } });
    expect(ok.status).toBe(200);
    const me = await call('GET', '/v1/me', { token: ok.body.accessToken });
    expect(me.body.tenant).toEqual({ id: t.tenantId, name: 'Bansal Metals' });
  });

  it('refresh: rotation, grace, reuse revokes the phone, device binding, access expiry', async () => {
    const p1 = await signIn('9100000012');
    const refresh = (refreshToken: string, deviceId = DEV) =>
      call('POST', '/v1/auth/refresh', { body: { refreshToken, deviceId, tenantId: ids.tenant } });
    expect((await refresh(p1.refreshToken, DEV2)).status).toBe(401);
    const r1 = await refresh(p1.refreshToken);
    expect(r1.status).toBe(200);
    clock.advance(10_000);
    const r1b = await refresh(p1.refreshToken);
    expect(r1b.body).toEqual(r1.body); // identical retry within 30 s
    clock.advance(20_000);
    const reuse = await refresh(p1.refreshToken);
    expect([reuse.status, reuse.body.code]).toEqual([401, 'UNAUTHENTICATED']);
    expect((await refresh(r1.body.refreshToken)).status).toBe(401); // newer token revoked too

    const p2 = await signIn('9100000013');
    clock.advance(15 * MIN);
    expect((await call('GET', '/v1/me', { token: p2.accessToken })).status).toBe(401);
    const r2 = await refresh(p2.refreshToken);
    expect(r2.status).toBe(200);
    expect((await call('GET', '/v1/me', { token: r2.body.accessToken })).status).toBe(200);

    expect(
      (await call('POST', '/v1/auth/sign-out', { body: { refreshToken: r2.body.refreshToken } }))
        .status,
    ).toBe(204);
    expect((await refresh(r2.body.refreshToken)).status).toBe(401);
    clock.advance(61 * 24 * 60 * MIN);
    const p3 = await signIn('9100000014');
    clock.advance(60 * 24 * 60 * MIN);
    expect((await refresh(p3.refreshToken)).status).toBe(401); // 60-day expiry
  });
});

describe('pipeline', () => {
  it('401 without token, 403 by policy, deactivated token 401', async () => {
    const none = await call('GET', '/v1/me');
    expect(none.status).toBe(401);
    expect(Object.keys(none.body).sort()).toEqual(['code', 'message']);
    expect((await call('GET', '/v1/users', { token: await as(ids.users.rohit) })).body.code).toBe(
      'FORBIDDEN',
    );
    const pooja = await as(ids.users.pooja);
    await call('POST', `/v1/users/${ids.users.pooja}/deactivate`, {
      token: await as(ids.users.rahul),
    });
    expect((await call('GET', '/v1/me', { token: pooja })).status).toBe(401);
  });

  it('idempotency: replay, missing key, key reused on another route', async () => {
    const owner = await as(ids.users.rahul);
    const body = { companyId: ids.companies.GSL, name: 'Driftwood II', location: 'Raipur' };
    const a = await call('POST', '/v1/plants', { token: owner, key: 'same', body });
    const b = await call('POST', '/v1/plants', { token: owner, key: 'same', body });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body).toEqual(a.body);
    expect(b.headers['idempotent-replay']).toBe('true');
    expect(a.headers['idempotent-replay']).toBeUndefined();
    const list = await call('GET', `/v1/plants?companyId=${ids.companies.GSL}`, { token: owner });
    expect(list.body).toHaveLength(2);
    const noKey = await call('POST', '/v1/plants', { token: owner, body });
    expect([noKey.status, noKey.body.code]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    const other = await call('POST', '/v1/companies', {
      token: owner,
      key: 'same',
      body: { code: 'ZZ', name: 'Z', gstin: null, orderPrefix: 'SO-Z' },
    });
    expect([other.status, other.body.code]).toEqual([422, 'VALIDATION']);
  });

  it('422 details are { path, message }[]', async () => {
    const res = await call('PATCH', '/v1/me/preferences', {
      token: await as(ids.users.rohit),
      body: { unitBasis: 'lb' },
    });
    expect(res.status).toBe(422);
    expect(res.body.details[0]).toMatchObject({ path: ['unitBasis'] });
    expect(typeof res.body.details[0].message).toBe('string');
  });
});

describe('org', () => {
  it('company scope by role', async () => {
    const owner = await call('GET', '/v1/companies', { token: await as(ids.users.rahul) });
    expect(owner.body.map((c: unknown) => companySchema.parse(c).code)).toEqual([
      'ALP',
      'GSL',
      'BRM',
      'DAP',
    ]);
    for (const u of [ids.users.rohit, ids.users.kavya]) {
      const res = await call('GET', '/v1/companies', { token: await as(u) });
      expect(res.body.map((c: { code: string }) => c.code)).toEqual(['ALP']);
    }
    const rohit = await as(ids.users.rohit);
    expect((await call('GET', `/v1/companies/${ids.companies.BRM}`, { token: rohit })).status).toBe(
      404,
    );
    expect((await call('GET', `/v1/companies/${ids.companies.ALP}`, { token: rohit })).status).toBe(
      200,
    );
    expect(
      (await call('GET', `/v1/plants?companyId=${ids.companies.BRM}`, { token: rohit })).body,
    ).toEqual([]);
    expect((await call('GET', `/v1/plants/${ids.plants.ashwood}`, { token: rohit })).status).toBe(404);
    const own = await call('GET', `/v1/plants/${ids.plants.birchwood}`, { token: rohit });
    expect(plantSchema.parse(own.body).name).toBe('Birchwood');
    expect((await call('GET', '/v1/plants?companyId=bad', { token: rohit })).status).toBe(422);
  });

  it('create/patch companies: duplicate code, STALE, version bump, 403, cross-tenant 404', async () => {
    const owner = await as(ids.users.rahul);
    const dup = await call('POST', '/v1/companies', {
      token: owner,
      key: true,
      body: { code: 'ALP', name: 'Dup', gstin: null, orderPrefix: 'SO-D' },
    });
    expect([dup.status, dup.body.code, dup.body.details[0].path]).toEqual([
      422,
      'VALIDATION',
      ['code'],
    ]);
    const stalePatch = await call('PATCH', `/v1/companies/${ids.companies.ALP}`, {
      token: owner,
      body: { name: 'X', version: 7 },
    });
    expect([stalePatch.status, stalePatch.body.code]).toEqual([409, 'STALE']);
    const ok = await call('PATCH', `/v1/companies/${ids.companies.DAP}`, {
      token: owner,
      body: { active: false, version: 1 },
    });
    expect(ok.body).toMatchObject({ active: false, version: 2 });
    const codeClash = await call('PATCH', `/v1/companies/${ids.companies.DAP}`, {
      token: owner,
      body: { code: 'GSL', version: 2 },
    });
    expect(codeClash.body.details[0].path).toEqual(['code']);
    const city = await call('POST', '/v1/companies', {
      token: await as(ids.users.pooja),
      key: true,
      body: { code: 'QQ', name: 'Q', gstin: null, orderPrefix: 'SO-Q' },
    });
    expect(city.status).toBe(403);

    const t = await api.fixtures.createTenant('Other');
    const foreign = await call('GET', `/v1/companies/${t.companyId}`, { token: owner });
    const random = await call('GET', `/v1/companies/${RANDOM_ID}`, { token: owner });
    expect(foreign).toEqual(random);
    expect(foreign.status).toBe(404);
    const foreignPatch = await call('PATCH', `/v1/companies/${t.companyId}`, {
      token: owner,
      body: { name: 'Hack', version: 1 },
    });
    expect(foreignPatch.status).toBe(404);
    const plantUnderForeign = await call('POST', '/v1/plants', {
      token: owner,
      key: true,
      body: { companyId: t.companyId, name: 'P', location: 'L' },
    });
    expect(plantUnderForeign.status).toBe(404);
  });

  it('patch plant and activity log', async () => {
    const owner = await as(ids.users.rahul);
    const res = await call('PATCH', `/v1/plants/${ids.plants.driftwood}`, {
      token: owner,
      body: { location: 'Raipur East', version: 1 },
    });
    expect(res.body).toMatchObject({ location: 'Raipur East', version: 2 });
    expect(
      (await call('PATCH', `/v1/plants/${ids.plants.driftwood}`, { token: owner, body: { version: 1 } }))
        .status,
    ).toBe(409);
  });
});

describe('users', () => {
  /** TON-65: every invitation names the email the person signs in with. */
  const invite = (token: string, body: { name: string; [k: string]: unknown }) =>
    call('POST', '/v1/users', {
      token,
      key: true,
      body: {
        email: `${body.name.toLowerCase().replace(/[^a-z]/g, '')}.${String(body.mobile).replace(/\D/g, '').slice(-4)}@invitee.example`,
        ...body,
      },
    });

  it('invite rules', async () => {
    const owner = await as(ids.users.rahul);
    const ok = await invite(owner, {
      name: 'New Sup',
      mobile: '9100000050',
      role: 'supervisor',
      plantIds: [ids.plants.driftwood],
    });
    expect(ok.status).toBe(201);
    expect(userSchema.parse(ok.body).status).toBe('invited');
    for (const plantIds of [[], [ids.plants.driftwood, ids.plants.cedarwood]]) {
      const bad = await invite(owner, {
        name: 'S',
        mobile: '9100000051',
        role: 'supervisor',
        plantIds,
      });
      expect([bad.status, bad.body.code]).toEqual([422, 'PLANT_RULE']);
    }
    const ph = await invite(owner, {
      name: 'PH',
      mobile: '9100000052',
      role: 'plant_head',
      plantIds: [ids.plants.driftwood, ids.plants.cedarwood],
    });
    expect(ph.status).toBe(201);
    const cs = await invite(owner, {
      name: 'CS',
      mobile: '9100000053',
      role: 'city_staff',
      plantIds: [ids.plants.driftwood],
    });
    expect(cs.body.code).toBe('PLANT_RULE');
    const exists = await invite(owner, {
      name: 'Pooja',
      email: ' Pooja.Kapoor@acme.example ',
      mobile: '09100000013',
      role: 'city_staff',
      plantIds: [],
    });
    expect([exists.status, exists.body.code]).toEqual([409, 'EMAIL_EXISTS']);
    const norm = await invite(owner, {
      name: 'N',
      mobile: '+91 91000 00099',
      role: 'city_staff',
      plantIds: [],
    });
    expect(norm.body.mobile).toBe('+919100000099');
    const t = await api.fixtures.createTenant('Other');
    const foreign = await invite(owner, {
      name: 'F',
      mobile: '9100000054',
      role: 'supervisor',
      plantIds: [t.plantId],
    });
    expect(foreign.status).toBe(404);
  });

  it('role change clears plants; last owner protection', async () => {
    const owner = await as(ids.users.rahul);
    const rohit = await call('PATCH', `/v1/users/${ids.users.rohit}`, {
      token: owner,
      body: { role: 'city_staff', plantIds: [], version: 1 },
    });
    expect(rohit.body).toMatchObject({ role: 'city_staff', plantIds: [], version: 2 });
    const rohitCompanies = await call('GET', '/v1/companies', { token: await as(ids.users.rohit) });
    expect(rohitCompanies.body).toHaveLength(4);

    const self = await call('POST', `/v1/users/${ids.users.rahul}/deactivate`, { token: owner });
    expect([self.status, self.body.code]).toEqual([409, 'LAST_OWNER']);
    const demote = await call('PATCH', `/v1/users/${ids.users.rahul}`, {
      token: owner,
      body: { role: 'city_staff', version: 1 },
    });
    expect(demote.body.code).toBe('LAST_OWNER');
    await invite(owner, {
      name: 'Second Owner',
      mobile: '9100000060',
      role: 'owner',
      plantIds: [],
    });
    const demoted = await call('PATCH', `/v1/users/${ids.users.rahul}`, {
      token: owner,
      body: { role: 'city_staff', version: 1 },
    });
    expect(demoted.body).toMatchObject({ role: 'city_staff', plantIds: [] });
  });

  it('deactivate revokes refresh; reactivate', async () => {
    const owner = await as(ids.users.rahul);
    const pooja = await signIn('9100000013');
    const d = await call('POST', `/v1/users/${ids.users.pooja}/deactivate`, { token: owner });
    expect(d.body).toMatchObject({ active: false, status: 'inactive' });
    const r = await call('POST', '/v1/auth/refresh', {
      body: { refreshToken: pooja.refreshToken, deviceId: DEV },
    });
    expect(r.status).toBe(401);
    const re = await call('POST', `/v1/users/${ids.users.pooja}/reactivate`, { token: owner });
    expect(re.body).toMatchObject({ active: true, status: 'active' });
    expect((await call('POST', `/v1/users/${RANDOM_ID}/reactivate`, { token: owner })).status).toBe(
      404,
    );
  });
});

describe('me, meta, settings, redaction', () => {
  it('preferences persist across sign-in', async () => {
    const p = await signIn('9100000014');
    const patched = await call('PATCH', '/v1/me/preferences', {
      token: p.accessToken,
      body: { unitBasis: 'kg' },
    });
    expect(meSchema.parse(patched.body).preferences.unitBasis).toBe('kg');
    const again = await as(ids.users.rohit);
    expect((await call('GET', '/v1/me', { token: again })).body.preferences).toEqual({
      unitBasis: 'kg',
    });
  });

  it('PATCH /v1/me writes profile_updated activity naming only the fields sent', async () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      const own = await createMockApi({ storage, clock: createFakeClock(Date.UTC(2026, 10, 3, 4, 30)) });
      const pair = await own.controls.signInAs(ids.users.rahul, DEV);
      const res = await own.transport.request({
        method: 'PATCH',
        path: '/v1/me',
        headers: { authorization: `Bearer ${pair.accessToken}` },
        body: { name: 'Rahul M.', mobile: '9826100012' },
      });
      expect(res.status).toBe(200);
      await vi.advanceTimersByTimeAsync(250);
      const snapshot = JSON.parse((await storage.getItem('tonnage.mockState')) ?? '{}') as {
        activity: { action: string; entityId: string; meta?: { fields: string[] } }[];
      };
      const entry = snapshot.activity.find((x) => x.action === 'user.profile_updated');
      expect(entry).toMatchObject({ entityId: ids.users.rahul, meta: { fields: ['mobile', 'name'] } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('meta', async () => {
    const res = await call('GET', '/v1/meta');
    expect(res.body).toEqual({
      minSupportedVersion: '1.0.0',
      serverTime: '2026-11-03T04:30:00.000Z',
      apiVersion: '0.0.0-mock',
    });
  });

  it('settings', async () => {
    const owner = await as(ids.users.rahul);
    expect((await call('GET', '/v1/settings', { token: owner })).body).toEqual(
      DEFAULT_TENANT_SETTINGS,
    );
    const p = await call('PATCH', '/v1/settings', {
      token: owner,
      body: { completionToleranceKg: 500 },
    });
    expect(p.body.completionToleranceKg).toBe(500);
    expect(
      (await call('GET', '/v1/settings', { token: await as(ids.users.rohit) })).body
        .completionToleranceKg,
    ).toBe(500);
    expect(
      (await call('PATCH', '/v1/settings', { token: owner, body: { externalUnitBasis: 'lb' } }))
        .status,
    ).toBe(422);
    expect((await call('PATCH', '/v1/settings', { token: owner, body: [] })).status).toBe(422);
    expect(
      (await call('PATCH', '/v1/settings', { token: await as(ids.users.pooja), body: {} })).status,
    ).toBe(403);
    const t = await api.fixtures.createTenant('Fresh');
    const fresh = await signIn(t.ownerEmail);
    expect((await call('GET', '/v1/settings', { token: fresh.accessToken })).body).toEqual(
      DEFAULT_TENANT_SETTINGS,
    );
  });
});
