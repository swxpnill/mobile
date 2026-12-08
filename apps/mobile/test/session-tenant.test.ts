import * as SecureStore from 'expo-secure-store';
import {
  SAMPLE_WORLD,
  type Transport,
  type TransportRequest,
  createTenantResponseSchema,
  meSchema,
  verifyResponseSchema,
} from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { api } from '../src/api/client';
import { setTransport } from '../src/api/transport';
import { onTenantChange, resetSessionForTests, useSession } from '../src/auth/session';
import { getLastTenant } from '../src/prefs/device';
// Registers the push goodbye on sign-out and on a business switch (module side effect).
import '../src/notifications/usePush';

const MIN = 60_000;
const T = SAMPLE_WORLD.tenant.id;
let mock: MockApi;
let clock: ReturnType<typeof createFakeClock>;
let sent: TransportRequest[];

function spy(inner: Transport): Transport {
  return {
    request: (req) => {
      sent.push(req);
      return inner.request(req);
    },
  };
}

/** The real sign-in: request a code, verify, `signIn` with the answer (a person, no business yet). */
async function verifyAs(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/verify',
    headers: {},
    body: { mobile, code: '123456', deviceId },
  });
  const v = verifyResponseSchema.parse(res.body);
  await useSession.getState().signIn(v);
  return v;
}

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  clock = createFakeClock(Date.UTC(2026, 10, 3, 4, 30));
  mock = await createMockApi({ clock });
  sent = [];
  setTransport(spy(mock.transport));
});

describe('person session and businesses', () => {
  it('verify signs the person in without a business; chooseTenant enters it, bumps identity and remembers it', async () => {
    const v = await verifyAs('9100000012');
    expect(useSession.getState()).toMatchObject({ status: 'person', personId: v.session.person.id });
    expect(useSession.getState().tenantId).toBeUndefined();
    const before = useSession.getState().identity;

    await useSession.getState().chooseTenant(T);
    expect(useSession.getState()).toMatchObject({ status: 'signedIn', tenantId: T });
    expect(useSession.getState().identity).toBeGreaterThan(before);
    expect(await getLastTenant(v.session.person.id)).toBe(T);
    expect((await api('/v1/me', { schema: meSchema })).tenant.id).toBe(T);
  });

  it('refresh with a lost tenant goes to choose business (status person, tenant dropped)', async () => {
    // Pooja has two businesses: the sample one and one she makes.
    const v = await verifyAs('9100000013');
    const made = await api('/v1/tenants', {
      method: 'POST',
      body: { personName: 'Pooja Kapoor', tenantName: 'Kapoor Traders' },
      schema: createTenantResponseSchema,
    });
    expect(made.tenant.name).toBe('Kapoor Traders');
    await useSession.getState().chooseTenant(T);
    const identity = useSession.getState().identity;

    // The owner deactivates her in the sample business; her token there runs out.
    const owner = await mock.controls.signInAs(SAMPLE_WORLD.ids.users.rahul, 'owner-phone');
    const off = await mock.transport.request({
      method: 'POST',
      path: `/v1/users/${SAMPLE_WORLD.ids.users.pooja}/deactivate`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(off.status).toBe(200);
    clock.advance(16 * MIN);

    await expect(api('/v1/me', { schema: meSchema })).rejects.toMatchObject({ status: 401 });
    const refreshes = sent.filter((r) => r.path === '/v1/auth/refresh');
    expect(refreshes.at(-1)?.body).toMatchObject({ tenantId: T });
    expect(useSession.getState()).toMatchObject({ status: 'person', personId: v.session.person.id });
    expect(useSession.getState().tenantId).toBeUndefined();
    expect(useSession.getState().refreshToken).toBeDefined();
    expect(useSession.getState().identity).toBeGreaterThan(identity);
  });

  it('switching business tells listeners with the old token first (push unregisters), then the new identity', async () => {
    await verifyAs('9100000013');
    await api('/v1/tenants', {
      method: 'POST',
      body: { personName: 'Pooja Kapoor', tenantName: 'Kapoor Traders' },
      schema: createTenantResponseSchema,
    });
    await useSession.getState().chooseTenant(T);
    const oldToken = useSession.getState().accessToken;
    const seen: { accessToken: string | undefined; tenantId: string | undefined }[] = [];
    const off = onTenantChange((s) => seen.push({ accessToken: s.accessToken, tenantId: s.tenantId }));
    const identity = useSession.getState().identity;

    const session = await api('/v1/session', { schema: verifyResponseSchema.shape.session });
    const kapoor = session.tenants.find((m) => m.tenantName === 'Kapoor Traders')!.tenantId;
    sent = [];
    await useSession.getState().chooseTenant(kapoor);
    off();

    expect(seen).toEqual([{ accessToken: oldToken, tenantId: T }]);
    expect(useSession.getState()).toMatchObject({ status: 'signedIn', tenantId: kapoor });
    expect(useSession.getState().identity).toBeGreaterThan(identity);
    // The old business stops pushing to this phone, with the old business's token (in the background).
    await new Promise((r) => setTimeout(r, 0));
    const deviceId = useSession.getState().deviceId;
    const goodbye = sent.find((r) => r.method === 'DELETE' && r.path === `/v1/notifications/push-token/${deviceId}`);
    expect(goodbye?.headers.authorization).toBe(`Bearer ${oldToken}`);
  });

  it('a cold start refreshes into the business used last', async () => {
    await verifyAs('9100000012');
    await useSession.getState().chooseTenant(T);
    resetSessionForTests(); // the app was killed; SecureStore and AsyncStorage remain
    sent = [];
    await useSession.getState().init();
    await useSession.getState().unlock();
    expect(sent.find((r) => r.path === '/v1/auth/refresh')?.body).toMatchObject({ tenantId: T });
    expect(useSession.getState()).toMatchObject({ status: 'signedIn', tenantId: T });
  });

  it('a tenant pair (demo switch) signs straight into its business', async () => {
    const pair = await mock.controls.signInAs(SAMPLE_WORLD.ids.users.rohit, await useSession.getState().ensureDeviceId());
    await useSession.getState().signIn(pair);
    expect(useSession.getState()).toMatchObject({ status: 'signedIn', tenantId: T });
  });
});
