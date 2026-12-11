import { DEV_PASSWORD, SAMPLE_WORLD, type VerifyResponse, normalizeIndianMobile, verifyResponseSchema } from '@tonnage/shared';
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

/**
 * Signs in on a phone the account that goes with `mobile` (TON-65: email is the only sign-in): a
 * sample person logs in with the dev password; the invited sample person (Dinesh) or a number no
 * one has creates an account first (register + code) and later logs in with `TEST_PASSWORD`.
 * Answers like the transport, so tests that read `.body` keep working.
 */
export async function mobileSignIn(
  mock: MockApi,
  mobile: string,
  deviceId?: string,
  deviceName?: string,
): Promise<{ status: number; headers: Record<string, string>; body: VerifyResponse }> {
  const device = deviceId ?? (await useSession.getState().ensureDeviceId());
  const named = deviceName ? { deviceName } : {};
  const normalized = normalizeIndianMobile(mobile);
  if (!normalized) throw new Error(`mobileSignIn: not a mobile ${mobile}`);
  const sample = SAMPLE_WORLD.users.find((u) => u.mobile === normalized);
  const email = sample?.email ?? `p${normalized.slice(-10)}@example.test`;
  const answer = (body: unknown) => ({ status: 200, headers: {}, body: verifyResponseSchema.parse(body) });
  if (sample && sample.status !== 'invited') {
    const res = await call(mock, { method: 'POST', path: '/v1/auth/login', body: { email, password: DEV_PASSWORD, deviceId: device, ...named } });
    expect(res.status).toBe(200);
    return answer(res.body);
  }
  const back = await call(mock, { method: 'POST', path: '/v1/auth/login', body: { email, password: TEST_PASSWORD, deviceId: device, ...named } });
  if (back.status === 200) return answer(back.body);
  const name = sample?.name ?? 'New Person';
  const reg = await call(mock, {
    method: 'POST',
    path: '/v1/auth/register',
    body: { name, email, mobile: normalized, password: TEST_PASSWORD, deviceId: device },
  });
  expect(reg.status).toBe(201);
  const res = await call(mock, { method: 'POST', path: '/v1/auth/verify-email', body: { email, code: '123456', deviceId: device, ...named } });
  expect(res.status).toBe(200);
  return answer(res.body);
}
