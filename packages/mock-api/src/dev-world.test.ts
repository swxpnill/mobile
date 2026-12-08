import { renameSampleWorld } from '@tonnage/shared';
import { describe, expect, it } from 'vitest';
import { createFakeClock } from './clock.ts';
import { createMockApi } from './index.ts';

const DEVICE = '019a4c00-00ff-7000-8000-000000000001';
const START = Date.UTC(2026, 11, 2, 4, 30);
const RENAMED = renameSampleWorld({
  'Acme Group': 'Test Group',
  'Rahul Mehta': 'Tara Owner',
  '+919100000012': '+919999900012',
  ALP: 'TST',
});

type Api = Awaited<ReturnType<typeof createMockApi>>;

async function signIn(api: Api, mobile: string) {
  const post = (path: string, body: unknown) => api.transport.request({ method: 'POST', path, headers: {}, body });
  expect((await post('/v1/auth/request-code', { mobile })).status).toBe(200);
  const v = await post('/v1/auth/verify', { mobile, code: '123456', deviceId: DEVICE });
  expect(v.status).toBe(200);
  return v.body as { session: { tenants: { tenantName: string }[] } };
}

describe('createMockApi({ fixtures }) (the app with local dev data)', () => {
  it('seeds the renamed world, demo orders included', async () => {
    const api = await createMockApi({ clock: createFakeClock(START), fixtures: RENAMED, seedOrders: true });
    const names = (await api.controls.listUsers()).map((u) => u.name);
    expect(names).toContain('Tara Owner');
    expect(names).not.toContain('Rahul Mehta');
    const body = await signIn(api, '9999900012');
    expect(body.session.tenants.map((t) => t.tenantName)).toEqual(['Test Group']);
  });

  it('the replaced sample numbers belong to nobody', async () => {
    const api = await createMockApi({ clock: createFakeClock(START), fixtures: RENAMED, seedOrders: true });
    expect((await signIn(api, '9100000012')).session.tenants).toEqual([]);
  });

  it('reset goes back to the renamed world', async () => {
    const api = await createMockApi({ clock: createFakeClock(START), fixtures: RENAMED, seedOrders: true });
    await api.controls.reset();
    expect((await api.controls.listUsers()).some((u) => u.name === 'Tara Owner')).toBe(true);
  });

  it('the default is still the neutral sample business (tests rely on it)', async () => {
    const api = await createMockApi({ clock: createFakeClock(START) });
    expect((await api.controls.listUsers()).some((u) => u.name === 'Rahul Mehta')).toBe(true);
  });
});
