// Shared set-up for the setup guide tests (TON-62 PR 3b): a new business's owner, the onboarding
// layer, toasts, and a transport that can lose the setup status on demand.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { render, screen } from '@testing-library/react-native';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  NetworkError,
  SETUP_STEPS,
  type SetupStepKey,
  type Transport,
  companySchema,
  createTenantResponseSchema,
  meSchema,
  plantSchema,
  verifyResponseSchema,
} from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { api } from '../src/api/client';
import { UnitBasisProvider, useMe } from '../src/api/hooks/me';
import { createAppQueryClient } from '../src/api/queryClient';
import { setMockApi, setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { setGuideHandlers } from '../src/onboarding/guideHandlers';
import { onboardingStore, resetOnboardingForTests } from '../src/onboarding/store';
import { targetsStore } from '../src/onboarding/targets';
import { TourProvider } from '../src/onboarding/TourProvider';
import { resetTourForTests } from '../src/onboarding/tourStore';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { ToastHost, hideToast } from '../src/ui/Toast';

export interface GuideCtx {
  mock: MockApi;
  client: QueryClient;
  /** While true, `GET /v1/setup` fails as if offline (the record still saves). */
  failSetup: boolean;
}

export async function guideSetup(): Promise<GuideCtx> {
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  resetOnboardingForTests();
  resetTourForTests();
  setGuideHandlers(null);
  hideToast();
  targetsStore.setState({ rects: {}, tick: 0 });
  onboardingStore.setState({ hydrated: true });
  const mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 11, 8, 4, 30)) });
  const ctx: GuideCtx = {
    mock,
    client: createAppQueryClient({ queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } }),
    failSetup: false,
  };
  const t: Transport = {
    request: (r) =>
      ctx.failSetup && r.method === 'GET' && r.path === '/v1/setup'
        ? Promise.reject(new NetworkError('offline'))
        : mock.transport.request(r),
  };
  setMockApi(mock);
  setTransport(t);
  return ctx;
}

/** Signs up a new number and creates a business, as a new owner does; the intro is behind them. */
export async function newBusinessOwner(ctx: GuideCtx, mobile = '9900000021'): Promise<void> {
  const deviceId = await useSession.getState().ensureDeviceId();
  await ctx.mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const v = verifyResponseSchema.parse(
    (await ctx.mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } }))
      .body,
  );
  await useSession.getState().signIn(v);
  const made = await api('/v1/tenants', {
    method: 'POST',
    body: { personName: 'Meera Kumar', tenantName: 'Kumar Steels' },
    schema: createTenantResponseSchema,
  });
  await useSession.getState().enterTenant(made);
  const me = await api('/v1/me', { schema: meSchema });
  onboardingStore.getState().update(me.id, { introSeen: true, tourDone: true });
}

/** Waits for the profile (the guide starts only once the role is known). */
function MeGate({ children }: { children: ReactElement }) {
  const { data } = useMe();
  return data ? children : null;
}

export function guideWrap(ctx: GuideCtx, ui: ReactElement) {
  return render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 412, height: 915 }, insets: { top: 24, left: 0, right: 0, bottom: 0 } }}
    >
      <QueryClientProvider client={ctx.client}>
        <ThemeProvider>
          <UnitBasisProvider>
            <TourProvider>
              <MeGate>{ui}</MeGate>
            </TourProvider>
            <ToastHost />
          </UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );
}

const partyBase = { gstin: null, city: 'Raipur', paymentTermsText: '', isSelfTransporter: false, contacts: [] };
const post = (path: string, body: unknown) => api(path, { method: 'POST', idempotent: true, body });

/** Completes, through the API, every setup step before `step` (in the guide's order), as an owner would have. */
export async function doneBefore(step: SetupStepKey): Promise<void> {
  const todo = SETUP_STEPS.slice(0, SETUP_STEPS.indexOf(step));
  let companyId = '';
  for (const s of todo) {
    if (s === 'company') {
      const c = await api('/v1/companies', {
        method: 'POST',
        idempotent: true,
        body: { code: 'AIP', name: 'Aarav Ispat Pvt Ltd', gstin: null, orderPrefix: 'SO-AIP' },
        schema: companySchema,
      });
      companyId = c.id;
    }
    if (s === 'plant') await api('/v1/plants', { method: 'POST', idempotent: true, body: { companyId, name: 'Siltara', location: 'Raipur' }, schema: plantSchema });
    if (s === 'products')
      await post('/v1/products', { category: 'TMT', grade: 'Fe500D', sizeLabel: '12 mm', conversionPerMt: 0, standardLengths: [{ value: 12, unit: 'm' }], companyIds: [companyId] });
    if (s === 'customers')
      await post('/v1/parties', {
        ...partyBase,
        type: 'customer',
        name: 'Om Sai Steel Agency',
        defaultCommissionPerMt: null,
        addresses: [
          { kind: 'bill_to', label: 'Bill to', address: 'Link Road, Bilaspur', isDefault: true },
          { kind: 'ship_to', label: 'Site', address: 'Link Road, Bilaspur', isDefault: true },
        ],
      });
    if (s === 'partners') await post('/v1/parties', { ...partyBase, type: 'broker', name: 'Saxena Steel Brokers', defaultCommissionPerMt: 100, addresses: [] });
    if (s === 'team') await post('/v1/setup/skip', { step: 'team' });
  }
}

export const coachTitle = () => screen.getByTestId('coach-title').props.children as string;
