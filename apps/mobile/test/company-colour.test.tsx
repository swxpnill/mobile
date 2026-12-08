// F2.11: Home dashboard and Orders list (canvas 02, 03, 38) on the demo seed.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { render, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import { StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SAMPLE_WORLD } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { setMockApi, setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { resetUnitFilterForTests } from '../src/prefs/unitFilter';
import { DispatchScreen } from '../src/screens/dispatch/DispatchScreen';
import { OrdersScreen } from '../src/screens/orders/OrdersScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { unitTagColors } from '../src/theme/tokens';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({}) }));

const NOW = Date.UTC(2026, 10, 3, 4, 30); // Tue 3 Nov 2026, 10:00 IST
const { ids } = SAMPLE_WORLD;
let mock: MockApi;
let client: QueryClient;

async function signIn(userId: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await useSession.getState().signIn(await mock.controls.signInAs(userId, deviceId));
}

const wrap = (ui: ReactElement) =>
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <UnitBasisProvider>{ui}</UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );

async function setup(seedOrders = true) {
  mock = await createMockApi({ clock: createFakeClock(NOW), seedOrders });
  setTransport(null);
  setMockApi(mock);
  await signIn(ids.users.rahul);
}

// Pin "now" for greetings, dates and ages without faking timers (search debounce needs real ones).
let nowSpy: jest.SpyInstance;
beforeAll(() => {
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterAll(() => nowSpy.mockRestore());

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  resetUnitFilterForTests();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await setup();
});

afterEach(() => {
  client.clear();
  setMockApi(null);
});


/** Sets a company's colour behind the screen's back, as the owner on another phone. */
async function setColour(companyId: string, colorSlot: number | null) {
  const headers = { authorization: `Bearer ${useSession.getState().accessToken}` };
  const path = `/v1/companies/${companyId}`;
  const cur = await mock.transport.request({ method: 'GET', path, headers });
  const { version } = cur.body as { version: number };
  const res = await mock.transport.request({ method: 'PATCH', path, headers, body: { colorSlot, version } });
  expect(res.status).toBe(200);
}

const tagBg = (el: { props: Record<string, unknown> }) =>
  (StyleSheet.flatten(el.props.style as never) as { backgroundColor?: string }).backgroundColor;

describe('company colour', () => {
  it('a company with colorSlot 3 shows its tag in slot 3 on Orders and Dispatch', async () => {
    await setColour(ids.companies.ALP, 3);
    const first = await wrap(<OrdersScreen />);
    const tags = await screen.findAllByLabelText('Unit ALP');
    for (const t of tags) expect(tagBg(t)).toBe(unitTagColors(3, 'light').bg);
    await first.unmount();
    await wrap(<DispatchScreen />);
    const onBoard = await screen.findAllByLabelText('Unit ALP');
    for (const t of onBoard) expect(tagBg(t)).toBe(unitTagColors(3, 'light').bg);
  });

  it("automatic companies keep today's colours", async () => {
    await wrap(<OrdersScreen />);
    // ALP is first by code: automatic slot 0.
    const tags = await screen.findAllByLabelText('Unit ALP');
    for (const t of tags) expect(tagBg(t)).toBe(unitTagColors(0, 'light').bg);
  });
});
