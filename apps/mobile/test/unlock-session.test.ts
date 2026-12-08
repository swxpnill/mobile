// TON-62 PR 2: a stored session starts locked; nothing reaches the server, and the refresh token is
// not read, until the person unlocks.
import { enterAfterVerify } from './enterAfterVerify';
import * as SecureStore from 'expo-secure-store';
import { NetworkError, type Transport, type TransportRequest } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { setTransport } from '../src/api/transport';
import { REFRESH_KEY, resetSessionForTests, useSession } from '../src/auth/session';
import { NEED_KEY, PIN_KEY, SESSION_PRESENT_KEY } from '../src/auth/unlock/storage';

let mock: MockApi;
let sent: TransportRequest[];
let offline = false;

function spy(inner: Transport): Transport {
  return {
    request: (req) => {
      sent.push(req);
      if (offline) return Promise.reject(new NetworkError('offline'));
      return inner.request(req);
    },
  };
}

const store = SecureStore as unknown as { __reset(): void; getItemAsync: jest.Mock };

async function signIn(mobile = '9100000012', deviceName?: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/verify',
    headers: {},
    body: { mobile, code: '123456', deviceId, ...(deviceName ? { deviceName } : {}) },
  });
  await enterAfterVerify(res.body);
}

beforeEach(async () => {
  store.__reset();
  resetSessionForTests();
  offline = false;
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 10, 3, 4, 30)) });
  sent = [];
  setTransport(spy(mock.transport));
});

describe('locked cold start (TON-62 PR 2)', () => {
  it('cold start is locked and makes no request', async () => {
    await signIn();
    resetSessionForTests(); // the app was killed: memory gone, SecureStore kept
    sent = [];
    store.getItemAsync.mockClear();
    await useSession.getState().init();
    expect(useSession.getState().status).toBe('locked');
    expect(useSession.getState().accessToken).toBeUndefined();
    expect(sent).toEqual([]);
    expect(store.getItemAsync.mock.calls.map((c) => c[0])).not.toContain(REFRESH_KEY);
  });

  it('unlock reads the token and resumes', async () => {
    await signIn();
    resetSessionForTests();
    await useSession.getState().init();
    await useSession.getState().unlock();
    expect(useSession.getState().status).toBe('signedIn');
    expect(sent.map((r) => r.path)).toContain('/v1/auth/refresh');
    expect(useSession.getState().accessToken).toBeDefined();
  });

  it('unlock offline opens the stored session', async () => {
    await signIn();
    resetSessionForTests();
    await useSession.getState().init();
    offline = true;
    await useSession.getState().unlock();
    expect(useSession.getState().status).toBe('signedIn');
  });

  it('unlock with a refused token signs out', async () => {
    await signIn();
    const token = useSession.getState().refreshToken!;
    resetSessionForTests();
    await mock.transport.request({ method: 'POST', path: '/v1/auth/sign-out', headers: {}, body: { refreshToken: token } });
    await useSession.getState().init();
    await useSession.getState().unlock();
    expect(useSession.getState().status).toBe('signedOut');
  });

  it('sign out forgets every unlock key', async () => {
    await signIn();
    await SecureStore.setItemAsync(NEED_KEY, 'phone_or_pin');
    await SecureStore.setItemAsync(PIN_KEY, '{}');
    expect(await SecureStore.getItemAsync(SESSION_PRESENT_KEY)).toBe('1');
    await useSession.getState().signOut();
    for (const k of [NEED_KEY, PIN_KEY, SESSION_PRESENT_KEY, REFRESH_KEY]) {
      expect(await SecureStore.getItemAsync(k)).toBeNull();
    }
  });

  it('no stored session is signed out, not locked', async () => {
    await useSession.getState().init();
    expect(useSession.getState().status).toBe('signedOut');
  });
});

describe('deviceNameFrom', () => {
  it('joins brand and model, capitalised, without repeating the brand', () => {
    const { deviceNameFrom } = jest.requireActual('../src/auth/unlock/deviceName');
    expect(deviceNameFrom({ Brand: 'samsung', Model: 'SM-A125F' })).toBe('Samsung SM-A125F');
    expect(deviceNameFrom({ Brand: 'google', Model: 'google sdk_gphone64' })).toBe('Google sdk_gphone64');
    expect(deviceNameFrom({ Model: 'x'.repeat(80) })).toHaveLength(60);
    expect(deviceNameFrom({})).toBeUndefined();
  });
});
