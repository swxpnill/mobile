// TON-62 PR 3a, screen 55: invited staff with nothing assigned yet; Help & tour brings the setup card back.
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { enterAfterVerify } from './enterAfterVerify';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { createTenantResponseSchema, setupStatusSchema, verifyResponseSchema } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { api } from '../src/api/client';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { createAppQueryClient } from '../src/api/queryClient';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { onboardingStore, resetOnboardingForTests } from '../src/onboarding/store';
import { HelpTourScreen } from '../src/screens/help/HelpTourScreen';
import { HomeScreen } from '../src/screens/home/HomeScreen';
import { YoureIn, showYoureIn } from '../src/screens/setup/YoureIn';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { auditA11y } from './a11y/audit';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true, navigate: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({}) }));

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

async function signIn(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } });
  await enterAfterVerify(res.body);
}

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  resetOnboardingForTests();
  await onboardingStore.getState().hydrate(); // the app hydrates once at start
  jest.clearAllMocks();
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 11, 7, 4, 30)) });
  setTransport(mock.transport);
});

describe("You're in (screen 55)", () => {
  it('shows only with nothing to do and the role tour not taken', () => {
    expect(showYoureIn({ empty: true, tourDone: false })).toBe(true);
    expect(showYoureIn({ empty: true, tourDone: true })).toBe(false);
    expect(showYoureIn({ empty: false, tourDone: false })).toBe(false);
  });

  it('supervisor: name, plant, joined row, and the tour starts', async () => {
    const onTour = jest.fn();
    await wrap(
      <YoureIn role="supervisor" firstName="Rohit" plantName="Birchwood" businessName="Acme Group" onTour={onTour} />,
    );
    expect(screen.getByRole('header', { name: 'You’re in, Rohit' })).toBeOnTheScreen();
    expect(screen.getByText('No trucks for Birchwood yet. When your owner assigns one, it appears here and your phone buzzes.')).toBeOnTheScreen();
    expect(screen.getByText('Joined Acme Group as Supervisor')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Learn how weighing works · 1 min' }));
    expect(onTour).toHaveBeenCalled();
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
  });

  it('plant head with no orders sees You’re in on Home; after the tour, the normal Home', async () => {
    await signIn('9100000018'); // Kavya, plant head · Birchwood
    const view = await wrap(<HomeScreen />);
    expect(await screen.findByRole('header', { name: 'You’re in, Kavya' })).toBeOnTheScreen();
    expect(screen.getByText('No orders for Birchwood yet. They appear here when the office books one.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'See how Tonnage works · 1 min' })).toBeOnTheScreen();
    await view.unmount();
    const me = await api<{ id: string }>('/v1/me');
    onboardingStore.getState().update(me.id, { tourDone: true });
    await wrap(<HomeScreen />);
    await waitFor(() => expect(screen.queryByText('You’re in, Kavya')).toBeNull());
  });
});

describe('Help & tour: Set up Tonnage', () => {
  it('shows the card again for the owner of a new business', async () => {
    const mobile = '9900000041';
    const deviceId = await useSession.getState().ensureDeviceId();
    await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
    const v = verifyResponseSchema.parse(
      (await mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } })).body,
    );
    await useSession.getState().signIn(v);
    const made = await api('/v1/tenants', { method: 'POST', body: { personName: 'Meera Kumar', tenantName: 'Kumar Steels' }, schema: createTenantResponseSchema });
    await useSession.getState().enterTenant(made);
    await api('/v1/setup/dismiss', { method: 'POST', idempotent: true });
    await wrap(<HelpTourScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: /^Set up Tonnage/ }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/'));
    expect((await api('/v1/setup', { schema: setupStatusSchema })).dismissed).toBe(false);
  });

  it('is not shown to city staff', async () => {
    await signIn('9100000013');
    await wrap(<HelpTourScreen />);
    await screen.findByText('Replay your tour');
    expect(screen.queryByRole('button', { name: /^Set up Tonnage/ })).toBeNull();
  });
});
