// TON-65 PR 2, Task 9: 47 Get started and E1 Sign in (email + password).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEV_PASSWORD, NetworkError, type Transport, type TransportRequest } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import Index from '../app/index';
import { setMockApi, setTransport } from '../src/api/transport';
import { getLastEmail, setLastEmail } from '../src/auth/lastEmail';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { setDevicePrefs } from '../src/prefs/device';
import { lockMinutes } from '../src/screens/auth/authTime';
import { EmailSignInScreen, refusalFor } from '../src/screens/auth/EmailSignInScreen';
import { ApiError } from '../src/api/client';
import { GetStartedScreen } from '../src/screens/auth/GetStartedScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { darkTokens, lightTokens } from '../src/theme/tokens';
import { auditA11y } from './a11y/audit';
import { collectColors, palette } from './palette';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => mockParams,
    Redirect: ({ href }: { href: string }) => <Text testID="redirect">{href}</Text>,
  };
});

const RAHUL = 'rahul.mehta@acme.example';
const DEVICE = '019a4c00-00ff-7000-8000-00000000000b';

let mock: MockApi;
let sent: TransportRequest[];
/** When set, the next login waits for this promise (a slow network). */
let hold: Promise<void> | null;
let failNext: Error | null;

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
        <ThemeProvider>{ui}</ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );

const logins = () => sent.filter((r) => r.path === '/v1/auth/login');
const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));

/** Wrong passwords straight at the mock (as another phone would send them). */
async function failLogins(n: number, email = RAHUL) {
  for (let i = 0; i < n; i++) {
    await mock.transport.request({
      method: 'POST',
      path: '/v1/auth/login',
      headers: {},
      body: { email, password: 'not-the-password', deviceId: DEVICE },
    });
  }
}

async function signInWith(email: string, password: string) {
  await type('Email', email);
  await type('Password', password);
  await press('Sign in');
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  mockParams = {};
  sent = [];
  hold = null;
  failNext = null;
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 11, 10, 4, 30)) });
  const t: Transport = {
    request: async (r) => {
      sent.push(r);
      if (failNext) {
        const e = failNext;
        failNext = null;
        throw e;
      }
      if (hold && r.path === '/v1/auth/login') await hold;
      return mock.transport.request(r);
    },
  };
  setMockApi(mock);
  setTransport(t);
});

afterEach(() => {
  setTransport(null);
  setMockApi(null);
});

