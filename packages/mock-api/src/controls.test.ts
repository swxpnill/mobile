import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetworkError, SAMPLE_WORLD, meSchema, tokenPairSchema } from '@tonnage/shared';
import { createFakeClock } from './clock.ts';
import { createMockApi } from './index.ts';

const START = Date.UTC(2026, 10, 3, 4, 30);
const meta = { method: 'GET', path: '/v1/meta', headers: {} } as const;
const device = '019a4c00-00ff-7000-8000-000000000001';

afterEach(() => {
  vi.useRealTimers();
});

describe('controls', () => {
  it('every response carries a date header from the mock clock, armed failures too', async () => {
    const clock = createFakeClock(START);
    const api = await createMockApi({ clock });
    expect((await api.transport.request(meta)).headers.date).toBe('Tue, 03 Nov 2026 04:30:00 GMT');
    clock.advance(90_000);
    expect((await api.transport.request(meta)).headers.date).toBe('Tue, 03 Nov 2026 04:31:30 GMT');
    expect((await api.transport.request({ ...meta, path: '/v1/nope' })).headers.date).toBe('Tue, 03 Nov 2026 04:31:30 GMT');
    api.controls.failNext(503, 'INTERNAL');
    expect((await api.transport.request(meta)).headers.date).toBe('Tue, 03 Nov 2026 04:31:30 GMT');
  });

  it('setOffline(true) → transport rejects with NetworkError; false → works again', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    api.controls.setOffline(true);
    await expect(api.transport.request(meta)).rejects.toBeInstanceOf(NetworkError);
    await expect(api.transport.request(meta)).rejects.toMatchObject({ name: 'NetworkError' });
    api.controls.setOffline(false);
    expect((await api.transport.request(meta)).status).toBe(200);
  });

  it('failNext(503, "INTERNAL") affects exactly one request', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    api.controls.failNext(503, 'INTERNAL');
    const first = await api.transport.request(meta);
    expect(first.status).toBe(503);
    expect(first.body).toMatchObject({ code: 'INTERNAL' });
    expect((await api.transport.request(meta)).status).toBe(200);
    expect((await api.transport.request(meta)).status).toBe(200);
  });

  it('latency delays responses by the configured ms (fake timers)', async () => {
    vi.useFakeTimers();
    const api = await createMockApi({ clock: createFakeClock(START), latencyMs: 800 });
    let done = false;
    const p = api.transport.request(meta).then((r) => {
      done = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(799);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect((await p).status).toBe(200);

    api.controls.setLatency(0);
    done = false;
    const q = api.transport.request(meta).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    await q;
  });

  it('signInAs returns a token pair usable on GET /v1/me', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    const pair = await api.controls.signInAs(SAMPLE_WORLD.ids.users.kiran, device);
    expect(tokenPairSchema.safeParse(pair).success).toBe(true);
    const res = await api.transport.request({
      method: 'GET',
      path: '/v1/me',
      headers: { authorization: `Bearer ${pair.accessToken}` },
    });
    expect(res.status).toBe(200);
    const me = meSchema.parse(res.body);
    expect(me).toMatchObject({
      name: 'Kiran Rao',
      role: 'plant_head',
      plantIds: [SAMPLE_WORLD.ids.plants.siltara],
    });
    await expect(
      api.controls.signInAs('019a4c00-0003-7000-8000-0000000000ff', device),
    ).rejects.toThrow();
  });

  it('fixtures.createTenant creates a separate tenant whose owner can sign in', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    const t = await api.fixtures.createTenant('Other Group');
    expect(t.tenantId).not.toBe(SAMPLE_WORLD.tenant.id);
    const post = (path: string, body: unknown) =>
      api.transport.request({ method: 'POST', path, headers: {}, body });
    expect((await post('/v1/auth/request-code', { mobile: t.ownerMobile })).status).toBe(200);
    const v = await post('/v1/auth/verify', {
      mobile: t.ownerMobile,
      code: '123456',
      deviceId: device,
    });
    expect(v.status).toBe(200);
    const entered = await api.transport.request({
      method: 'POST',
      path: '/v1/session/tenant',
      headers: { authorization: `Bearer ${(v.body as { accessToken: string }).accessToken}` },
      body: { tenantId: t.tenantId },
    });
    expect(entered.status).toBe(200);
    const token = (entered.body as { accessToken: string }).accessToken;
    const companies = await api.transport.request({
      method: 'GET',
      path: '/v1/companies',
      headers: { authorization: `Bearer ${token}` },
    });
    expect((companies.body as { id: string }[]).map((c) => c.id)).toEqual([t.companyId]);
    const plants = await api.transport.request({
      method: 'GET',
      path: '/v1/plants',
      headers: { authorization: `Bearer ${token}` },
    });
    expect((plants.body as { id: string }[]).map((p) => p.id)).toEqual([t.plantId]);
  });

  it('getState reports offline, latency and the armed failure', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    expect(api.controls.getState()).toEqual({ offline: false, latencyMs: 0, failNext: null });
    api.controls.setOffline(true);
    api.controls.setLatency(800);
    api.controls.failNext(409, 'STALE', { writesOnly: true });
    expect(api.controls.getState()).toEqual({
      offline: true,
      latencyMs: 800,
      failNext: { kind: 'http', status: 409, code: 'STALE', writesOnly: true },
    });
    // A snapshot: changing it does not change the mock.
    api.controls.getState().offline = false;
    expect(api.controls.getState().offline).toBe(true);
  });

  it('writesOnly failures skip reads and auth calls, and hit the next save', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    const pair = await api.controls.signInAs(SAMPLE_WORLD.ids.users.rajesh, device);
    api.controls.failNext(409, 'STALE', { writesOnly: true });
    expect((await api.transport.request(meta)).status).toBe(200);
    // A token refresh or sign-in is not a save: it must not use up the armed conflict.
    const refresh = await api.transport.request({
      method: 'POST',
      path: '/v1/auth/refresh',
      headers: {},
      body: { refreshToken: pair.refreshToken, deviceId: device },
    });
    expect(refresh.status).toBe(200);
    const token = (refresh.body as { accessToken: string }).accessToken;
    const save = await api.transport.request({
      method: 'PATCH',
      path: '/v1/settings',
      headers: { authorization: `Bearer ${token}` },
      body: { agedOrderDays: 12 },
    });
    expect(save.status).toBe(409);
    expect(api.controls.getState().failNext).toBeNull();
  });

  it('revokeRefreshToken revokes inside the mock: no request, armed failures untouched', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    const pair = await api.controls.signInAs(SAMPLE_WORLD.ids.users.rajesh, device);
    api.controls.setOffline(true);
    api.controls.dropNext();
    await api.controls.revokeRefreshToken(pair.refreshToken);
    expect(api.controls.getState().failNext).toMatchObject({ kind: 'network' });
    api.controls.setOffline(false);
    api.controls.clearFailNext();
    const refresh = await api.transport.request({
      method: 'POST',
      path: '/v1/auth/refresh',
      headers: {},
      body: { refreshToken: pair.refreshToken, deviceId: device },
    });
    expect(refresh.status).toBe(401);
  });

  it('dropNext rejects exactly one request with NetworkError; clearFailNext disarms', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    api.controls.dropNext();
    await expect(api.transport.request(meta)).rejects.toBeInstanceOf(NetworkError);
    expect((await api.transport.request(meta)).status).toBe(200);
    api.controls.dropNext();
    api.controls.clearFailNext();
    expect((await api.transport.request(meta)).status).toBe(200);
  });

  it('reset restores the seed and turns every simulation off', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    api.controls.setOffline(true);
    api.controls.setLatency(6000);
    api.controls.dropNext();
    await api.controls.reset();
    expect(api.controls.getState()).toEqual({ offline: false, latencyMs: 0, failNext: null });
  });

  it('listUsers lists everyone with tenant, role, plants and active flag; inactive last', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    const pair = await api.controls.signInAs(SAMPLE_WORLD.ids.users.rajesh, device);
    await api.transport.request({
      method: 'POST',
      path: `/v1/users/${SAMPLE_WORLD.ids.users.mohan}/deactivate`,
      headers: { authorization: `Bearer ${pair.accessToken}` },
    });
    const users = await api.controls.listUsers();
    expect(users).toHaveLength(8);
    expect(users[0]).toEqual({
      id: SAMPLE_WORLD.ids.users.rajesh,
      tenantId: SAMPLE_WORLD.ids.tenant,
      tenantName: 'Agrawal Group',
      name: 'Rajesh Agrawal',
      mobile: '+919826100012',
      role: 'owner',
      plants: [],
      active: true,
    });
    expect(users.find((u) => u.name === 'Ravi Verma')?.plants).toEqual([
      'Aarav Ispat Pvt Ltd · Siltara',
    ]);
    expect(users.at(-1)).toMatchObject({ name: 'Mohan Kurre', active: false });
  });
});
