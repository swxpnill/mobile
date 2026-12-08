// TON-62 PR 2, screen 59: Settings → Security.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { enterAfterVerify } from './enterAfterVerify';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NetworkError, deviceListSchema, type Transport } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { api } from '../src/api/client';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { getAutoLockMs } from '../src/auth/unlock/autoLock';
import { resetConfirmWindow } from '../src/auth/unlock/confirmIdentity';
import { savePin } from '../src/auth/unlock/tonnagePin';
import { SecurityScreen } from '../src/screens/security/SecurityScreen';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { auditA11y } from './a11y/audit';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
}));

const LA = LocalAuthentication as unknown as { authenticateAsync: jest.Mock; getEnrolledLevelAsync: jest.Mock };
const OTHER = '019a4c00-00ff-7000-8000-0000000000e2';
let mock: MockApi;
let clock: ReturnType<typeof createFakeClock>;
let offline = false;
let client: QueryClient;

async function signIn(mobile: string, deviceId?: string, deviceName?: string) {
  const id = deviceId ?? (await useSession.getState().ensureDeviceId());
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  return (
    await mock.transport.request({
      method: 'POST',
      path: '/v1/auth/verify',
      headers: {},
      body: { mobile, code: '123456', deviceId: id, ...(deviceName ? { deviceName } : {}) },
    })
  ).body;
}

const wrap = (ui: ReactElement) =>
  render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <UnitBasisProvider>{ui}</UnitBasisProvider>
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
  const t: Transport = {
    request: (r) => (offline ? Promise.reject(new NetworkError('offline')) : mock.transport.request(r)),
  };
  setTransport(t);
});

describe('SecurityScreen', () => {
  it('shows the phone lock method', async () => {
    await enterAfterVerify(await signIn('9100000012'));
    await wrap(<SecurityScreen />);
    expect(await screen.findByText("Your phone's screen lock")).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Change Tonnage PIN' })).toBeNull();
  });

  it('shows the Tonnage PIN method with the warning and Change PIN', async () => {
    LA.getEnrolledLevelAsync.mockResolvedValue(0);
    await enterAfterVerify(await signIn('9100000014'));
    await savePin('2580', 1);
    await wrap(<SecurityScreen />);
    expect(await screen.findByText('Tonnage PIN')).toBeOnTheScreen();
    expect(screen.getByText('Set a screen lock on your phone for better protection.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Change Tonnage PIN' })).toBeOnTheScreen();
  });

  it('auto-lock choice persists', async () => {
    await enterAfterVerify(await signIn('9100000012'));
    await wrap(<SecurityScreen />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'After 1 minute' }));
    await waitFor(async () => expect(await getAutoLockMs()).toBe(60_000));
    expect(screen.getByRole('radio', { name: 'After 1 minute' })).toBeChecked();
  });

  it('signed-in phones lists this phone and signs out another after confirm', async () => {
    await enterAfterVerify(await signIn('9100000012'));
    clock.advance(31_000); // the 30 s resend wait
    await signIn('9100000012', OTHER, 'Test Phone B');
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
    await enterAfterVerify(await signIn('9100000012'));
    offline = true;
    await wrap(<SecurityScreen />);
    expect(await screen.findByText('Connect to see your phones')).toBeOnTheScreen();
  });

  it('sign out of this phone asks first', async () => {
    await enterAfterVerify(await signIn('9100000012'));
    await wrap(<SecurityScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign out of this phone' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Yes, sign out' }));
    await waitFor(() => expect(useSession.getState().status).toBe('signedOut'));
  });

  it('passes the a11y audit', async () => {
    await enterAfterVerify(await signIn('9100000012'));
    await wrap(<SecurityScreen />);
    await screen.findByText('This phone');
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
  });
});

describe('Settings', () => {
  it('the fingerprint switch is gone; Security opens the new screen', async () => {
    await enterAfterVerify(await signIn('9100000012'));
    await wrap(<SettingsScreen />);
    expect(await screen.findByRole('button', { name: 'Security' })).toBeOnTheScreen();
    expect(screen.queryByRole('switch', { name: 'Fingerprint unlock' })).toBeNull();
  });
});
