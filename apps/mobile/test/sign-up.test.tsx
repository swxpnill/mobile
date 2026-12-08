// Sign-up page (design 2026-12-08): welcome → business details → mobile → verify → created.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import { AccessibilityInfo, Animated, BackHandler } from 'react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NetworkError, type Transport, type TransportRequest, meSchema } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { api } from '../src/api/client';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { createAppQueryClient } from '../src/api/queryClient';
import { setMockApi, setTransport } from '../src/api/transport';
import { onSignedIn, resetSessionForTests, useSession } from '../src/auth/session';
import { SignUpScreen } from '../src/screens/account/SignUpScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { ToastHost, hideToast } from '../src/ui/Toast';
import { setDevicePrefs } from '../src/prefs/device';
import { darkTokens, lightTokens } from '../src/theme/tokens';
import { auditA11y } from './a11y/audit';
import { collectColors, palette } from './palette';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: () => true };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({}) }));

let mock: MockApi;
let clock: ReturnType<typeof createFakeClock>;
/** A new code can be asked for 30 s after the last one. */
const afterResendWait = () => clock.advance(31_000);
let sent: TransportRequest[];
/** Requests matching this fail once as if offline. */
let failOnce: ((r: TransportRequest) => boolean) | null;
/** Requests matching this reach the server once, but the answer is lost. */
let dropOnce: ((r: TransportRequest) => boolean) | null;
/** Requests matching this answer 401 once (an expired token). */
let expireOnce: ((r: TransportRequest) => boolean) | null;
let backHandlers: (() => boolean)[];

const NEW_MOBILE = '9900000077';

function wrap() {
  return render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <QueryClientProvider client={createAppQueryClient({ queries: { retry: false }, mutations: { gcTime: Infinity } })}>
        <ThemeProvider>
          <UnitBasisProvider>
            <SignUpScreen />
            <ToastHost />
          </UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );
}

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const tenantsCreated = () => sent.filter((r) => r.method === 'POST' && r.path === '/v1/tenants');
const codesRequested = () => sent.filter((r) => r.path === '/v1/auth/request-code');

async function toMobile(name = 'Meera Kumar', business = 'Kumar Steels') {
  await press('Get started');
  await type('Your full name', name);
  await type('Business group name', business);
  await press('Continue');
  expect(await screen.findByRole('header', { name: /Your mobile number/ })).toBeOnTheScreen();
}
async function toVerify(mobile = NEW_MOBILE) {
  await toMobile();
  await type('Mobile number', mobile);
  await press('Send code');
  expect(await screen.findByRole('header', { name: /Enter the code/ })).toBeOnTheScreen();
}
const enterCode = (code = '123456') => fireEvent.changeText(screen.getByLabelText('One-time code'), code);

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  hideToast();
  sent = [];
  failOnce = null;
  dropOnce = null;
  expireOnce = null;
  backHandlers = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, h) => {
    backHandlers.push(h as () => boolean);
    return { remove: () => (backHandlers = backHandlers.filter((x) => x !== h)) };
  });
  clock = createFakeClock(Date.UTC(2026, 11, 8, 4, 30));
  mock = await createMockApi({ clock });
  const t: Transport = {
    request: async (r) => {
      sent.push(r);
      if (failOnce?.(r)) {
        failOnce = null;
        throw new NetworkError('offline');
      }
      if (expireOnce?.(r)) {
        expireOnce = null;
        return { status: 401, headers: {}, body: { code: 'UNAUTHENTICATED', message: 'Expired' } };
      }
      const res = await mock.transport.request(r);
      if (dropOnce?.(r)) {
        dropOnce = null;
        throw new NetworkError('lost');
      }
      return res;
    },
  };
  setMockApi(mock);
  setTransport(t);
});

