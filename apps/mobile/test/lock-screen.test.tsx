// TON-62 PR 2: Tonnage unlocks with the phone's own lock (face, fingerprint, or the phone's PIN).
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { enterAfterVerify } from './enterAfterVerify';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { AppState, Linking } from 'react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { LockedError, api } from '../src/api/client';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import '../src/auth/unlock/lockInfo'; // the app's root imports it: the rule is remembered at sign-in
import { openWhenUnlocked } from '../src/auth/unlock/pendingLink';
import { NEED_KEY } from '../src/auth/unlock/storage';
import { resetUnlockForTests } from '../src/auth/unlock/store';
import { LockScreen } from '../src/screens/LockScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { auditA11y } from './a11y/audit';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));

const LA = LocalAuthentication as unknown as {
  authenticateAsync: jest.Mock;
  getEnrolledLevelAsync: jest.Mock;
};
let mock: MockApi;
let appStateListener: ((s: string) => void) | undefined;

async function lockedAs(mobile: string, need: 'phone_lock_required' | 'phone_or_pin') {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/verify',
    headers: {},
    body: { mobile, code: '123456', deviceId },
  });
  await enterAfterVerify(res.body);
  await SecureStore.setItemAsync(NEED_KEY, need);
  resetSessionForTests(); // the app was killed
  await useSession.getState().init();
}

const mount = () =>
  render(
    <ThemeProvider>
      <LockScreen />
    </ThemeProvider>,
  );

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  resetUnlockForTests();
  jest.clearAllMocks();
  LA.getEnrolledLevelAsync.mockResolvedValue(3); // BIOMETRIC_STRONG
  LA.authenticateAsync.mockResolvedValue({ success: true });
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 10, 3, 4, 30)) });
  setTransport(mock.transport);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, fn) => {
    appStateListener = fn as (s: string) => void;
    return { remove: jest.fn() } as never;
  });
});

describe('LockScreen (canvas 58)', () => {
  it('asks the phone on mount and unlocks on success', async () => {
    await lockedAs('9100000012', 'phone_lock_required');
    await mount();
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
    expect(LA.authenticateAsync).toHaveBeenCalledWith(expect.objectContaining({ disableDeviceFallback: false }));
  });

  it('cancel stays locked with Unlock to retry', async () => {
    await lockedAs('9100000012', 'phone_lock_required');
    LA.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
    await mount();
    expect(await screen.findByRole('button', { name: 'Unlock' })).toBeOnTheScreen();
    expect(useSession.getState().status).toBe('locked');
    await fireEvent.press(screen.getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
  });

  it('OS lockout shows the lockout line', async () => {
    await lockedAs('9100000012', 'phone_lock_required');
    LA.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'lockout' });
    await mount();
    expect(await screen.findByText("Too many tries. Use your phone's PIN, or wait and try again.")).toBeOnTheScreen();
    expect(useSession.getState().status).toBe('locked');
  });

  it('lock removed: money role → set_phone_lock', async () => {
    await lockedAs('9100000012', 'phone_lock_required');
    LA.getEnrolledLevelAsync.mockResolvedValue(0); // NONE
    await mount();
    expect(await screen.findByText('Set a screen lock to use Tonnage')).toBeOnTheScreen();
    expect(LA.authenticateAsync).not.toHaveBeenCalled();
    expect(useSession.getState().status).toBe('locked');
  });

  it('lock removed: plant role without a Tonnage PIN → signed out to OTP', async () => {
    await lockedAs('9100000014', 'phone_or_pin');
    LA.getEnrolledLevelAsync.mockResolvedValue(0);
    await mount();
    await waitFor(() => expect(useSession.getState().status).toBe('signedOut'));
  });

  it('set screen lock: Open phone settings, and coming back with a lock prompts', async () => {
    await lockedAs('9100000012', 'phone_lock_required');
    LA.getEnrolledLevelAsync.mockResolvedValue(0);
    const intent = jest.spyOn(Linking, 'sendIntent').mockResolvedValue(undefined);
    await mount();
    await fireEvent.press(await screen.findByRole('button', { name: 'Open phone settings' }));
    expect(intent).toHaveBeenCalledWith('android.settings.SECURITY_SETTINGS');
    LA.getEnrolledLevelAsync.mockResolvedValue(1); // SECRET: a PIN was set
    await act(async () => appStateListener?.('active'));
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
  });

  it('the lock screen and the set-lock screen pass the a11y audit', async () => {
    await lockedAs('9100000012', 'phone_lock_required');
    LA.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
    const view = await mount();
    await screen.findByRole('button', { name: 'Unlock' });
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
    await view.unmount();
    resetUnlockForTests();
    LA.getEnrolledLevelAsync.mockResolvedValue(0);
    await mount();
    await screen.findByText('Set a screen lock to use Tonnage');
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
  });
});

describe('nothing runs past the lock', () => {
  it('api refuses while locked, without a request', async () => {
    await lockedAs('9100000012', 'phone_lock_required');
    const request = jest.fn();
    setTransport({ request });
    await expect(api('/v1/me')).rejects.toBeInstanceOf(LockedError);
    expect(request).not.toHaveBeenCalled();
  });

  it('a deep link waits behind the lock', async () => {
    await lockedAs('9100000012', 'phone_lock_required');
    const open = jest.fn();
    openWhenUnlocked('/orders/1', open);
    expect(open).not.toHaveBeenCalled();
    await useSession.getState().unlock();
    expect(open).toHaveBeenCalledWith('/orders/1');
    openWhenUnlocked('/orders/2', open); // unlocked: at once
    expect(open).toHaveBeenLastCalledWith('/orders/2');
  });
});

describe('the lock rule is remembered from the session', () => {
  it('signing in remembers the strictest rule and who it is', async () => {
    const { readNeed, readPerson } = jest.requireActual('../src/auth/unlock/storage');
    const deviceId = await useSession.getState().ensureDeviceId();
    const verify = async (mobile: string) => {
      await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
      return (await mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } })).body;
    };
    await enterAfterVerify(await verify('9100000014')); // a supervisor
    expect(await readNeed()).toBe('phone_or_pin');
    expect(await readPerson()).toEqual({ name: 'Rohit Singh', mobile: '+919100000014' });
    await useSession.getState().signOut();
    await enterAfterVerify(await verify('9100000012')); // the owner
    expect(await readNeed()).toBe('phone_lock_required');
  });

  it('becoming a money role tightens the rule at once', async () => {
    const { readNeed, rememberSession } = {
      ...jest.requireActual('../src/auth/unlock/storage'),
      ...jest.requireActual('../src/auth/unlock/lockInfo'),
    };
    await rememberSession({ person: { id: 'p', mobile: '+919100000014', name: 'Rohit Singh' }, tenants: [{ role: 'supervisor' }], invitations: [] });
    expect(await readNeed()).toBe('phone_or_pin');
    await rememberSession({ person: { id: 'p', mobile: '+919100000014', name: 'Rohit Singh' }, tenants: [{ role: 'supervisor' }, { role: 'city_staff' }], invitations: [] });
    expect(await readNeed()).toBe('phone_lock_required');
  });
});
