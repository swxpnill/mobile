// TON-65 PR 2, Task 10: E2 Create account and E3 Verify email.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as IntentLauncher from 'expo-intent-launcher';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  DEV_PASSWORD,
  EMAIL_CODE_TTL_MS,
  NetworkError,
  SAMPLE_WORLD,
  type Transport,
  type TransportRequest,
  type TransportResponse,
} from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { setMockApi, setTransport } from '../src/api/transport';
import { getLastEmail } from '../src/auth/lastEmail';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { setDevicePrefs } from '../src/prefs/device';
import { CreateAccountScreen } from '../src/screens/auth/CreateAccountScreen';
import { VerifyEmailScreen } from '../src/screens/auth/VerifyEmailScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { darkTokens, lightTokens } from '../src/theme/tokens';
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
const MEERA = { name: 'Meera Kumar', email: 'meera.kumar@kumar.example', mobile: '9900000077' };
const PASSWORD = 'billet-yard-2026';
const DEVICE = '019a4c00-00ff-7000-8000-00000000000c';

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
        <ThemeProvider>{ui}</ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );

const of = (path: string) => sent.filter((r) => r.path === path);
const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const codeField = () => screen.getByTestId('code');

async function fillE2(f = MEERA, password = PASSWORD, confirm = password) {
  await type('Full name', f.name);
  await type('Email', f.email);
  await type('Mobile number', f.mobile);
  await type('Password', password);
  await type('Confirm password', confirm);
}

/** The owner invites `email` (as the Users screen will in Task 13), straight at the mock. */
async function ownerInvites(email: string) {
  const call = (method: 'POST', path: string, body: unknown, token?: string, key?: string) =>
    mock.transport.request({
      method,
      path,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body,
    });
  const login = await call('POST', '/v1/auth/login', {
    email: 'rahul.mehta@acme.example',
    password: DEV_PASSWORD,
    deviceId: DEVICE,
  });
  const person = login.body as {
    accessToken: string;
    session: { tenants: { tenantId: string }[] };
  };
  const access = await call(
    'POST',
    '/v1/session/tenant',
    { tenantId: person.session.tenants[0]!.tenantId },
    person.accessToken,
  );
  const res = await call(
    'POST',
    '/v1/users',
    {
      name: MEERA.name,
      email,
      mobile: MEERA.mobile,
      role: 'supervisor',
      plantIds: [SAMPLE_WORLD.ids.plants.birchwood],
    },
    (access.body as { accessToken: string }).accessToken,
    '019a4c00-00ff-7000-8000-0000000000c1',
  );
  expect(res.status).toBe(201);
}

/** E3 for an email that has just registered from this phone. */
async function registerThenVerifyScreen(f = MEERA) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/register',
    headers: {},
    body: { ...f, password: PASSWORD, deviceId },
  });
  mockParams = { email: f.email, name: f.name, mobile: f.mobile, sentAt: String(T0), wait: '30' };
  await wrap(<VerifyEmailScreen />);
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
      if (hold && r.path === '/v1/auth/register') await hold;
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

