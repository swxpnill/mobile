// TON-62 PR 3a, screen 54: empty lists say why, offer only what the role can do, and lead the owner
// of a new business back to the setup card.
import { doneBefore } from './guide-helpers';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { enterAfterVerify } from './enterAfterVerify';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { createTenantResponseSchema, verifyResponseSchema } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { api } from '../src/api/client';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { createAppQueryClient } from '../src/api/queryClient';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { DispatchScreen } from '../src/screens/dispatch/DispatchScreen';
import { BrokerDuesScreen } from '../src/screens/money/BrokerDuesScreen';
import { NotificationsScreen } from '../src/screens/notifications/NotificationsScreen';
import { OrdersScreen } from '../src/screens/orders/OrdersScreen';
import { PartiesScreen } from '../src/screens/parties/PartiesScreen';
import { ProductsScreen } from '../src/screens/products/ProductsScreen';
import { FirstRunEmpty } from '../src/screens/setup/FirstRunEmpty';
import { ThemeProvider } from '../src/theme/ThemeProvider';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true, setParams: jest.fn() };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
  useFocusEffect: jest.fn(),
}));

let mock: MockApi;

const wrap = (ui: ReactElement) =>
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <QueryClientProvider client={createAppQueryClient({ queries: { retry: false }, mutations: { gcTime: Infinity } })}>
        <ThemeProvider>
          <UnitBasisProvider>{ui}</UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );

async function newBusinessOwner() {
  const mobile = '9900000031';
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const v = verifyResponseSchema.parse(
    (await mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } })).body,
  );
  await useSession.getState().signIn(v);
  const made = await api('/v1/tenants', { method: 'POST', body: { personName: 'Meera Kumar', tenantName: 'Kumar Steels' }, schema: createTenantResponseSchema });
  await useSession.getState().enterTenant(made);
}

async function signIn(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } });
  await enterAfterVerify(res.body);
}

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  jest.clearAllMocks();
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 11, 7, 4, 30)) });
  setTransport(mock.transport);
});

describe('empty states (screen 54)', () => {
  it('Orders, owner of a new business: says what is missing and opens it; Continue setup', async () => {
    await newBusinessOwner();
    // A slow server, as on a busy CI runner: the reason comes with the setup status, after the list.
    mock.controls.setLatency(300);
    await wrap(<OrdersScreen />);
    expect(await screen.findByText('No orders yet')).toBeOnTheScreen();
    expect(await screen.findByText('Needs a product and a customer first.')).toBeOnTheScreen();
    expect(screen.queryByText(/Excel/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Add your products' }));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/products/form', params: { guide: 'products' } });
    expect(await screen.findByRole('button', { name: 'Continue setup · 0 of 7' })).toBeOnTheScreen();
  });

  it('Orders checklist uses the 7 steps and has no Excel line (sample business owner)', async () => {
    await signIn('9100000012');
    await wrap(<OrdersScreen />);
    expect(await screen.findByText('Getting set up · 6 of 7 done')).toBeOnTheScreen();
    expect(screen.queryByText(/Excel/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Create first order' }));
    expect(mockRouter.push).toHaveBeenCalledWith('/order-form');
  });

  it('Orders, new business ready for its first order: Create first order opens the guided wizard', async () => {
    await newBusinessOwner();
    await doneBefore('firstOrder');
    await wrap(<OrdersScreen />);
    // The setup status decides the link: wait until it is read (the Continue setup row shows).
    expect(await screen.findByRole('button', { name: /^Continue setup · 6 of 7/ })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Create first order' }));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/order-form', params: { guide: 'firstOrder' } });
  });

  it('Parties: the empty list keeps one Add customer (the header) and the setup row', async () => {
    await newBusinessOwner();
    await wrap(<PartiesScreen />);
    expect(await screen.findByText('No customers yet')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Add customer' }));
    expect(mockRouter.push).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Continue setup · 0 of 7' })).toBeOnTheScreen();
  });

  it('Products: the empty list keeps one Add product (the header) and the setup row', async () => {
    await newBusinessOwner();
    await wrap(<ProductsScreen />);
    expect(await screen.findByText('Add your products')).toBeOnTheScreen();
    expect(screen.getAllByRole('button', { name: /^Add product/ })).toHaveLength(1);
    expect(await screen.findByRole('button', { name: 'Continue setup · 0 of 7' })).toBeOnTheScreen();
  });

  it('Dispatch: No trucks yet, with the reason and Assign vehicle', async () => {
    await newBusinessOwner();
    await wrap(<DispatchScreen />);
    expect(await screen.findByText('No trucks yet')).toBeOnTheScreen();
    expect(screen.getByText('Trucks appear here once an order has a vehicle assigned.')).toBeOnTheScreen();
    expect(screen.getAllByRole('button', { name: 'Assign vehicle' }).length).toBeGreaterThan(0);
  });

  it('Broker ledger: Add broker for the owner', async () => {
    await newBusinessOwner();
    await wrap(<BrokerDuesScreen />);
    expect(await screen.findByText('No brokers yet')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Add broker' }));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/parties/form', params: { type: 'broker' } });
  });

  it('Notifications: Continue setup for the owner in setup', async () => {
    await newBusinessOwner();
    await wrap(<NotificationsScreen />);
    expect(await screen.findByText('No notifications yet')).toBeOnTheScreen();
    expect(await screen.findByRole('button', { name: 'Continue setup · 0 of 7' })).toBeOnTheScreen();
  });

  it('city staff: no setup row', async () => {
    await signIn('9100000013');
    await wrap(<NotificationsScreen />);
    expect(await screen.findByText('No notifications yet')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Continue setup/ })).toBeNull();
  });

  it('an action the role may not take is not shown', async () => {
    await signIn('9100000013');
    await wrap(<FirstRunEmpty icon="box" title="T" body="B" action={{ label: 'Do it', onPress: jest.fn(), allowed: false }} />);
    expect(screen.getByText('T')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Do it' })).toBeNull();
  });
});
