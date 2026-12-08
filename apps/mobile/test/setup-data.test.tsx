// TON-62 PR 3a: the app's setup status (hooks, refresh after saves, where each step goes).
import { renderHook, waitFor } from '@testing-library/react-native';
import { QueryClientProvider, useMutation } from '@tanstack/react-query';
import { enterAfterVerify } from './enterAfterVerify';
import * as SecureStore from 'expo-secure-store';
import type { ReactNode } from 'react';
import { type SetupStatus, setupStatus } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { api } from '../src/api/client';
import { useSetup } from '../src/api/hooks/setup';
import { createAppQueryClient } from '../src/api/queryClient';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { stepHref } from '../src/screens/setup/stepRoutes';

let mock: MockApi;

async function signIn(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } });
  await enterAfterVerify(res.body);
}

const testClient = () => createAppQueryClient({ queries: { retry: false }, mutations: { gcTime: Infinity } });

function wrapper(client = testClient()) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 11, 7, 4, 30)) });
  setTransport(mock.transport);
});

describe('useSetup', () => {
  it('loads for the owner and is off for city staff', async () => {
    await signIn('9100000012');
    const owner = await renderHook(() => useSetup(), { wrapper: wrapper() });
    await waitFor(() => expect(owner.result.current.data?.total).toBe(7));
    await useSession.getState().signOut();
    await signIn('9100000013');
    const staff = await renderHook(() => useSetup(), { wrapper: wrapper() });
    await new Promise((r) => setTimeout(r, 50));
    expect(staff.result.current.fetchStatus).toBe('idle');
    expect(staff.result.current.data).toBeUndefined();
  });

  it('a save elsewhere refreshes setup', async () => {
    await signIn('9100000012');
    const client = testClient();
    const { result } = await renderHook(
      () => ({
        setup: useSetup(),
        order: useMutation({
          mutationFn: () =>
            api('/v1/setup/dismiss', { method: 'POST', idempotent: true }), // any successful write
        }),
      }),
      { wrapper: wrapper(client) },
    );
    await waitFor(() => expect(result.current.setup.data).toBeDefined());
    const before = result.current.setup.dataUpdatedAt;
    await result.current.order.mutateAsync();
    await waitFor(() => expect(result.current.setup.dataUpdatedAt).toBeGreaterThan(before));
    expect(result.current.setup.data?.dismissed).toBe(true);
  });
});

describe('stepHref', () => {
  const empty = setupStatus(
    { companies: [], plants: [], products: 0, customers: 0, brokers: 0, transporters: 0, teammates: 0, firstOrderNumber: null },
    { offered: true, dismissed: false, skipped: [] },
  ) as SetupStatus;

  it('maps every step and waits plant on a company', () => {
    expect(stepHref('company', empty, null)).toBe('/companies/new');
    expect(stepHref('plant', empty, null)).toBeNull();
    expect(stepHref('plant', empty, 'c1')).toEqual({ pathname: '/companies/plant', params: { companyId: 'c1' } });
    expect(stepHref('products', empty, null)).toBe('/products/form');
    expect(stepHref('customers', empty, null)).toEqual({ pathname: '/parties/form', params: { type: 'customer' } });
    expect(stepHref('partners', empty, null)).toEqual({ pathname: '/parties/form', params: { type: 'broker' } });
    expect(stepHref('team', empty, null)).toBe('/users/invite');
    expect(stepHref('firstOrder', empty, null)).toBe('/order-form');
  });

  it('with guide, every step adds ?guide=<step>', () => {
    const g = { guide: true };
    expect(stepHref('company', empty, null, g)).toEqual({ pathname: '/companies/new', params: { guide: 'company' } });
    expect(stepHref('plant', empty, 'c1', g)).toEqual({ pathname: '/companies/plant', params: { companyId: 'c1', guide: 'plant' } });
    expect(stepHref('partners', empty, null, g)).toEqual({ pathname: '/parties/form', params: { type: 'broker', guide: 'partners' } });
    expect(stepHref('firstOrder', empty, null, g)).toEqual({ pathname: '/order-form', params: { guide: 'firstOrder' } });
    expect(stepHref('plant', empty, null, g)).toBeNull();
  });
});
