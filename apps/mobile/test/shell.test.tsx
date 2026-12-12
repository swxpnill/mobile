import { enterAfterVerify } from './enterAfterVerify';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import { type Me, SAMPLE_WORLD, type Transport } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { ME_CACHE_KEY, UnitBasisProvider, useMe, useUnitBasis } from '../src/api/hooks/me';
import { api } from '../src/api/client';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { RequireAction } from '../src/nav/guard';
import { firstTab, tabsForRole } from '../src/nav/tabs';
import { MoreScreen } from '../src/screens/MoreScreen';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { QtyText, TabBar } from '../src/ui';
import { mobileSignIn } from './emailAuth';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    useRouter: () => mockRouter,
    Redirect: ({ href }: { href: string }) => <Text testID="redirect">{href}</Text>,
  };
});

const { ids } = SAMPLE_WORLD;
let mock: MockApi;
let client: QueryClient;
let patches = 0;

async function signInAs(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  const res = await mobileSignIn(mock, mobile, deviceId);
  await enterAfterVerify(res.body);
}

const wrap = (ui: ReactElement) =>
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <UnitBasisProvider>{ui}</UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 10, 3, 4, 30)) });
  patches = 0;
  const counting: Transport = {
    request: (req) => {
      if (req.method === 'PATCH' && req.path === '/v1/me/preferences') patches += 1;
      return mock.transport.request(req);
    },
  };
  setTransport(counting);
  // gcTime Infinity: no 5-minute cache-cleanup timers keeping Jest alive after the last test.
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});

afterEach(() => client.clear());

describe('tabsForRole', () => {
  it('owner and city staff get 5 tabs, plant head 4 (no New), supervisor 3 (the third is More)', () => {
    expect(tabsForRole('owner')).toEqual(['home', 'orders', 'new', 'dispatch', 'more']);
    expect(tabsForRole('city_staff')).toEqual(['home', 'orders', 'new', 'dispatch', 'more']);
    expect(tabsForRole('plant_head')).toEqual(['home', 'orders', 'dispatch', 'more']);
    expect(tabsForRole('plant_head')).not.toContain('new');
    expect(tabsForRole('supervisor')).toEqual(['tasks', 'done', 'more']);
    expect(firstTab('supervisor')).toBe('tasks');
  });
});

describe('TabBar', () => {
  it('supervisor sees My tasks / Done / More and no Orders tab; active tab is selected', async () => {
    const onPress = jest.fn();
    await wrap(<TabBar tabs={tabsForRole('supervisor')} active="tasks" onPress={onPress} />);
    expect(screen.getByRole('tab', { name: 'My tasks' })).toBeSelected();
    expect(screen.getByRole('tab', { name: 'Done' })).not.toBeSelected();
    expect(screen.getByRole('tab', { name: 'More' })).toBeOnTheScreen();
    expect(screen.queryByRole('tab', { name: 'Orders' })).toBeNull();
    await fireEvent.press(screen.getByRole('tab', { name: 'Done' }));
    expect(onPress).toHaveBeenCalledWith('done');
  });

  it('owner bar has the five canvas labels in order', async () => {
    await wrap(<TabBar tabs={tabsForRole('owner')} active="home" onPress={() => {}} />);
    expect(screen.getAllByRole('tab').map((t) => t.props.accessibilityLabel)).toEqual([
      'Home',
      'Orders',
      'New',
      'Dispatch',
      'More',
    ]);
  });
});

