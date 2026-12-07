// TON-62 PR 2: lock after the chosen time in the background; hide the app in recent apps while locked.
import { act, render, screen } from '@testing-library/react-native';
import * as ScreenCapture from 'expo-screen-capture';
import * as SecureStore from 'expo-secure-store';
import { AppState, Text } from 'react-native';
import { resetSessionForTests, useSession } from '../src/auth/session';
import {
  getAutoLockMs,
  setAutoLockMs,
  shouldAutoLock,
  useAutoLock,
  useScreenCaptureWhileLocked,
} from '../src/auth/unlock/autoLock';
import { PrivacyCover } from '../src/auth/unlock/PrivacyCover';
import { BACKGROUNDED_KEY } from '../src/auth/unlock/storage';
import { ThemeProvider } from '../src/theme/ThemeProvider';

const MIN = 60_000;
let listeners: ((s: string) => void)[] = [];
const emit = (s: string) => act(async () => listeners.forEach((l) => l(s)));

function Probe() {
  useAutoLock();
  useScreenCaptureWhileLocked();
  return <Text>probe</Text>;
}

beforeEach(() => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  jest.clearAllMocks();
  listeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, fn) => {
    listeners.push(fn as (s: string) => void);
    return { remove: () => (listeners = listeners.filter((l) => l !== fn)) } as never;
  });
  useSession.setState({ status: 'signedIn', accessToken: 'at', tenantId: 't' });
});

describe('shouldAutoLock', () => {
  it.each([
    [0, 0, true],
    [MIN, MIN - 1, false],
    [MIN, MIN, true],
    [5 * MIN, 5 * MIN - 1, false],
    [5 * MIN, 5 * MIN, true],
    [15 * MIN, 15 * MIN, true],
  ])('auto-lock %i ms, away %i ms → %s', (autoLockMs, away, locks) => {
    expect(shouldAutoLock({ backgroundedAt: 1_000, now: 1_000 + away, autoLockMs })).toBe(locks);
  });
  it('never locks without a background time', () => {
    expect(shouldAutoLock({ backgroundedAt: null, now: 1_000_000, autoLockMs: 0 })).toBe(false);
  });
});

describe('useAutoLock', () => {
  it('locks after the chosen time in the background (default 5 minutes)', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    expect(await getAutoLockMs()).toBe(5 * MIN);
    await render(<Probe />);
    await emit('background');
    expect(await SecureStore.getItemAsync(BACKGROUNDED_KEY)).toBe(String(now));
    now += 4 * MIN;
    await emit('active');
    expect(useSession.getState().status).toBe('signedIn');
    await emit('background');
    now += 5 * MIN;
    await emit('active');
    expect(useSession.getState().status).toBe('locked');
  });

  it('Immediately locks on any return', async () => {
    await setAutoLockMs(0);
    await render(<Probe />);
    await emit('background');
    await emit('active');
    expect(useSession.getState().status).toBe('locked');
  });

  it('a signed-out phone is never locked', async () => {
    await setAutoLockMs(0);
    useSession.setState({ status: 'signedOut', accessToken: undefined });
    await render(<Probe />);
    await emit('background');
    await emit('active');
    expect(useSession.getState().status).toBe('signedOut');
  });

  it('inactive does not lock', async () => {
    await setAutoLockMs(0);
    await render(<Probe />);
    await emit('inactive'); // the OS prompt or a system dialog
    await emit('active');
    expect(useSession.getState().status).toBe('signedIn');
  });

  it('a killed app always starts locked', async () => {
    await SecureStore.setItemAsync('tonnage.session.present', '1');
    resetSessionForTests();
    await useSession.getState().init();
    expect(useSession.getState().status).toBe('locked');
  });

  it('screen capture is blocked only while locked', async () => {
    await render(<Probe />);
    await act(async () => useSession.getState().lock());
    expect(ScreenCapture.preventScreenCaptureAsync).toHaveBeenCalledWith('lock');
    await act(async () => useSession.setState({ status: 'signedIn' }));
    expect(ScreenCapture.allowScreenCaptureAsync).toHaveBeenCalledWith('lock');
  });
});

describe('PrivacyCover', () => {
  it('shows on background and hides on active', async () => {
    await render(
      <ThemeProvider>
        <PrivacyCover />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId('privacy-cover', { includeHiddenElements: true })).toBeNull();
    await emit('background');
    expect(screen.getByTestId('privacy-cover', { includeHiddenElements: true })).toBeOnTheScreen();
    await emit('active');
    expect(screen.queryByTestId('privacy-cover', { includeHiddenElements: true })).toBeNull();
  });
});
