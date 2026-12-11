// TON-62 PR 2: a 4-digit Tonnage PIN for plant roles whose phone has no screen lock.
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { enterAfterVerify } from './enterAfterVerify';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { NEED_KEY, PIN_FAILS_KEY, PIN_KEY } from '../src/auth/unlock/storage';
import { resetUnlockForTests, useUnlock } from '../src/auth/unlock/store';
import '../src/auth/unlock/lockInfo'; // the app's root imports it: the rule is remembered at sign-in
import { checkPin, hasPin, savePin } from '../src/auth/unlock/tonnagePin';
import { LockScreen } from '../src/screens/LockScreen';
import { SetPinScreen } from '../src/screens/unlock/SetPinScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { auditA11y } from './a11y/audit';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));

const LA = LocalAuthentication as unknown as { authenticateAsync: jest.Mock; getEnrolledLevelAsync: jest.Mock };
let mock: MockApi;

async function signedInAs(mobile = '9100000014') {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/verify',
    headers: {},
    body: { mobile, code: '123456', deviceId },
  });
  await enterAfterVerify(res.body);
}

async function lockedWithPin(pin = '2580') {
  await signedInAs();
  await savePin(pin, 1);
  resetSessionForTests();
  await useSession.getState().init();
}

const wrap = (ui: React.ReactElement) => render(<ThemeProvider>{ui}</ThemeProvider>);
const press = async (digits: string) => {
  for (const d of digits) await fireEvent.press(screen.getByRole('button', { name: d }));
};

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  resetUnlockForTests();
  jest.clearAllMocks();
  LA.getEnrolledLevelAsync.mockResolvedValue(0); // the phone has no screen lock
  LA.authenticateAsync.mockResolvedValue({ success: true });
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 10, 3, 4, 30)) });
  setTransport(mock.transport);
});

describe('tonnagePin', () => {
  it('round trip', async () => {
    await savePin('2580', 1);
    expect(await hasPin()).toBe(true);
    expect(await checkPin('2580')).toBe('ok');
    const rec = JSON.parse((await SecureStore.getItemAsync(PIN_KEY))!);
    expect(rec).toMatchObject({ v: 1, alg: 'pbkdf2-sha256', iter: 1 });
    expect(JSON.stringify(rec)).not.toContain('2580');
  });

  it('wrong PIN counts down and survives a restart', async () => {
    await signedInAs();
    await savePin('2580', 1);
    expect(await checkPin('1111')).toEqual({ wrong: 4 });
    expect(await SecureStore.getItemAsync(PIN_FAILS_KEY)).toBe('1');
    jest.isolateModules(() => undefined); // the count lives in SecureStore, not in memory
    expect(await checkPin('1112')).toEqual({ wrong: 3 });
    expect(await checkPin('2580')).toBe('ok');
    expect(await SecureStore.getItemAsync(PIN_FAILS_KEY)).toBeNull();
  });

  it('fifth wrong PIN signs out and wipes', async () => {
    await signedInAs();
    await savePin('2580', 1);
    for (let i = 0; i < 4; i += 1) await checkPin('0000');
    expect(await checkPin('0000')).toBe('wiped');
    expect(useSession.getState().status).toBe('signedOut');
    expect(await hasPin()).toBe(false);
  });
});

describe('PIN screens', () => {
  it('unlocks with the Tonnage PIN when the phone has no lock', async () => {
    await SecureStore.setItemAsync(NEED_KEY, 'phone_or_pin');
    await lockedWithPin('2580');
    await SecureStore.setItemAsync(NEED_KEY, 'phone_or_pin');
    await wrap(<LockScreen />);
    await screen.findByText('Enter your Tonnage PIN');
    await press('1111');
    expect(await screen.findByText('4 tries left')).toBeOnTheScreen();
    await press('2580');
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
    expect(LA.authenticateAsync).not.toHaveBeenCalled();
  });

  it('set PIN refuses weak PINs with the reason', async () => {
    await signedInAs();
    const done = jest.fn();
    await wrap(<SetPinScreen mobile="+919100000014" onDone={done} />);
    await press('1234');
    expect(await screen.findByText('Avoid 1234-style runs')).toBeOnTheScreen();
    await press('0014');
    expect(await screen.findByText('Avoid the end of your mobile number')).toBeOnTheScreen();
    expect(await hasPin()).toBe(false);
  });

  it('mismatch starts over, a match saves', async () => {
    await signedInAs();
    const done = jest.fn();
    await wrap(<SetPinScreen mobile="+919100000014" onDone={done} iterations={1} />);
    await press('2580');
    expect(await screen.findByText('Enter it again')).toBeOnTheScreen();
    await press('2581');
    expect(await screen.findByText("The PINs don't match. Start again.")).toBeOnTheScreen();
    await press('2580');
    await press('2580');
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(await checkPin('2580')).toBe('ok');
  });

  it('forgot PIN signs out to email sign-in and keeps nothing', async () => {
    await SecureStore.setItemAsync(NEED_KEY, 'phone_or_pin');
    await lockedWithPin();
    await SecureStore.setItemAsync(NEED_KEY, 'phone_or_pin');
    await wrap(<LockScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Forgot PIN?' }));
    expect(
      screen.getByText('Sign in again with your email and password, then set a new PIN. Your businesses stay as they are.'),
    ).toBeOnTheScreen();
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign in with password' }));
    await waitFor(() => expect(useSession.getState().status).toBe('signedOut'));
    expect(await hasPin()).toBe(false);
  });

  it('a successful phone unlock deletes the Tonnage PIN', async () => {
    await lockedWithPin();
    LA.getEnrolledLevelAsync.mockResolvedValue(1); // a phone lock was set since
    await useUnlock.getState().evaluate();
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
    expect(await hasPin()).toBe(false);
  });

  it('PIN pad keys are big enough and announce progress', async () => {
    await signedInAs();
    await wrap(<SetPinScreen mobile="+919100000014" onDone={jest.fn()} iterations={1} />);
    const key = screen.getByRole('button', { name: '5' });
    expect(key).toHaveStyle({ minHeight: 56 });
    await press('2');
    expect(screen.getByLabelText('PIN digit 1 of 4 entered')).toBeOnTheScreen();
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
  });
});

describe('after the OTP (fresh sign-in)', () => {
  it('a plant role on a phone without a lock must set a PIN; a money role must set a phone lock; with a lock, nothing', async () => {
    await signedInAs('9100000014'); // supervisor
    await useUnlock.getState().checkSetup();
    expect(useUnlock.getState().phase).toBe('set_pin');
    await useSession.getState().signOut();
    resetUnlockForTests();
    await signedInAs('9100000012'); // owner
    await useUnlock.getState().checkSetup();
    expect(useUnlock.getState().phase).toBe('set_phone_lock');
    resetUnlockForTests();
    LA.getEnrolledLevelAsync.mockResolvedValue(3);
    await useUnlock.getState().checkSetup();
    expect(useUnlock.getState().phase).toBe('idle');
    expect(LA.authenticateAsync).not.toHaveBeenCalled(); // the OTP was the unlock
  });

  it('setting the PIN clears the setup step', async () => {
    await signedInAs('9100000014');
    await useUnlock.getState().checkSetup();
    await savePin('2580', 1);
    await useUnlock.getState().checkSetup();
    expect(useUnlock.getState().phase).toBe('idle');
  });
});