describe('47 Get started', () => {
  it('offers Create an account and Sign in with the canvas copy, and no Google button yet', async () => {
    await wrap(<GetStartedScreen />);
    expect(
      screen.getByRole('header', { name: 'Sign in or create your business' }),
    ).toBeOnTheScreen();
    expect(
      screen.getByText('Sign in with your email, or create an account in a minute.'),
    ).toBeOnTheScreen();
    expect(
      screen.getByText(/are invited by email — create your account with that same email\./),
    ).toBeOnTheScreen();
    expect(
      screen.getByText('By continuing you agree to the Terms and Privacy Policy.'),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
    await press('Create an account');
    expect(mockRouter.push).toHaveBeenLastCalledWith('/create-account');
    await press('Sign in');
    expect(mockRouter.push).toHaveBeenLastCalledWith('/sign-in');
  });

  it('is where a signed-out app opens', async () => {
    await wrap(<Index />);
    expect(screen.getByTestId('redirect').props.children).toBe('/get-started');
  });
});

describe('E1 Sign in', () => {
  it('prefills the email last used on this phone', async () => {
    await setLastEmail(RAHUL);
    await wrap(<EmailSignInScreen />);
    await waitFor(() => expect(screen.getByLabelText('Email')).toHaveDisplayValue(RAHUL));
    expect(screen.getByLabelText('Password')).toHaveDisplayValue('');
  });

  it('the sample owner signs in by email and lands in the business; the email is remembered', async () => {
    await wrap(<EmailSignInScreen />);
    await signInWith('  Rahul.Mehta@ACME.example ', DEV_PASSWORD);
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
    expect(logins()).toHaveLength(1);
    expect(logins()[0]!.body).toMatchObject({ email: RAHUL, password: DEV_PASSWORD });
    expect(await getLastEmail()).toBe(RAHUL);
  });

  it('a wrong password says how many tries are left (9 after the first)', async () => {
    await wrap(<EmailSignInScreen />);
    await signInWith(RAHUL, 'steel-raipur-26');
    expect(await screen.findByText('Email or password is incorrect.')).toBeOnTheScreen();
    expect(screen.getByText('9 tries left before a 15-minute pause.')).toBeOnTheScreen();
    expect(screen.getByRole('alert')).toBeOnTheScreen();
    expect(['signedIn', 'person']).not.toContain(useSession.getState().status);
  });

  it('the last try before the pause is singular', async () => {
    await failLogins(8);
    await wrap(<EmailSignInScreen />);
    await signInWith(RAHUL, 'steel-raipur-26');
    expect(await screen.findByText('1 try left before a 15-minute pause.')).toBeOnTheScreen();
  });

  it('the tenth wrong password locks for 15 min (from Retry-After)', async () => {
    await failLogins(9);
    await wrap(<EmailSignInScreen />);
    await signInWith(RAHUL, 'steel-raipur-26');
    expect(await screen.findByText('Too many tries.')).toBeOnTheScreen();
    expect(screen.getByText('Try again in 15 min, or reset your password.')).toBeOnTheScreen();
    expect(screen.queryByText('Email or password is incorrect.')).toBeNull();
  });

  it('unverified login routes to verify', async () => {
    const email = 'meera.kumar@kumar.example';
    const password = 'billet-yard-2026';
    await mock.transport.request({
      method: 'POST',
      path: '/v1/auth/register',
      headers: {},
      body: { name: 'Meera Kumar', email, mobile: '9900000077', password, deviceId: DEVICE },
    });
    await wrap(<EmailSignInScreen />);
    await signInWith(email, password);
    await waitFor(() =>
      expect(mockRouter.push).toHaveBeenCalledWith({
        pathname: '/verify-email',
        params: { email, from: 'sign-in' },
      }),
    );
    expect(['signedIn', 'person']).not.toContain(useSession.getState().status);
  });

  it('the submit button ignores a second press while busy', async () => {
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    await wrap(<EmailSignInScreen />);
    await type('Email', RAHUL);
    await type('Password', DEV_PASSWORD);
    const button = screen.getByRole('button', { name: 'Sign in' });
    await fireEvent.press(button);
    await fireEvent.press(button);
    await fireEvent(screen.getByLabelText('Password'), 'submitEditing');
    await act(async () => release());
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
    expect(logins()).toHaveLength(1);
  });

  it('Sign in waits for an email and a password', async () => {
    await wrap(<EmailSignInScreen />);
    const button = screen.getByRole('button', { name: 'Sign in' });
    expect(button).toBeDisabled();
    await type('Email', 'rahul.mehta@');
    await type('Password', DEV_PASSWORD);
    expect(button).toBeDisabled();
    await type('Email', RAHUL);
    expect(button).toBeEnabled();
  });

  it('a password shorter than any real one is refused here, without a request', async () => {
    await wrap(<EmailSignInScreen />);
    await signInWith(RAHUL, 'short');
    expect(await screen.findByText('Email or password is incorrect.')).toBeOnTheScreen();
    expect(logins()).toHaveLength(0);
  });

  it('offline says so and keeps what was typed', async () => {
    failNext = new NetworkError('offline');
    await wrap(<EmailSignInScreen />);
    await signInWith(RAHUL, DEV_PASSWORD);
    expect(
      await screen.findByText("Can't reach the server. Check your connection and try again."),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Email')).toHaveDisplayValue(RAHUL);
    expect(screen.getByLabelText('Password')).toHaveDisplayValue(DEV_PASSWORD);
  });

  it('after the app signed this phone out, Sign in says why', async () => {
    const { useUnlock } = jest.requireActual('../src/auth/unlock/store');
    useUnlock.setState({ notice: 'Too many wrong PINs. Sign in again.' });
    await wrap(<EmailSignInScreen />);
    expect(screen.getByText('Too many wrong PINs. Sign in again.')).toBeOnTheScreen();
    useUnlock.setState({ notice: null });
  });

  it('Forgot password and Create an account carry on from here', async () => {
    await wrap(<EmailSignInScreen />);
    await type('Email', RAHUL);
    await press('Forgot password?');
    expect(mockRouter.push).toHaveBeenLastCalledWith({
      pathname: '/forgot-password',
      params: { email: RAHUL },
    });
    await press('Create an account');
    expect(mockRouter.push).toHaveBeenLastCalledWith('/create-account');
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
  });
});

describe('E1 refusals', () => {
  it('lock minutes round up and are never 0', () => {
    expect(lockMinutes(900)).toBe(15);
    expect(lockMinutes(61)).toBe(2);
    expect(lockMinutes(1)).toBe(1);
    expect(lockMinutes(0)).toBe(1);
    expect(lockMinutes(undefined)).toBeUndefined();
  });

  it('without Retry-After the lock says "later"', () => {
    const r = refusalFor(new ApiError(423, 'LOGIN_LOCKED', 'Too many tries'));
    expect(r).toEqual({ kind: 'locked', minutes: undefined });
  });

  it('a wrong password without a usable count says only that it is wrong', () => {
    expect(refusalFor(new ApiError(401, 'INVALID_CREDENTIALS', 'x'))).toEqual({
      kind: 'wrong',
      triesLeft: undefined,
    });
    expect(refusalFor(new ApiError(401, 'INVALID_CREDENTIALS', 'x', { triesLeft: 0 }))).toEqual({
      kind: 'wrong',
      triesLeft: undefined,
    });
  });
});

describe('47 and E1: accessibility and theme', () => {
  const states: [string, () => Promise<void>][] = [
    ['get started', async () => void (await wrap(<GetStartedScreen />))],
    ['sign in', async () => void (await wrap(<EmailSignInScreen />))],
    [
      'sign in, wrong password',
      async () => {
        await wrap(<EmailSignInScreen />);
        await signInWith(RAHUL, 'steel-raipur-26');
        await screen.findByText('Email or password is incorrect.');
      },
    ],
    [
      'sign in, locked',
      async () => {
        await failLogins(9);
        await wrap(<EmailSignInScreen />);
        await signInWith(RAHUL, 'steel-raipur-26');
        await screen.findByText('Too many tries.');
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
      mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 11, 10, 4, 30)) });
      setMockApi(mock);
    }
    expect(stray).toEqual([]);
  });
});
