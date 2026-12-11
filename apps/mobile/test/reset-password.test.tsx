// TON-65 PR 2, Task 11: E4 Forgot password and E5 Set a new password.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  DEV_PASSWORD,
  NetworkError,
  type Transport,
  type TransportRequest,
  type TransportResponse,
} from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { setMockApi, setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { setDevicePrefs } from '../src/prefs/device';
import { ForgotPasswordScreen } from '../src/screens/auth/ForgotPasswordScreen';
import { ResetPasswordScreen } from '../src/screens/auth/ResetPasswordScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { darkTokens, lightTokens } from '../src/theme/tokens';
import { ToastHost } from '../src/ui/Toast';
import { auditA11y } from './a11y/audit';
import { collectColors, palette } from './palette';

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
};
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));

const T0 = Date.UTC(2026, 11, 10, 4, 30);
const RAHUL = 'rahul.mehta@acme.example';
const NEW_PASSWORD = 'bilet-billet-2026';
const OTHER_PHONE = '019a4c00-00ff-7000-8000-00000000000d';

let mock: MockApi;
let clock: ReturnType<typeof createFakeClock>;
let sent: TransportRequest[];
let hold: Promise<void> | null;
let failNext: Error | null;
/** When set, the next request is answered with this instead of reaching the mock (an API-only answer). */
let replyNext: TransportResponse | null;

const wrap = (ui: ReactElement) =>
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { mutations: { gcTime: Infinity, retry: false } } })
        }
      >
        <ThemeProvider>
          {ui}
          <ToastHost />
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );

const of = (path: string) => sent.filter((r) => r.path === path);
const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const call = (path: string, body: unknown) =>
  mock.transport.request({ method: 'POST', path, headers: {}, body });

/** E5 for `email` after a real forgot from this phone (the mock has mailed a reset code). */
async function forgotThenReset(email = RAHUL) {
  const deviceId = await useSession.getState().ensureDeviceId();
  expect((await call('/v1/auth/password/forgot', { email, deviceId })).status).toBe(202);
  mockParams = { email, sentAt: String(T0), wait: '30' };
  await wrap(<ResetPasswordScreen />);
}

async function fillE5(code = '123456', password = NEW_PASSWORD, confirm = password) {
  await fireEvent.changeText(screen.getByTestId('code'), code);
  await type('New password', password);
  await type('Confirm new password', confirm);
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockRouter.canGoBack.mockReturnValue(true);
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  mockParams = {};
  sent = [];
  hold = null;
  failNext = null;
  replyNext = null;
  jest.spyOn(Date, 'now').mockReturnValue(T0);
  clock = createFakeClock(T0);
  mock = await createMockApi({ clock });
  const t: Transport = {
    request: async (r) => {
      sent.push(r);
      if (failNext) {
        const e = failNext;
        failNext = null;
        throw e;
      }
      if (replyNext) {
        const res = replyNext;
        replyNext = null;
        return res;
      }
      if (hold && (r.path === '/v1/auth/password/forgot' || r.path === '/v1/auth/password/reset'))
        await hold;
      return mock.transport.request(r);
    },
  };
  setMockApi(mock);
  setTransport(t);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  setTransport(null);
  setMockApi(null);
});

