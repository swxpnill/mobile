import type { PushMessage } from '@tonnage/shared';
import type { PushChannel } from '../src/notifications/pushChannel';

/** B4 Task 9: the real-mode push channel (Ruling 14). */

type Listener = (n: { request: { content: { data: unknown } } }) => void;
const mocked = {
  getExpoPushTokenAsync: jest.fn(),
  addNotificationReceivedListener: jest.fn(),
};
let listeners: Listener[] = [];

/** `getPushChannel` from a fresh module graph, with the API mode read from the environment. */
async function channelIn(mode: 'http' | 'mock'): Promise<PushChannel> {
  const before = process.env.EXPO_PUBLIC_API_MODE;
  process.env.EXPO_PUBLIC_API_MODE = mode;
  try {
    let mod!: typeof import('../src/notifications/pushChannel');
    jest.isolateModules(() => {
      // The isolated registry gets its own expo-notifications: this test's fakes.
      jest.doMock('expo-notifications', () => ({
        getExpoPushTokenAsync: (...a: unknown[]) => mocked.getExpoPushTokenAsync(...a),
        addNotificationReceivedListener: (...a: unknown[]) => mocked.addNotificationReceivedListener(...a),
      }));
      mod = jest.requireActual('../src/notifications/pushChannel');
    });
    return await mod.getPushChannel();
  } finally {
    process.env.EXPO_PUBLIC_API_MODE = before;
  }
}

beforeEach(() => {
  listeners = [];
  mocked.getExpoPushTokenAsync = jest.fn(async () => ({ type: 'expo', data: 'ExponentPushToken[x]' }));
  mocked.addNotificationReceivedListener = jest.fn((fn: Listener) => {
    listeners.push(fn);
    return { remove: () => (listeners = listeners.filter((l) => l !== fn)) };
  });
});

const sync: PushMessage['message'] = { type: 'sync', reason: 'tasks' };

describe('the push channel (B4 Task 9)', () => {
  it('http mode: the Expo push token', async () => {
    const ch = await channelIn('http');
    expect(ch.token('device-1')).toBe('ExponentPushToken[x]');
  });

  it('http mode where there is no remote push (Expo Go): no token', async () => {
    mocked.getExpoPushTokenAsync = jest.fn(async () => {
      throw new Error('remote push is not supported in Expo Go');
    });
    const ch = await channelIn('http');
    expect(ch.token('device-1')).toBeNull();
  });

  it('http mode: a received push that parses reaches the subscriber; anything else is ignored; unsubscribe stops it', async () => {
    const ch = await channelIn('http');
    const got: PushMessage['message'][] = [];
    const off = ch.subscribe('ExponentPushToken[x]', (m) => got.push(m));
    for (const l of listeners) l({ request: { content: { data: sync } } });
    for (const l of listeners) l({ request: { content: { data: { type: 'alert', notification: { nope: true } } } } });
    for (const l of listeners) l({ request: { content: { data: null } } });
    expect(got).toEqual([sync]);
    off();
    expect(listeners).toEqual([]);
  });

  it('mock mode is unchanged: mock:{deviceId}', async () => {
    const ch = await channelIn('mock');
    expect(ch.token('device-1')).toBe('mock:device-1');
    expect(mocked.getExpoPushTokenAsync).not.toHaveBeenCalled();
  });
});
