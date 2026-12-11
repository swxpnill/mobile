import { DEV_PASSWORD, SAMPLE_WORLD, type VerifyResponse, verifyResponseSchema } from '@tonnage/shared';
import type { MockApi } from '@tonnage/mock-api';
import { useSession } from '../src/auth/session';

/** A password that passes every rule, for people the tests register. */
export const TEST_PASSWORD = 'steel-raipur-26';

type Req = { method: 'POST'; path: string; body: unknown; token?: string; key?: string };

async function call(mock: MockApi, r: Req) {
  return mock.transport.request({
    method: r.method,
    path: r.path,
    headers: {
      ...(r.token ? { authorization: `Bearer ${r.token}` } : {}),
      ...(r.key ? { 'idempotency-key': r.key } : {}),
    },
    body: r.body,
  });
}

/** A new account from this phone: register, then the emailed code (always 123456 in the mock). */
export async function registerAndVerify(
  mock: MockApi,
  who: { name: string; email: string; mobile: string },
): Promise<VerifyResponse> {
  const deviceId = await useSession.getState().ensureDeviceId();
  const reg = await call(mock, { method: 'POST', path: '/v1/auth/register', body: { ...who, password: TEST_PASSWORD, deviceId } });
  expect(reg.status).toBe(201);
  const res = await call(mock, { method: 'POST', path: '/v1/auth/verify-email', body: { email: who.email, code: '123456', deviceId } });
  expect(res.status).toBe(200);
  return verifyResponseSchema.parse(res.body);
}

/** A sample person signs in on this phone with the dev password. */
export async function loginAs(mock: MockApi, email: string): Promise<VerifyResponse> {
  const deviceId = await useSession.getState().ensureDeviceId();
  const res = await call(mock, { method: 'POST', path: '/v1/auth/login', body: { email, password: DEV_PASSWORD, deviceId } });
  expect(res.status).toBe(200);
  return verifyResponseSchema.parse(res.body);
}

/** Rahul (owner) invites `email` to the sample business as a supervisor at Birchwood, from his own phone. */
export async function ownerInvites(
  mock: MockApi,
  invitee: { name: string; email: string; mobile: string },
): Promise<void> {
  const owner = await mock.controls.signInAs(SAMPLE_WORLD.ids.users.rahul, 'owner-phone');
  const res = await call(mock, {
    method: 'POST',
    path: '/v1/users',
    token: owner.accessToken,
    key: globalThis.crypto.randomUUID(),
    body: { ...invitee, role: 'supervisor', plantIds: [SAMPLE_WORLD.ids.plants.birchwood] },
  });
  expect({ status: res.status, body: res.body }).toMatchObject({ status: 201 });
}
