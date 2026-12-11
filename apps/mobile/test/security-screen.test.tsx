// TON-62 PR 2, screen 59: Settings → Security.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { enterAfterVerify } from './enterAfterVerify';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { DEV_PASSWORD, NetworkError, type Transport, type TransportRequest, deviceListSchema } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { api } from '../src/api/client';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { getAutoLockMs } from '../src/auth/unlock/autoLock';
import { resetConfirmWindow } from '../src/auth/unlock/confirmIdentity';
import { savePin } from '../src/auth/unlock/tonnagePin';
import { SecurityScreen } from '../src/screens/security/SecurityScreen';
import { ChangePasswordScreen } from '../src/screens/security/ChangePasswordScreen';
import { ProfileScreen } from '../src/screens/ProfileScreen';
import { ToastHost } from '../src/ui';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { auditA11y } from './a11y/audit';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));

const LA = LocalAuthentication as unknown as { authenticateAsync: jest.Mock; getEnrolledLevelAsync: jest.Mock };
const OTHER = '019a4c00-00ff-7000-8000-0000000000e2';
let mock: MockApi;
let clock: ReturnType<typeof createFakeClock>;
let offline = false;
let client: QueryClient;

const RAHUL = 'rahul.mehta@acme.example'; // owner
const ROHIT = 'rohit.singh@acme.example'; // supervisor
let sent: TransportRequest[];

/** Email sign-in on this phone (or on `deviceId`, another phone). */
async function signIn(email: string, deviceId?: string, deviceName?: string, password = DEV_PASSWORD) {
  const id = deviceId ?? (await useSession.getState().ensureDeviceId());
  const res = await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/login',
    headers: {},
    body: { email, password, deviceId: id, ...(deviceName ? { deviceName } : {}) },
  });
  return res.body;
}

const wrap = (ui: ReactElement) =>
  render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <UnitBasisProvider>{ui}</UnitBasisProvider>
          <ToastHost />
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  resetConfirmWindow();
  jest.clearAllMocks();
  offline = false;
  LA.getEnrolledLevelAsync.mockResolvedValue(3);
  LA.authenticateAsync.mockResolvedValue({ success: true });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { gcTime: Infinity } } });
  clock = createFakeClock(Date.now());
  mock = await createMockApi({ clock });
  sent = [];
  const t: Transport = {
    request: (r) => {
      sent.push(r);
      return offline ? Promise.reject(new NetworkError('offline')) : mock.transport.request(r);
    },
  };
  setTransport(t);
});

// Queries keep a 5-minute cache timer: drop them, or jest waits that long to exit.
afterEach(() => client.clear());

describe('SecurityScreen', () => {
  it('shows the phone lock method', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await wrap(<SecurityScreen />);
    expect(await screen.findByText("Your phone's screen lock")).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Change Tonnage PIN' })).toBeNull();
  });

  it('shows the Tonnage PIN method with the warning and Change PIN', async () => {
    LA.getEnrolledLevelAsync.mockResolvedValue(0);
    await enterAfterVerify(await signIn(ROHIT));
    await savePin('2580', 1);
    await wrap(<SecurityScreen />);
    expect(await screen.findByText('Tonnage PIN')).toBeOnTheScreen();
    expect(screen.getByText('Set a screen lock on your phone for better protection.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Change Tonnage PIN' })).toBeOnTheScreen();
  });

  it('auto-lock choice persists', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await wrap(<SecurityScreen />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'After 1 minute' }));
    await waitFor(async () => expect(await getAutoLockMs()).toBe(60_000));
    expect(screen.getByRole('radio', { name: 'After 1 minute' })).toBeChecked();
  });

  it('signed-in phones lists this phone and signs out another after confirm', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await signIn(RAHUL, OTHER, 'Test Phone B');
    await wrap(<SecurityScreen />);
    const other = await screen.findByText('Test Phone B');
    expect(screen.getByText('This phone')).toBeOnTheScreen();
    const row = within(other.parent!.parent as never);
    await fireEvent.press(row.getByRole('button', { name: 'Sign out Test Phone B' }));
    expect(LA.authenticateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ promptMessage: "Confirm it's you to sign out that phone" }),
    );
    await waitFor(() => expect(screen.queryByText('Test Phone B')).toBeNull());
    const left = await api('/v1/devices', { schema: deviceListSchema });
    expect(left.items).toHaveLength(1);
  });

  it('offline shows the note', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    offline = true;
    await wrap(<SecurityScreen />);
    expect(await screen.findByText('Connect to see your phones')).toBeOnTheScreen();
  });

  it('sign out of this phone asks first', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await wrap(<SecurityScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign out of this phone' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Yes, sign out' }));
    await waitFor(() => expect(useSession.getState().status).toBe('signedOut'));
  });

  it('passes the a11y audit', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await wrap(<SecurityScreen />);
    await screen.findByText('This phone');
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
  });
});