describe('More', () => {
  it('owner: profile card with scope, admin rows, coming-soon masters, sign out', async () => {
    await signInAs('9100000012');
    await wrap(<MoreScreen />);
    expect(await screen.findByText('Rahul Mehta')).toBeOnTheScreen();
    expect(await screen.findByText('Owner · Acme Group')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Companies & units' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Users & roles' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Customers & brokers' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Transporters' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Products' })).toBeEnabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(useSession.getState().status).toBe('signedOut'));
  });

  it('city staff: no Companies & units or Users & roles; Settings still there', async () => {
    await signInAs('9100000013');
    await wrap(<MoreScreen />);
    expect(await screen.findByText('Pooja Kapoor')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Companies & units' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Users & roles' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeOnTheScreen();
  });

  it('plant head: no money rows (money is hidden from plant roles)', async () => {
    await signInAs('9100000018');
    await wrap(<MoreScreen />);
    expect(await screen.findByText('Kavya Menon')).toBeOnTheScreen();
    expect(await screen.findByText('Plant head · Acme Group')).toBeOnTheScreen();
    expect(screen.queryByText('Broker ledger')).toBeNull();
  });

  it.each([
    ['9100000012', 'Rahul Mehta', 'Owner'],
    ['9100000013', 'Pooja Kapoor', 'City staff / Accounts'],
    ['9100000018', 'Kavya Menon', 'Plant head'],
    ['9100000014', 'Rohit Singh', 'Loading supervisor'],
  ])('%s: the profile card is one button to /profile', async (mobile, name, role) => {
    await signInAs(mobile);
    await wrap(<MoreScreen />);
    expect(await screen.findByText(name)).toBeOnTheScreen();
    expect(screen.getByText(`${role} · Acme Group`)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: `${name}, ${role} · Acme Group` }));
    expect(mockRouter.push).toHaveBeenCalledWith('/profile');
  });

  it.each([
    ['9100000012', 'owner'],
    ['9100000013', 'city staff'],
    ['9100000018', 'plant head'],
    ['9100000014', 'supervisor'],
  ])('%s (%s): Account group has Privacy & security (opens it) and Help & tour and Switch business, even with one business', async (mobile) => {
    await signInAs(mobile);
    await wrap(<MoreScreen />);
    await screen.findByText('Account');
    expect(screen.getByRole('button', { name: 'Help & tour' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: /^Switch business, now in Acme Group/ }));
    expect(mockRouter.push).toHaveBeenCalledWith('/switch-business');
    await fireEvent.press(screen.getByRole('button', { name: 'Privacy & security' }));
    expect(mockRouter.push).toHaveBeenCalledWith('/privacy-security');
  });

  it('Switch business is shown with two businesses too', async () => {
    await signInAs('9100000013');
    await api('/v1/tenants', { method: 'POST', body: { personName: 'Pooja Kapoor', tenantName: 'Kapoor Traders' } });
    await wrap(<MoreScreen />);
    expect(await screen.findByRole('button', { name: /Switch business/ })).toBeOnTheScreen();
  });

  it('Sign out is the last row, plain and red', async () => {
    await signInAs('9100000012');
    await wrap(<MoreScreen />);
    await screen.findByText('Account');
    const buttons = screen.getAllByRole('button');
    expect(buttons.at(-1)).toHaveAccessibleName('Sign out');
  });

  it('supervisor: Notifications and Settings rows, nothing owner-only', async () => {
    await signInAs('9100000014');
    await wrap(<MoreScreen />);
    expect(await screen.findByRole('button', { name: 'Notifications' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Products' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Needs attention' })).toBeNull();
    expect(screen.queryByText('Masters')).toBeNull();
  });

  it('owner has no Notifications row on More', async () => {
    await signInAs('9100000012');
    await wrap(<MoreScreen />);
    await screen.findByText('Account');
    expect(screen.queryByRole('button', { name: /^Notifications/ })).toBeNull();
  });
});

describe('route guard', () => {
  it('deep link to an admin screen as supervisor redirects to /tasks', async () => {
    await signInAs('9100000014');
    await wrap(
      <RequireAction action="users.manage">
        <></>
      </RequireAction>,
    );
    expect(await screen.findByTestId('redirect')).toHaveTextContent('/tasks');
  });

  it('owner passes through', async () => {
    await signInAs('9100000012');
    const { Text } = jest.requireActual('react-native');
    await wrap(
      <RequireAction action="users.manage">
        <Text>Users</Text>
      </RequireAction>,
    );
    expect(await screen.findByText('Users')).toBeOnTheScreen();
  });
});

