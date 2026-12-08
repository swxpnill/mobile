// F5 Task 8: every colour on screen comes from the active palette (Graphite dark and light).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { setupStatus } from '@tonnage/shared';
import { render, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SAMPLE_WORLD } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { setMockApi, setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { setDevicePrefs } from '../src/prefs/device';
import { resetUnitFilterForTests } from '../src/prefs/unitFilter';
import { CreateSheet } from '../src/screens/create/CreateSheet';
import { DispatchScreen } from '../src/screens/dispatch/DispatchScreen';
import { HomeScreen } from '../src/screens/home/HomeScreen';
import { SetupHome } from '../src/screens/setup/SetupHome';
import { MoreScreen } from '../src/screens/MoreScreen';
import { NotificationsScreen } from '../src/screens/notifications/NotificationsScreen';
import { OrdersScreen } from '../src/screens/orders/OrdersScreen';
import { CoachCard } from '../src/onboarding/CoachCard';
import { stepsFor } from '../src/onboarding/tours';
import { WelcomeScreen } from '../src/onboarding/WelcomeScreen';
import { HelpTourScreen } from '../src/screens/help/HelpTourScreen';
import { ProfileScreen } from '../src/screens/ProfileScreen';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { darkTokens, lightTokens } from '../src/theme/tokens';
import { collectColors, palette } from './palette';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: () => true };
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => ({}),
    useFocusEffect: () => undefined,
    useNavigation: () => ({ addListener: () => () => undefined, dispatch: jest.fn(), reset: jest.fn() }),
    Redirect: ({ href }: { href: string }) => <Text>{href}</Text>,
  };
});

const NOW = Date.UTC(2026, 10, 19, 6, 0);
const { ids } = SAMPLE_WORLD;
let mock: MockApi;
let client: QueryClient;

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

async function signIn(userId: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await useSession.getState().signIn(await mock.controls.signInAs(userId, deviceId));
}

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
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  mock = await createMockApi({ clock: createFakeClock(NOW), seedOrders: true });
  setTransport(null);
  setMockApi(mock);
});

afterEach(() => {
  client.clear();
  setMockApi(null);
});

const SCREENS: { name: string; user: string; ui: () => ReactElement; ready: string | RegExp }[] = [
  { name: 'Home', user: ids.users.rahul, ui: () => <HomeScreen />, ready: 'In plant now' },
  { name: 'Orders', user: ids.users.rahul, ui: () => <OrdersScreen />, ready: /orders$/ },
  { name: 'Dispatch', user: ids.users.rahul, ui: () => <DispatchScreen />, ready: 'Dispatch' },
  { name: 'More', user: ids.users.rahul, ui: () => <MoreScreen />, ready: 'Needs attention' },
  { name: 'Settings', user: ids.users.rahul, ui: () => <SettingsScreen />, ready: 'Appearance' },
  { name: 'Notifications', user: ids.users.rahul, ui: () => <NotificationsScreen />, ready: 'Notifications' },
  { name: 'Create sheet', user: ids.users.rahul, ui: () => <CreateSheet visible onClose={jest.fn()} />, ready: 'Create new' },
  { name: 'Profile (supervisor)', user: ids.users.rohit, ui: () => <ProfileScreen />, ready: 'Notifications' },
  { name: 'Help & tour', user: ids.users.rahul, ui: () => <HelpTourScreen />, ready: 'What your team sees' },
  { name: 'Welcome back', user: ids.users.rohit, ui: () => <WelcomeScreen />, ready: 'Welcome back' },
  {
    name: 'Setup card (TON-62 PR 3a)',
    user: ids.users.rahul,
    ui: () => (
      <SetupHome
        status={setupStatus(
          { companies: [{ name: 'Alpha Ispat Pvt Ltd', code: 'ALP' }], plants: [], products: 0, customers: 0, brokers: 0, transporters: 0, teammates: 0, firstOrderNumber: null },
          { offered: true, dismissed: false, skipped: ['team'] },
        )}
        onHidden={jest.fn()}
      />
    ),
    ready: 'Set up Tonnage',
  },
  {
    name: 'Tour coach card',
    user: ids.users.rahul,
    ui: () => (
      <CoachCard step={stepsFor('owner', 'Rahul')[1]!} index={1} total={8} lastLabel="Start using Tonnage" onBack={jest.fn()} onNext={jest.fn()} onLayoutHeight={jest.fn()} />
    ),
    ready: 'What still has to go out',
  },
];

describe.each(['dark', 'light'] as const)('%s theme: only palette colours', (scheme) => {
  it.each(SCREENS.map((s) => [s.name, s] as const))('%s', async (_name, s) => {
    await setDevicePrefs({ themeMode: scheme });
    await signIn(s.user);
    await wrap(s.ui());
    expect((await screen.findAllByText(s.ready)).length).toBeGreaterThan(0);
    const allowed = palette(scheme);
    const used = collectColors(screen.toJSON());
    const t = scheme === 'dark' ? darkTokens : lightTokens;
    // The walk really sees the screen: its text colour is there.
    expect(used.has(t.tx) || used.has(t.tx2)).toBe(true);
    const stray = [...used].filter(([c]) => !allowed.has(c)).map(([c, where]) => `${c} (${where})`);
    expect(stray).toEqual([]);
  });
});
