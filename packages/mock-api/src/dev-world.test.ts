import { DEV_PASSWORD, renameSampleWorld } from '@tonnage/shared';
import { describe, expect, it } from 'vitest';
import { createFakeClock } from './clock.ts';
import { createMockApi } from './index.ts';

const DEVICE = '019a4c00-00ff-7000-8000-000000000001';
const START = Date.UTC(2026, 11, 2, 4, 30);
const RENAMED = renameSampleWorld({
  'Acme Group': 'Test Group',
  'Rahul Mehta': 'Tara Owner',
  '+919100000012': '+919999900012',
  'rahul.mehta@acme.example': 'tara.owner@test.example',
  ALP: 'TST',
});

type Api = Awaited<ReturnType<typeof createMockApi>>;

function login(api: Api, email: string) {
  return api.transport.request({
    method: 'POST',
    path: '/v1/auth/login',
    headers: {},
    body: { email, password: DEV_PASSWORD, deviceId: DEVICE },
  });
}

describe('createMockApi({ fixtures }) (the app with local dev data)', () => {
  it('seeds the renamed world, demo orders included', async () => {
    const api = await createMockApi({ clock: createFakeClock(START), fixtures: RENAMED, seedOrders: true });
    const names = (await api.controls.listUsers()).map((u) => u.name);
    expect(names).toContain('Tara Owner');
    expect(names).not.toContain('Rahul Mehta');
    const v = await login(api, 'tara.owner@test.example');
    expect(v.status).toBe(200);
    const body = v.body as { session: { person: { mobile: string }; tenants: { tenantName: string }[] } };
    expect(body.session.tenants.map((t) => t.tenantName)).toEqual(['Test Group']);
    expect(body.session.person.mobile).toBe('+919999900012');
  });

  it('the replaced sample emails belong to nobody', async () => {
    const api = await createMockApi({ clock: createFakeClock(START), fixtures: RENAMED, seedOrders: true });
    const old = await login(api, 'rahul.mehta@acme.example');
    expect([old.status, (old.body as { code: string }).code]).toEqual([401, 'INVALID_CREDENTIALS']);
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