describe('sign-up page', () => {
  it('a new number signs up: welcome → details → mobile → code → created → Start setup lands on Home as owner', async () => {
    await wrap();
    expect(screen.getByRole('header', { name: 'Create your business account' })).toBeOnTheScreen();
    await toVerify();
    await enterCode();
    expect(await screen.findByRole('header', { name: 'Kumar Steels is ready' })).toBeOnTheScreen();
    expect(useSession.getState().status).not.toBe('signedIn'); // held until Start setup
    await press('Start setup');
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/home');
    const me = await api('/v1/me', { schema: meSchema });
    expect(me).toMatchObject({ role: 'owner', name: 'Meera Kumar' });
    expect(tenantsCreated()).toHaveLength(1);
  });

  it('details: Continue with an empty name shows the rule and stays', async () => {
    await wrap();
    await press('Get started');
    await type('Business group name', 'Kumar Steels');
    await press('Continue');
    expect(screen.getByText('Use 2 to 60 characters.')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: /Business details/ })).toBeOnTheScreen();
  });

  it('progress reads "Step 2 of 3" and the header reads the step title', async () => {
    await wrap();
    await toMobile();
    expect(screen.getByText('Step 2 of 3')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Step 2 of 3, Your mobile number' })).toBeOnTheScreen();
  });

  it('back keeps values through every step', async () => {
    await wrap();
    await toMobile();
    await type('Mobile number', NEW_MOBILE);
    await press('Back');
    expect(screen.getByLabelText('Your full name').props.value).toBe('Meera Kumar');
    expect(screen.getByLabelText('Business group name').props.value).toBe('Kumar Steels');
    await press('Continue');
    expect(screen.getByLabelText('Mobile number').props.value).toBe(NEW_MOBILE);
  });

  it('back from verify keeps the number and does not resend on return', async () => {
    await wrap();
    await toVerify();
    await press('Back');
    expect(screen.getByLabelText('Mobile number').props.value).toBe(NEW_MOBILE);
    await press('Send code');
    expect(await screen.findByRole('header', { name: /Enter the code/ })).toBeOnTheScreen();
    expect(codesRequested()).toHaveLength(1);
  });

  it('a wrong code shows the server message; no business is created', async () => {
    await wrap();
    await toVerify();
    await enterCode('000000');
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: /Enter the code/ })).toBeOnTheScreen();
    expect(tenantsCreated()).toHaveLength(0);
  });

  it('create offline keeps the verified result and Retry creates the business', async () => {
    await wrap();
    await toVerify();
    failOnce = (r) => r.method === 'POST' && r.path === '/v1/tenants';
    await enterCode();
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    await press('Create business account');
    expect(await screen.findByRole('header', { name: 'Kumar Steels is ready' })).toBeOnTheScreen();
    // The code was used once: the retry did not ask for another.
    expect(sent.filter((r) => r.path === '/v1/auth/verify')).toHaveLength(1);
  });

  it('the sixth digit and a tap on the button create one business', async () => {
    await wrap();
    await toVerify();
    await act(async () => {
      void enterCode();
      void press('Create business account');
    });
    expect(await screen.findByRole('header', { name: 'Kumar Steels is ready' })).toBeOnTheScreen();
    expect(new Set(tenantsCreated().map((r) => r.headers['idempotency-key'])).size).toBe(1);
    expect(sent.filter((r) => r.path === '/v1/auth/verify')).toHaveLength(1);
  });

  it("an existing owner's number ends on Already have an account; Continue signs in to their business", async () => {
    await wrap();
    await toVerify('9100000012');
    await enterCode();
    expect(await screen.findByRole('header', { name: 'You already have an account' })).toBeOnTheScreen();
    expect(tenantsCreated()).toHaveLength(0);
    await press('Continue to sign in');
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
  });

  it('an invited number lands on Invitations, no business created', async () => {
    await wrap();
    await toVerify('9100000017');
    await enterCode();
    expect(await screen.findByRole('header', { name: 'You already have an account' })).toBeOnTheScreen();
    await press('Continue to sign in');
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/invitations'));
    expect(tenantsCreated()).toHaveLength(0);
  });

  it('after a good code, going back and using another number checks a new code for that number', async () => {
    await wrap();
    await toVerify();
    failOnce = (r) => r.method === 'POST' && r.path === '/v1/tenants';
    await enterCode();
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    await press('Back');
    afterResendWait();
    await type('Mobile number', '9900000066');
    await press('Send code');
    await screen.findByRole('header', { name: /Enter the code/ });
    await enterCode();
    expect(await screen.findByRole('header', { name: 'Kumar Steels is ready' })).toBeOnTheScreen();
    const verifies = sent.filter((r) => r.path === '/v1/auth/verify');
    expect(verifies.map((r) => (r.body as { mobile: string }).mobile)).toEqual(['+919900000077', '+919900000066']);
    await press('Start setup');
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
    const me = await api('/v1/me', { schema: meSchema });
    expect(me.mobile).toBe('+919900000066');
  });

  it('after a lost create answer, retrying with an edited name ends on Already have an account (no second business)', async () => {
    await wrap();
    await toVerify();
    dropOnce = (r) => r.method === 'POST' && r.path === '/v1/tenants';
    await enterCode();
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    await press('Back');
    await press('Back');
    await type('Business group name', 'Kumar Steel Works');
    await press('Continue');
    await screen.findByRole('header', { name: /Your mobile number/ });
    afterResendWait();
    await press('Send code');
    await screen.findByRole('header', { name: /Enter the code/ });
    await enterCode();
    expect(await screen.findByRole('header', { name: 'You already have an account' })).toBeOnTheScreen();
    expect(tenantsCreated()).toHaveLength(1);
  });

  it('signing in after sign-up tells the lock rule the person is an owner (never the plant-role PIN)', async () => {
    const seen: string[][] = [];
    const off = onSignedIn((session) => void seen.push(session.tenants.map((t) => t.role)));
    await wrap();
    await toVerify();
    await enterCode();
    await screen.findByRole('header', { name: 'Kumar Steels is ready' });
    await press('Start setup');
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
    off();
    expect(seen).toEqual([['owner']]);
  });

  it('an expired sign-in sends the person back for a new code, then signs up', async () => {
    await wrap();
    await toVerify();
    expireOnce = (r) => r.method === 'POST' && r.path === '/v1/tenants';
    await enterCode();
    expect(await screen.findByText('Your code has expired. Send a new one.')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: /Your mobile number/ })).toBeOnTheScreen();
    afterResendWait();
    await press('Send code');
    await screen.findByRole('header', { name: /Enter the code/ });
    await enterCode();
    expect(await screen.findByRole('header', { name: 'Kumar Steels is ready' })).toBeOnTheScreen();
  });

  it('hardware back on Created stays on Created; on the welcome it leaves', async () => {
    await wrap();
    let handled = false;
    await act(async () => {
      handled = backHandlers.at(-1)!();
    });
    expect(handled).toBe(true);
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    await toVerify();
    await enterCode();
    await screen.findByRole('header', { name: 'Kumar Steels is ready' });
    await act(async () => {
      handled = backHandlers.at(-1)!();
    });
    expect(handled).toBe(true);
    expect(screen.getByRole('header', { name: 'Kumar Steels is ready' })).toBeOnTheScreen();
  });
});

