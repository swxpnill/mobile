// TON-62 PR 3a, screen 52: the owner of a new business sees "Let's set up …" on Home.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { enterAfterVerify } from './enterAfterVerify';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NetworkError, type Transport, createTenantResponseSchema, verifyResponseSchema } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { api } from '../src/api/client';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { createAppQueryClient } from '../src/api/queryClient';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { HomeScreen } from '../src/screens/home/HomeScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { ToastHost, hideToast } from '../src/ui/Toast';
import { auditA11y } from './a11y/audit';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({}) }));

let mock: MockApi;
let offline = false;
const client = () => createAppQueryClient({ queries: { retry: false }, mutations: { gcTime: Infinity } });

const wrap = (ui: ReactElement) =>
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <QueryClientProvider client={client()}>
        <ThemeProvider>
          <UnitBasisProvider>
            {ui}
            <ToastHost />
          </UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );

/** Signs up a new number and creates a business: what a new owner does (TON-62). */
async function newBusinessOwner() {
  const mobile = '9900000021';
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const v = verifyResponseSchema.parse(
    (await mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } })).body,
  );
  await useSession.getState().signIn(v);
  const made = await api('/v1/tenants', {
    method: 'POST',
    body: { personName: 'Meera Kumar', tenantName: 'Kumar Steels' },
    schema: createTenantResponseSchema,
  });
  await useSession.getState().enterTenant(made);
}

async function signIn(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } });
  await enterAfterVerify(res.body);
}

const addCompany = () =>
  api('/v1/companies', {
    method: 'POST',
    idempotent: true,
    body: { code: 'KSL', name: 'Kumar Steels Pvt Ltd', gstin: '22AAACS1234A1Z5', orderPrefix: 'SO-KSL' },
  });

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  jest.clearAllMocks();
  hideToast();
  offline = false;
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 11, 7, 4, 30)) });
  const t: Transport = {
    request: (r) => (offline && r.path.startsWith('/v1/setup/') ? Promise.reject(new NetworkError('offline')) : mock.transport.request(r)),
  };
  setTransport(t);
});

describe('Home setup card (screen 52)', () => {
  it("new business: Let's set up, 0 of 7, Start on Add your first company", async () => {
    await newBusinessOwner();
    await wrap(<HomeScreen />);
    expect(await screen.findByRole('header', { name: 'Let’s set up Kumar Steels' })).toBeOnTheScreen();
    expect(screen.getByText('0 of 7 done')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Start: Add your first company' })).toBeOnTheScreen();
  });

  it('Start opens the company form with its setup guide', async () => {
    await newBusinessOwner();
    await wrap(<HomeScreen />);
    expect(await screen.findByText('Each step opens with a guide beside you.')).toBeOnTheScreen();
    await fireEvent.press(await screen.findByRole('button', { name: 'Start: Add your first company' }));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/companies/new', params: { guide: 'company' } });
  });

  it('plant waits for a company', async () => {
    await newBusinessOwner();
    await wrap(<HomeScreen />);
    await screen.findByText('0 of 7 done');
    expect(screen.getByText('After your first company')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Add a plant/ })).toBeNull();
  });

  it('rows tick as data is added, with the summary', async () => {
    await newBusinessOwner();
    await addCompany();
    await wrap(<HomeScreen />);
    expect(await screen.findByText('1 of 7 done')).toBeOnTheScreen();
    expect(screen.getByText('Kumar Steels · KSL')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Start: Add a plant' })).toBeOnTheScreen();
  });

  it('skip and add later on step 5', async () => {
    await newBusinessOwner();
    await wrap(<HomeScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Skip for now: Add brokers & transporters' }));
    expect(await screen.findByText('Skipped · Add later')).toBeOnTheScreen();
    expect(screen.getByText('1 of 7 done')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Add later: Add brokers & transporters' }));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/parties/form', params: { type: 'broker', guide: 'partners' } }));
    await waitFor(() => expect(screen.queryByText('Skipped · Add later')).toBeNull());
  });

  it('hide shows the dashboard with Undo; Undo brings it back', async () => {
    await newBusinessOwner();
    await wrap(<HomeScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Hide guide — find it later in Help & tour' }));
    await waitFor(() => expect(screen.queryByText('Let’s set up Kumar Steels')).toBeNull());
    expect(await screen.findByText('Guide hidden. Find it in Help & tour.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Let’s set up Kumar Steels')).toBeOnTheScreen();
  });

  it('hide offline rolls back', async () => {
    await newBusinessOwner();
    await wrap(<HomeScreen />);
    await screen.findByText('0 of 7 done');
    offline = true;
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Hide guide — find it later in Help & tour' }));
    });
    expect(await screen.findByText('Couldn’t hide the guide. Try again.')).toBeOnTheScreen();
    expect(screen.getByText('Let’s set up Kumar Steels')).toBeOnTheScreen();
  });

  it('sample business shows the dashboard', async () => {
    await signIn('9100000012');
    await wrap(<HomeScreen />);
    expect(await screen.findByRole('header', { name: /Rahul/ })).toBeOnTheScreen();
    expect(screen.queryByText(/Let’s set up/)).toBeNull();
  });

  it('passes the a11y audit', async () => {
    await newBusinessOwner();
    await wrap(<HomeScreen />);
    const card = await screen.findByLabelText('Setup guide');
    expect(within(card).getByText('Set up Tonnage')).toBeOnTheScreen();
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
  });
});