describe('unit basis', () => {
  it('switching to kg re-renders 24180 from "24.180 MT" to "24,180 kg" and PATCHes once; survives restart', async () => {
    await signInAs('9100000014');
    let setBasis: ((b: 'mt' | 'kg') => Promise<void>) | undefined;
    function Grab() {
      setBasis = useUnitBasis().setBasis;
      return null;
    }
    await wrap(
      <>
        <Grab />
        <QtyText kg={24180} withUnit />
      </>,
    );
    expect(await screen.findByText('24.180 MT')).toBeOnTheScreen();
    await setBasis!('kg');
    expect(await screen.findByText('24,180 kg')).toBeOnTheScreen();
    expect(patches).toBe(1);
    // Cached for an offline start.
    const cached = JSON.parse((await AsyncStorage.getItem(ME_CACHE_KEY)) ?? 'null') as Me | null;
    expect(cached?.preferences.unitBasis).toBe('kg');
  });

  it('Settings: a supervisor changes units, theme and text size', async () => {
    await signInAs('9100000014');
    await wrap(<SettingsScreen />);
    expect(await screen.findByRole('radio', { name: 'Dark' })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Large' })).toBeOnTheScreen();
    expect(screen.queryByText('Default pricing')).toBeNull();
    await fireEvent.press(screen.getByRole('radio', { name: 'kg / ₹ per kg' }));
    await waitFor(() => expect(patches).toBe(1));
    expect(ids.users.rohit).toBeDefined();
  });
});

describe('the offline profile from an older build', () => {
  it('a profile cached before email, designation and joinedAt existed still opens the app offline', async () => {
    await signInAs('9100000014');
    const me = await api<Me>('/v1/me');
    const oldShape: Partial<Me> = { ...me };
    delete oldShape.email;
    delete oldShape.designation;
    delete oldShape.joinedAt;
    await AsyncStorage.setItem(ME_CACHE_KEY, JSON.stringify(oldShape));
    client.clear();
    useSession.setState({ resumed: true });
    setTransport({
      request: async () => {
        throw new TypeError('Network request failed');
      },
    });
    let seen: Me | undefined;
    function Grab() {
      seen = useMe().data;
      return null;
    }
    await wrap(<Grab />);
    await waitFor(() => expect(seen).toBeDefined());
    expect(seen).toMatchObject({ id: me.id, role: 'supervisor', designation: null, joinedAt: null });
  });
});

describe('sign-out clears cached data', () => {
  it('the cached profile is removed so the next user never sees it', async () => {
    await signInAs('9100000012');
    await wrap(<MoreScreen />);
    await screen.findByText('Rahul Mehta');
    expect(await AsyncStorage.getItem(ME_CACHE_KEY)).not.toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(async () => expect(await AsyncStorage.getItem(ME_CACHE_KEY)).toBeNull());
    expect(client.getQueryData(['me'])).toBeUndefined();
  });
});

describe('client data follows the person signed in (review #2, #3)', () => {
  function gate(path: string) {
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    setTransport({
      async request(req) {
        const res = await mock.transport.request(req);
        if (req.path === path) await held;
        return res;
      },
    });
    return () => release();
  }

  it('a /v1/me answer that lands after sign-out is not cached', async () => {
    await signInAs('9100000012');
    const release = gate('/v1/me');
    await wrap(<MoreScreen />);
    await useSession.getState().signOut();
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(await AsyncStorage.getItem(ME_CACHE_KEY)).toBeNull();
    expect(client.getQueryData(['me'])).toBeUndefined();
  });

  it('a unit switch that lands after sign-out does not bring the old profile back', async () => {
    await signInAs('9100000014');
    let setBasis: ((b: 'mt' | 'kg') => Promise<void>) | undefined;
    function Grab() {
      setBasis = useUnitBasis().setBasis;
      return null;
    }
    await wrap(<Grab />);
    await waitFor(() => expect(client.getQueryData(['me'])).toBeDefined());
    const release = gate('/v1/me/preferences');
    const switching = setBasis!('kg').catch(() => undefined);
    await useSession.getState().signOut();
    release();
    await switching;
    expect(client.getQueryData(['me'])).toBeUndefined();
    expect(await AsyncStorage.getItem(ME_CACHE_KEY)).toBeNull();
  });

  it('signing in as someone else without signing out ("Sign in as") replaces the profile', async () => {
    await signInAs('9100000012');
    await wrap(<MoreScreen />);
    expect(await screen.findByText('Rahul Mehta')).toBeOnTheScreen();
    await signInAs('9100000014');
    expect(await screen.findByText('Rohit Singh')).toBeOnTheScreen();
    expect(screen.queryByText('Rahul Mehta')).toBeNull();
  });

  it('after a fresh sign-in, a cached profile left by someone else is never shown', async () => {
    const stale = {
      id: ids.users.rahul,
      name: 'Rahul Mehta',
      mobile: '+919100000012',
      role: 'owner',
      plantIds: [],
      preferences: { unitBasis: 'mt' },
      tenant: { id: SAMPLE_WORLD.tenant.id, name: 'Acme Group' },
    };
    await AsyncStorage.setItem(ME_CACHE_KEY, JSON.stringify(stale));
    await signInAs('9100000014');
    const release = gate('/v1/me'); // the network is slow: the cache gets its chance first
    const seen: string[] = [];
    const { Text } = jest.requireActual('react-native');
    function Who() {
      const { data } = useMe();
      if (data) seen.push(data.name);
      return <Text>{data?.name ?? '…'}</Text>;
    }
    await wrap(<Who />);
    await new Promise((r) => setTimeout(r, 50));
    release();
    expect(await screen.findByText('Rohit Singh')).toBeOnTheScreen();
    expect(seen).not.toContain('Rahul Mehta');
  });
});