/** Walks the flow and runs `check` on every step (welcome, details, mobile, verify, created). */
async function eachStep(check: (step: string) => void | Promise<void>) {
  await wrap();
  await check('welcome');
  await press('Get started');
  await check('details');
  await type('Your full name', 'Meera Kumar');
  await type('Business group name', 'Kumar Steels');
  await press('Continue');
  await screen.findByRole('header', { name: /Your mobile number/ });
  await type('Mobile number', NEW_MOBILE);
  await check('mobile');
  await press('Send code');
  await screen.findByRole('header', { name: /Enter the code/ });
  await check('verify');
  await enterCode();
  await screen.findByRole('header', { name: 'Kumar Steels is ready' });
  await check('created');
}

describe('sign-up page: accessibility, theme, motion', () => {
  it('every step passes the a11y audit', async () => {
    const found: Record<string, unknown[]> = {};
    await eachStep((step) => {
      found[step] = auditA11y(screen.toJSON() as ReactTestRendererJSON);
    });
    expect(found).toEqual({ welcome: [], details: [], mobile: [], verify: [], created: [] });
  });

  it.each(['dark', 'light'] as const)('%s theme: every step uses only palette colours', async (scheme) => {
    await setDevicePrefs({ themeMode: scheme });
    const t = scheme === 'dark' ? darkTokens : lightTokens;
    const allowed = palette(scheme);
    const stray: string[] = [];
    await eachStep((step) => {
      const used = collectColors(screen.toJSON());
      expect(used.has(t.tx) || used.has(t.tx2)).toBe(true);
      for (const [c, where] of used) if (!allowed.has(c)) stray.push(`${step}: ${c} (${where})`);
    });
    expect(stray).toEqual([]);
  });

  // Animated writes straight to the view (no re-render), so motion is checked by whether a step
  // change starts an animation, not by reading the rendered opacity.
  const flush = () => act(async () => undefined);

  it('a new step eases in over 220 ms', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
    await wrap();
    await flush();
    const timing = jest.spyOn(Animated, 'timing');
    timing.mockClear(); // only what the step change starts
    await press('Get started');
    expect(timing).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ toValue: 1, duration: 220 }));
  });

  it('with Remove animations on, a step change starts no animation', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    await wrap();
    await flush();
    const timing = jest.spyOn(Animated, 'timing');
    timing.mockClear(); // only what the step change starts
    await press('Get started');
    await press('Back');
    expect(timing).not.toHaveBeenCalled();
  });
});