describe('E4 Forgot password', () => {
  it('shows the canvas copy, filled from Sign in', async () => {
    mockParams = { email: RAHUL };
    await wrap(<ForgotPasswordScreen />);
    expect(screen.getByRole('header', { name: 'Forgot your password?' })).toBeOnTheScreen();
    expect(
      screen.getByText('Enter your email. We’ll send a code to set a new password.'),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Email')).toHaveDisplayValue(RAHUL);
    expect(
      screen.getByText(
        'If an account uses this email, the code arrives within a minute. Your PIN and fingerprint on this phone stay as they are.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Send code' })).toBeEnabled();
  });

  it('Send code waits for an email', async () => {
    await wrap(<ForgotPasswordScreen />);
    expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
    await type('Email', 'rahul@');
    expect(screen.getByRole('button', { name: 'Send code' })).toBeDisabled();
  });

  it('an email with no account still moves on to E5, exactly like a real one', async () => {
    await wrap(<ForgotPasswordScreen />);
    await type('Email', '  Nobody.Here@Example.com ');
    await press('Send code');
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
    expect(of('/v1/auth/password/forgot')).toHaveLength(1);
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/reset-password',
      params: { email: 'nobody.here@example.com', sentAt: String(T0), wait: '30' },
    });
  });

  it('two presses send one request', async () => {
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    mockParams = { email: RAHUL };
    await wrap(<ForgotPasswordScreen />);
    await press('Send code');
    await press('Send code');
    await fireEvent(screen.getByLabelText('Email'), 'submitEditing');
    await act(async () => release());
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
    expect(of('/v1/auth/password/forgot')).toHaveLength(1);
  });

  it('too many requests says when to try again and stays', async () => {
    replyNext = {
      status: 429,
      headers: { 'retry-after': '1740' },
      body: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in a minute' },
    };
    mockParams = { email: RAHUL };
    await wrap(<ForgotPasswordScreen />);
    await press('Send code');
    expect(await screen.findByText('Too many tries. Try again in 29 min.')).toBeOnTheScreen();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('offline says so and stays', async () => {
    failNext = new NetworkError('offline');
    mockParams = { email: RAHUL };
    await wrap(<ForgotPasswordScreen />);
    await press('Send code');
    expect(
      await screen.findByText("Can't reach the server. Check your connection and try again."),
    ).toBeOnTheScreen();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('Back to sign in', async () => {
    await wrap(<ForgotPasswordScreen />);
    await press('Back to sign in');
    expect(mockRouter.back).toHaveBeenCalled();
  });
});

describe('E5 Set a new password', () => {
  it('shows the canvas copy and the warning about other phones', async () => {
    await forgotThenReset();
    expect(screen.getByRole('header', { name: 'Set a new password' })).toBeOnTheScreen();
    expect(screen.getByText(RAHUL)).toBeOnTheScreen();
    expect(
      screen.getByText(
        'For safety, you’ll be signed out on your other phones. This phone stays signed in.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByText('Expires in 10:00')).toBeOnTheScreen();
    expect(screen.getByText('· Resend in 0:30')).toBeOnTheScreen();
  });

  it('Save waits for a full code, a good password and a matching confirmation', async () => {
    await forgotThenReset();
    const save = screen.getByRole('button', { name: 'Save new password' });
    await fillE5('12345');
    expect(save).toBeDisabled();
    await fillE5('123456', 'password1');
    expect(save).toBeDisabled(); // common
    await fillE5('123456', 'rahul.mehta-2026');
    expect(save).toBeDisabled(); // the email's own name
    expect(screen.getByTestId('rule.personal')).toBeOnTheScreen();
    await fillE5('123456', NEW_PASSWORD, `${NEW_PASSWORD}!`);
    expect(save).toBeDisabled();
    await fillE5();
    expect(save).toBeEnabled();
    expect(screen.queryByTestId(/^rule\.personal/)).toBeNull();
  });

  it('a reset signs this phone in, says so, and signs the other phone out', async () => {
    const other = await call('/v1/auth/login', {
      email: RAHUL,
      password: DEV_PASSWORD,
      deviceId: OTHER_PHONE,
    });
    expect(other.status).toBe(200);
    const otherRefresh = (other.body as { refreshToken: string }).refreshToken;
    await forgotThenReset();
    await fillE5();
    await press('Save new password');
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'));
    expect(useSession.getState().status).toBe('signedIn');
    expect(of('/v1/auth/password/reset')).toHaveLength(1);
    expect(
      await screen.findByText('Password changed. Signed out on 1 other phone.'),
    ).toBeOnTheScreen();
    const refresh = await call('/v1/auth/refresh', {
      refreshToken: otherRefresh,
      deviceId: OTHER_PHONE,
    });
    expect(refresh.status).toBe(401);
  });

  it('afterwards the old password fails and the new one signs in', async () => {
    await forgotThenReset();
    await fillE5();
    await press('Save new password');
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'));
    await act(async () => useSession.getState().signOut());
    const deviceId = await useSession.getState().ensureDeviceId();
    const old = await call('/v1/auth/login', { email: RAHUL, password: DEV_PASSWORD, deviceId });
    expect(old.status).toBe(401);
    const fresh = await call('/v1/auth/login', { email: RAHUL, password: NEW_PASSWORD, deviceId });
    expect(fresh.status).toBe(200);
  });

  it('the old password as new unticks "Different from your old password" until it is changed', async () => {
    await forgotThenReset();
    await fillE5('123456', DEV_PASSWORD);
    expect(screen.getByTestId('rule.same.met')).toBeOnTheScreen();
    await press('Save new password');
    expect(await screen.findByTestId('rule.same')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Save new password' })).toBeDisabled();
    expect(screen.getByTestId('code')).toHaveDisplayValue('123456'); // the code was not spent
    expect(useSession.getState().status).not.toBe('signedIn');
    await type('New password', NEW_PASSWORD);
    await type('Confirm new password', NEW_PASSWORD);
    expect(screen.getByTestId('rule.same.met')).toBeOnTheScreen();
    await press('Save new password');
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'));
  });

  it('a wrong code says so, empties the boxes and keeps the password', async () => {
    await forgotThenReset();
    await fillE5('000000');
    await press('Save new password');
    expect(await screen.findByText('That code is not right. Try again.')).toBeOnTheScreen();
    expect(screen.getByTestId('code')).toHaveDisplayValue('');
    expect(screen.getByLabelText('New password')).toHaveDisplayValue(NEW_PASSWORD);
  });

  it('an email with no account never resets, whatever the code', async () => {
    await forgotThenReset('nobody.here@example.com');
    await fillE5();
    await press('Save new password');
    expect(await screen.findByText('That code is not right. Try again.')).toBeOnTheScreen();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('two presses send one reset', async () => {
    await forgotThenReset();
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    await fillE5();
    await press('Save new password');
    await press('Save new password');
    await fireEvent(screen.getByLabelText('Confirm new password'), 'submitEditing');
    await act(async () => release());
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledTimes(1));
    expect(of('/v1/auth/password/reset')).toHaveLength(1);
  });

  it('Resend appears after the wait, asks again and restarts the countdowns', async () => {
    await forgotThenReset();
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
    jest.spyOn(Date, 'now').mockReturnValue(T0 + 31_000);
    clock.advance(31_000);
    await act(async () => void (await new Promise((r) => setTimeout(r, 1100))));
    await press('Resend');
    await waitFor(() => expect(of('/v1/auth/password/forgot')).toHaveLength(1));
    expect(await screen.findByText('Expires in 10:00')).toBeOnTheScreen();
    expect(screen.getByText('· Resend in 0:30')).toBeOnTheScreen();
  });

  it('Back returns to E4, or opens it filled after a cold start', async () => {
    await forgotThenReset();
    await press('Back');
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    mockRouter.canGoBack.mockReturnValue(false);
    await press('Back');
    expect(mockRouter.replace).toHaveBeenCalledWith({
      pathname: '/forgot-password',
      params: { email: RAHUL },
    });
  });
});

describe('E4 and E5: accessibility and theme', () => {
  const states: [string, () => Promise<void>][] = [
    [
      'forgot password',
      async () => {
        mockParams = { email: RAHUL };
        await wrap(<ForgotPasswordScreen />);
      },
    ],
    ['set a new password', () => forgotThenReset()],
    [
      'set a new password, old password refused',
      async () => {
        await forgotThenReset();
        await fillE5('123456', DEV_PASSWORD);
        await press('Save new password');
        await screen.findByTestId('rule.same');
      },
    ],
  ];

  it.each(states)('%s passes the a11y audit', async (_name, show) => {
    await show();
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
  });

  it.each(['dark', 'light'] as const)('%s theme: only palette colours', async (scheme) => {
    await setDevicePrefs({ themeMode: scheme });
    const t = scheme === 'dark' ? darkTokens : lightTokens;
    const allowed = palette(scheme);
    const stray: string[] = [];
    for (const [name, show] of states) {
      await show();
      const used = collectColors(screen.toJSON());
      expect(used.has(t.tx)).toBe(true);
      for (const [c, where] of used) if (!allowed.has(c)) stray.push(`${name}: ${c} (${where})`);
      await screen.unmount();
      resetSessionForTests();
      mock = await createMockApi({ clock: createFakeClock(T0) });
      setMockApi(mock);
    }
    expect(stray).toEqual([]);
  });
});