describe('Settings', () => {
  it('the fingerprint switch is gone; Security opens the new screen', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await wrap(<SettingsScreen />);
    expect(await screen.findByRole('button', { name: 'Security' })).toBeOnTheScreen();
    expect(screen.queryByRole('switch', { name: 'Fingerprint unlock' })).toBeNull();
  });
});

describe('Account (email, mobile, password)', () => {
  it('Security shows the email read-only and the mobile; Change password asks Confirm it’s you first', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await wrap(<SecurityScreen />);
    expect(await screen.findByText('rahul.mehta@acme.example')).toBeOnTheScreen();
    expect(screen.getByText('+91 91000 00012')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Email')).toBeNull(); // not editable
    LA.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
    await fireEvent.press(screen.getByRole('button', { name: 'Change password' }));
    await waitFor(() =>
      expect(LA.authenticateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ promptMessage: "Confirm it's you to change your password" }),
      ),
    );
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(await screen.findByText('Not confirmed. Nothing was changed.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Change password' }));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/change-password'));
  });

  it('changing the password signs out the other phone and says so; the old password stops working', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await signIn(RAHUL, OTHER, 'Test Phone B');
    await wrap(<ChangePasswordScreen />);
    await fireEvent.changeText(screen.getByLabelText('Current password'), DEV_PASSWORD);
    await fireEvent.changeText(screen.getByLabelText('New password'), 'steel-raipur-26');
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'steel-raipur-26');
    await fireEvent.press(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByText('Password changed. Signed out on 1 other phone.')).toBeOnTheScreen();
    expect(mockRouter.back).toHaveBeenCalled();
    expect(useSession.getState().status).toBe('signedIn'); // this phone stays signed in
    const left = await api('/v1/devices', { schema: deviceListSchema });
    expect(left.items).toHaveLength(1);
    const old = (await signIn(RAHUL, OTHER, undefined, DEV_PASSWORD)) as { code?: string };
    expect(old.code).toBe('INVALID_CREDENTIALS');
  });

  it('a wrong current password says so under the field, sends once and keeps the person signed in', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await wrap(<ChangePasswordScreen />);
    await fireEvent.changeText(screen.getByLabelText('Current password'), 'not-my-password-1');
    await fireEvent.changeText(screen.getByLabelText('New password'), 'steel-raipur-26');
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'steel-raipur-26');
    await fireEvent.press(screen.getByRole('button', { name: 'Save new password' }));
    expect(await screen.findByText('That’s not your current password.')).toBeOnTheScreen();
    expect(sent.filter((r) => r.path === '/v1/auth/password/change')).toHaveLength(1);
    expect(sent.filter((r) => r.path === '/v1/auth/refresh')).toHaveLength(0);
    expect(useSession.getState().status).toBe('signedIn');
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it('the new password must pass the rules and match before Save', async () => {
    await enterAfterVerify(await signIn(RAHUL));
    await wrap(<ChangePasswordScreen />);
    await fireEvent.changeText(screen.getByLabelText('Current password'), DEV_PASSWORD);
    await fireEvent.changeText(screen.getByLabelText('New password'), 'short');
    expect(screen.getByRole('button', { name: 'Save new password' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('New password'), 'steel-raipur-26');
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'steel-raipur-27');
    expect(screen.getByRole('button', { name: 'Save new password' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'steel-raipur-26');
    expect(screen.getByRole('button', { name: 'Save new password' })).toBeEnabled();
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
  });

  it('Profile: the supervisor edits the mobile, it saves and shows the new number', async () => {
    await enterAfterVerify(await signIn(ROHIT));
    await wrap(<ProfileScreen />);
    expect(await screen.findByText('rohit.singh@acme.example')).toBeOnTheScreen();
    expect(screen.getByText('+91 91000 00014')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Change mobile number' }));
    await fireEvent.changeText(await screen.findByLabelText('Mobile number'), '98260 12345');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('+91 98260 12345')).toBeOnTheScreen();
    const patch = sent.filter((r) => r.path === '/v1/me/person');
    expect(patch).toHaveLength(1);
    expect(patch[0]!.body).toEqual({ mobile: '+919826012345' });
  });

  it('Profile: a wrong mobile is refused on the phone, nothing is sent', async () => {
    await enterAfterVerify(await signIn(ROHIT));
    await wrap(<ProfileScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Change mobile number' }));
    await fireEvent.changeText(await screen.findByLabelText('Mobile number'), '12345');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a 10-digit mobile number')).toBeOnTheScreen();
    expect(sent.filter((r) => r.path === '/v1/me/person')).toHaveLength(0);
  });
});
