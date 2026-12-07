// TON-62 PR 2: a supervisor's phone keeps syncing while Tonnage is locked, with a sync-only token
// the server accepts on the sync routes alone. The screens stay locked.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { enterAfterVerify } from './enterAfterVerify';
import * as SecureStore from 'expo-secure-store';
import {
  type Transport,
  type TransportRequest,
  doneTodaySchema,
  meSchema,
  tasksPageSchema,
} from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { LockedError, api } from '../src/api/client';
import { ME_CACHE_KEY } from '../src/api/hooks/me';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { clearSyncToken, syncApi } from '../src/offline/syncAuth';

let mock: MockApi;
let clock: ReturnType<typeof createFakeClock>;
let sent: TransportRequest[];
const OTHER_PHONE = '019a4c00-00ff-7000-8000-0000000000e1';

function spy(inner: Transport): Transport {
  return {
    request: (req) => {
      sent.push(req);
      return inner.request(req);
    },
  };
}

/** Signs in (unlocked), caches /v1/me like the app does, then the app is killed: a locked cold start. */
async function lockedAs(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/verify',
    headers: {},
    body: { mobile, code: '123456', deviceId },
  });
  await enterAfterVerify(res.body);
  await AsyncStorage.setItem(ME_CACHE_KEY, JSON.stringify(await api('/v1/me', { schema: meSchema })));
  resetSessionForTests();
  clearSyncToken();
  await useSession.getState().init();
  sent = [];
}

const refreshes = () => sent.filter((r) => r.path === '/v1/auth/refresh');

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  await AsyncStorage.clear();
  resetSessionForTests();
  clearSyncToken();
  clock = createFakeClock(Date.UTC(2026, 10, 3, 4, 30));
  mock = await createMockApi({ clock });
  sent = [];
  setTransport(spy(mock.transport));
});

describe('sync while locked', () => {
  it("a supervisor's phone pulls and pushes while locked", async () => {
    await lockedAs('9100000014');
    const tasks = await syncApi('/v1/supervisor/tasks', { schema: tasksPageSchema });
    expect(tasks.body.items).toBeDefined();
    await syncApi('/v1/supervisor/done-today', { schema: doneTodaySchema });
    const pushed = await syncApi('/v1/weighments/sync', {
      method: 'POST',
      idempotent: true,
      body: {
        deviceId: useSession.getState().deviceId,
        events: [
          {
            type: 'AT_GATE',
            eventId: '019a4c00-0aaa-7000-8000-000000000001',
            truckId: '019a4c00-0fff-7000-8000-000000000999',
            deviceSeq: 0,
            capturedAtDevice: new Date(Date.UTC(2026, 10, 3, 4, 30)).toISOString(),
          },
        ],
      },
    });
    expect(pushed.body).toBeDefined();
    expect(useSession.getState().status).toBe('locked');
    expect(refreshes()).toHaveLength(1);
    expect(refreshes()[0]!.body).toMatchObject({ scope: 'sync' });
  });

  it('the session store never holds the sync token, and screens still refuse', async () => {
    await lockedAs('9100000014');
    await syncApi('/v1/supervisor/tasks', { schema: tasksPageSchema });
    expect(useSession.getState().accessToken).toBeUndefined();
    await expect(api('/v1/me')).rejects.toBeInstanceOf(LockedError);
  });

  it("an owner's locked phone does not sync", async () => {
    await lockedAs('9100000012');
    await expect(syncApi('/v1/supervisor/tasks', { schema: tasksPageSchema })).rejects.toBeInstanceOf(LockedError);
    expect(sent).toEqual([]);
  });

  it('unlock during a locked sync: both work, nothing looks stolen', async () => {
    await lockedAs('9100000014');
    const syncing = syncApi('/v1/supervisor/tasks', { schema: tasksPageSchema });
    const unlocking = useSession.getState().unlock();
    await Promise.all([syncing, unlocking]);
    expect(useSession.getState().status).toBe('signedIn');
    // The full session works (not a sync-only token) and the phone was not signed out.
    expect((await api('/v1/me', { schema: meSchema })).name).toBe('Rohit Singh');
    expect(refreshes().every((r) => sent.indexOf(r) >= 0)).toBe(true);
  });

  it("a signed-out phone's locked sync signs it out", async () => {
    await lockedAs('9100000014');
    // The supervisor signs this phone out from another phone (after the 30 s resend wait).
    clock.advance(31_000);
    await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile: '9100000014' } });
    const other = (await mock.transport.request({
      method: 'POST',
      path: '/v1/auth/verify',
      headers: {},
      body: { mobile: '9100000014', code: '123456', deviceId: OTHER_PHONE },
    })).body as { accessToken: string };
    await mock.transport.request({
      method: 'DELETE',
      path: `/v1/devices/${useSession.getState().deviceId}`,
      headers: { authorization: `Bearer ${other.accessToken}` },
    });
    await expect(syncApi('/v1/supervisor/tasks', { schema: tasksPageSchema })).rejects.toBeDefined();
    expect(useSession.getState().status).toBe('signedOut');
  });

  it('unlocked, it is the normal API call', async () => {
    await lockedAs('9100000014');
    await useSession.getState().unlock();
    sent = [];
    await syncApi('/v1/supervisor/tasks', { schema: tasksPageSchema });
    expect(refreshes()).toHaveLength(0);
  });
});