describe('E2 Create account', () => {
  it('shows the canvas copy and ticks the three rules for a good password', async () => {
    await wrap(<CreateAccountScreen />);
    expect(screen.getByRole('header', { name: 'Create your account' })).toBeOnTheScreen();
    expect(
      screen.getByText('For owners and staff. Invited? Use the email your owner added.'),
    ).toBeOnTheScreen();
    await fillE2(
      { ...MEERA, name: 'Tara Joshi', email: 'tara@joshi.example' },
      'steel-raipur-26',
    );
    expect(screen.getAllByTestId(/^rule\.(length|common|personal)\.met$/)).toHaveLength(3);
    expect(screen.getByLabelText('Passwords match')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled();
  });

  it('Create waits for a password with no problems and a matching confirmation', async () => {
    await wrap(<CreateAccountScreen />);
    const create = screen.getByRole('button', { name: 'Create account' });
    await fillE2(MEERA, 'password123');
    expect(create).toBeDisabled(); // common
    await fillE2(MEERA, 'meera-yard-2026');
    expect(create).toBeDisabled(); // contains the name
    await fillE2(MEERA, PASSWORD, `${PASSWORD}x`);
    expect(create).toBeDisabled();
    expect(screen.getByText('Passwords don’t match')).toBeOnTheScreen();
    await fillE2({ ...MEERA, mobile: '12345' });
    expect(create).toBeDisabled();
    await fillE2();
    expect(create).toBeEnabled();
  });

  it('a new email registers once, goes to E3 with what it needs, and forgets the password', async () => {
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    await wrap(<CreateAccountScreen />);
    await fillE2();
    const create = screen.getByRole('button', { name: 'Create account' });
    await fireEvent.press(create);
    await fireEvent.press(create);
    await fireEvent(screen.getByLabelText('Confirm password'), 'submitEditing');
    await act(async () => release());
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
    expect(of('/v1/auth/register')).toHaveLength(1);
    expect(of('/v1/auth/register')[0]!.body).toMatchObject({
      name: MEERA.name,
      email: MEERA.email,
      mobile: '+919900000077',
    });
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/verify-email',
      params: {
        email: MEERA.email,
        name: MEERA.name,
        mobile: MEERA.mobile,
        sentAt: String(T0),
        wait: '30',
      },
    });
    expect(screen.getByLabelText('Password')).toHaveDisplayValue('');
    expect(screen.getByLabelText('Confirm password')).toHaveDisplayValue('');
    expect(screen.getByLabelText('Email')).toHaveDisplayValue(MEERA.email);
  });

  it('comes back from "Change it" with name, email and mobile filled', async () => {
    mockParams = { name: MEERA.name, email: MEERA.email, mobile: MEERA.mobile };
    await wrap(<CreateAccountScreen />);
    expect(screen.getByLabelText('Full name')).toHaveDisplayValue(MEERA.name);
    expect(screen.getByLabelText('Email')).toHaveDisplayValue(MEERA.email);
    expect(screen.getByLabelText('Mobile number')).toHaveDisplayValue(MEERA.mobile);
    expect(screen.getByLabelText('Password')).toHaveDisplayValue('');
  });

  it('offline says so and keeps everything typed', async () => {
    failNext = new NetworkError('offline');
    await wrap(<CreateAccountScreen />);
    await fillE2();
    await press('Create account');
    expect(
      await screen.findByText("Can't reach the server. Check your connection and try again."),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Password')).toHaveDisplayValue(PASSWORD);
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('too many sign-ups (the API per-email limit) says when to try again', async () => {
    replyNext = {
      status: 429,
      headers: { 'retry-after': '1740' },
      body: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in a minute' },
    };
    await wrap(<CreateAccountScreen />);
    await fillE2();
    await press('Create account');
    expect(await screen.findByText('Too many tries. Try again in 29 min.')).toBeOnTheScreen();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('Already have an account goes to Sign in', async () => {
    await wrap(<CreateAccountScreen />);
    await press('Sign in');
    expect(mockRouter.replace).toHaveBeenCalledWith('/sign-in');
  });
});

describe('E3 Verify email', () => {
  it('a new email verifies with 123456 on the 6th digit and lands on New here', async () => {
    await registerThenVerifyScreen();
    expect(screen.getByRole('header', { name: 'Check your email' })).toBeOnTheScreen();
    expect(screen.getByText(MEERA.email)).toBeOnTheScreen();
    await fireEvent.changeText(codeField(), '123456');
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/new-here'));
    expect(useSession.getState().status).toBe('person');
    expect(of('/v1/auth/verify-email')).toHaveLength(1);
    expect(await getLastEmail()).toBe(MEERA.email);
  });

  it('an invited email lands on Invitations', async () => {
    const email = 'meera@acme-invite.example';
    await ownerInvites(email);
    await registerThenVerifyScreen({ ...MEERA, email });
    await fireEvent.changeText(codeField(), '123456');
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/invitations'));
  });

  it('a wrong code says so and empties the boxes', async () => {
    await registerThenVerifyScreen();
    await fireEvent.changeText(codeField(), '000000');
    expect(await screen.findByText('That code is not right. Try again.')).toBeOnTheScreen();
    expect(codeField()).toHaveDisplayValue('');
    expect(['signedIn', 'person']).not.toContain(useSession.getState().status);
  });

  it('counts down the code (from the send) and the resend wait', async () => {
    jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'setImmediate'] });
    jest.spyOn(Date, 'now').mockRestore();
    mockParams = { email: MEERA.email, sentAt: String(T0), wait: '30' };
    await wrap(<VerifyEmailScreen />);
    expect(screen.getByText(/Code expires in 10:00\./)).toBeOnTheScreen();
    expect(screen.getByText(/ask for a new code in 0:30\./)).toBeOnTheScreen();
    await act(async () => void (await jest.advanceTimersByTimeAsync(1000)));
    expect(screen.getByText(/Code expires in 9:59\./)).toBeOnTheScreen();
    expect(screen.getByText(/ask for a new code in 0:29\./)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Send a new code' })).toBeNull();
    await act(async () => void (await jest.advanceTimersByTimeAsync(29_000)));
    expect(screen.getByRole('button', { name: 'Send a new code' })).toBeOnTheScreen();
    await act(async () => void (await jest.advanceTimersByTimeAsync(EMAIL_CODE_TTL_MS)));
    expect(screen.getByText('This code has expired. Send a new one.')).toBeOnTheScreen();
  });

  it('Send a new code asks again and restarts both countdowns', async () => {
    await registerThenVerifyScreen();
    const later = T0 + 31_000;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    clock.advance(31_000);
    await act(async () => void (await new Promise((r) => setTimeout(r, 1100))));
    await press('Send a new code');
    await waitFor(() => expect(of('/v1/auth/verify-email/resend')).toHaveLength(1));
    expect(await screen.findByText(/Code expires in 10:00\./)).toBeOnTheScreen();
    expect(screen.getByText(/ask for a new code in 0:30\./)).toBeOnTheScreen();
  });

  it('Change it goes back to E2 (fields kept there), or opens it filled after a cold start', async () => {
    await registerThenVerifyScreen();
    await press('Change it');
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    mockRouter.canGoBack.mockReturnValue(false);
    await press('Change it');
    expect(mockRouter.replace).toHaveBeenCalledWith({
      pathname: '/create-account',
      params: { name: MEERA.name, email: MEERA.email, mobile: MEERA.mobile },
    });
  });

  it('from Sign in, Change it goes back to Sign in', async () => {
    mockParams = { email: MEERA.email, from: 'sign-in' };
    mockRouter.canGoBack.mockReturnValue(false);
    await wrap(<VerifyEmailScreen />);
    await press('Change it');
    expect(mockRouter.replace).toHaveBeenCalledWith('/sign-in');
  });

  it('Open email app hides itself when no app can open', async () => {
    jest
      .mocked(IntentLauncher.startActivityAsync)
      .mockRejectedValueOnce(new Error('No Activity found'));
    await registerThenVerifyScreen();
    await press('Open email app');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Open email app' })).toBeNull(),
    );
  });
});

describe('E2 and E3: accessibility and theme', () => {
  const states: [string, () => Promise<void>][] = [
    ['create account', async () => void (await wrap(<CreateAccountScreen />))],
    [
      'create account, filled',
      async () => {
        await wrap(<CreateAccountScreen />);
        await fillE2(MEERA, PASSWORD, 'nope');
      },
    ],
    ['verify email', () => registerThenVerifyScreen()],
    [
      'verify email, wrong code',
      async () => {
        await registerThenVerifyScreen();
        await fireEvent.changeText(codeField(), '000000');
        await screen.findByText('That code is not right. Try again.');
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
      mock = await createMockApi({ clock: createFakeClock(T0) });
      setMockApi(mock);
    }
    expect(stray).toEqual([]);
  });
});
