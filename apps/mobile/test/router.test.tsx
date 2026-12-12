// The real tabs layout under expo-router's test harness: role redirects and the back button.
import { enterAfterVerify } from './enterAfterVerify';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import { router, Stack, useNavigation, useRootNavigationState } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import type { ReactNode } from 'react';
import { Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { act, fireEvent } from '@testing-library/react-native';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import TabsLayout from '../app/(app)/(tabs)/_layout';
import { freshStartOn } from '../src/nav/freshStart';
import { tabOrder } from '../src/nav/tabs';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { setMockApi, setTransport } from '../src/api/transport';
import { DemoPeopleList } from '../src/screens/DemoPeopleList';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { mobileSignIn } from './emailAuth';

let mock: MockApi;
let client: QueryClient;

async function signInAs(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  const res = await mobileSignIn(mock, mobile, deviceId);
  await enterAfterVerify(res.body);
}

function Providers({ children }: { children: ReactNode }) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <UnitBasisProvider>{children}</UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const tab = (name: string) => () => <Text>{`${name} screen`}</Text>;
const routes = {
  '(tabs)/_layout': TabsLayout,
  '(tabs)/home': tab('home'),
  '(tabs)/orders': tab('orders'),
  '(tabs)/new': tab('new'),
  '(tabs)/dispatch': tab('dispatch'),
  '(tabs)/more': tab('more'),
  '(tabs)/tasks': tab('tasks'),
  '(tabs)/done': tab('done'),
  profile: tab('profile'),
};

beforeEach(async () => {
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 10, 3, 4, 30)) });
  setTransport(mock.transport);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});

afterEach(() => client.clear());

describe('tabs layout', () => {
  it('a supervisor sent to /home lands on My tasks', async () => {
    await signInAs('9100000014');
    await renderRouter(routes, { initialUrl: '/home', wrapper: Providers });
    expect(await screen.findByText('tasks screen')).toBeOnTheScreen();
    expect(screen).toHavePathname('/tasks');
  });

  it('back from a supervisor’s first tab has nowhere to go (it does not bounce through Home)', async () => {
    await signInAs('9100000014');
    await renderRouter(routes, { initialUrl: '/tasks', wrapper: Providers });
    await screen.findByText('tasks screen');
    expect(router.canGoBack()).toBe(false);
  });

  it('back from Done returns to My tasks', async () => {
    await signInAs('9100000014');
    await renderRouter(routes, { initialUrl: '/tasks', wrapper: Providers });
    await screen.findByText('tasks screen');
    await act(async () => router.navigate('/done'));
    expect(await screen.findByText('done screen')).toBeOnTheScreen();
    await act(async () => router.back());
    expect(await screen.findByText('tasks screen')).toBeOnTheScreen();
  });

  it('a supervisor reaches More, and it is their last tab', async () => {
    await signInAs('9100000014');
    await renderRouter(routes, { initialUrl: '/tasks', wrapper: Providers });
    await screen.findByText('tasks screen');
    expect(screen.getAllByRole('tab').map((t) => t.props.accessibilityLabel)).toEqual(['My tasks', 'Done', 'More']);
    await fireEvent.press(screen.getByRole('tab', { name: 'More' }));
    expect(await screen.findByText('more screen')).toBeOnTheScreen();
    expect(screen).toHavePathname('/more');
  });

  it('an owner opens on Home', async () => {
    await signInAs('9100000012');
    await renderRouter(routes, { initialUrl: '/home', wrapper: Providers });
    expect(await screen.findByText('home screen')).toBeOnTheScreen();
    expect(router.canGoBack()).toBe(false);
  });
});

describe('New tab (board 39)', () => {
  async function openSheet() {
    await signInAs('9100000012'); // Rahul, owner
    await renderRouter(routes, { initialUrl: '/home', wrapper: Providers });
    await screen.findByText('home screen');
    await fireEvent.press(screen.getByRole('tab', { name: 'New' }));
    expect(await screen.findByText('What do you want to add?')).toBeOnTheScreen();
  }

  it('tapping New opens the Create new sheet over the current tab, without navigating', async () => {
    await openSheet();
    expect(screen).toHavePathname('/home');
    expect(screen.getByText('home screen')).toBeOnTheScreen();
    expect(screen.queryByText('new screen')).toBeNull();
  });

  it('the ✕ closes the sheet', async () => {
    await openSheet();
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('What do you want to add?')).toBeNull();
    expect(screen).toHavePathname('/home');
  });

  it('a tap on the backdrop closes the sheet', async () => {
    await openSheet();
    await fireEvent.press(screen.getByTestId('sheet-backdrop', { includeHiddenElements: true }));
    expect(screen.queryByText('What do you want to add?')).toBeNull();
  });

  it('Android Back closes the sheet and stays on the tab', async () => {
    await openSheet();
    await fireEvent(screen.getByTestId('sheet-modal'), 'requestClose');
    expect(screen.queryByText('What do you want to add?')).toBeNull();
    expect(screen).toHavePathname('/home');
  });
});

type NavState = { index?: number; routes: { name: string; state?: NavState }[] } | undefined;
let lastState: NavState;
let demoNav: Parameters<typeof freshStartOn>[0];
const tree = (st: NavState): string =>
  st ? `[${st.routes.map((r, i) => (i === st.index ? '*' : '') + r.name + tree(r.state)).join(',')}]` : '';

describe('person switch (F1.11)', () => {
  const stackRoutes = {
    _layout: function Root() {
      lastState = useRootNavigationState() as unknown as NavState;
      return <Stack screenOptions={{ headerShown: false }} />;
    },
    ...routes,
    'demo-tools': function DemoTools() {
      demoNav = useNavigation() as typeof demoNav;
      return <Text>demo screen</Text>;
    },
  };

  it('switching from Demo tools gives the new person fresh tabs: Back has nowhere to go', async () => {
    await signInAs('9100000014'); // Rohit, supervisor
    await renderRouter(stackRoutes, { initialUrl: '/tasks', wrapper: Providers });
    await screen.findByText('tasks screen');
    await act(async () => router.navigate('/profile'));
    await screen.findByText('profile screen');
    await act(async () => router.push('/demo-tools'));
    await screen.findByText('demo screen');

    // What DemoPeopleList does: new session, then a fresh start on the first tab.
    await act(async () => signInAs('9100000013')); // Pooja, city staff
    await act(async () => freshStartOn(demoNav, 'city_staff'));
    expect(await screen.findByText('home screen')).toBeOnTheScreen();
    // Android Back from the new person's first tab must leave the app, not visit a tab left
    // over from the previous person (a supervisor's Profile, or a hidden tab that redirects).
    await act(async () => {
      router.back();
    });
    const after = tree(lastState);
    expect(after).toBe('[*__root[*(tabs)[*home]]]');
  });

  it('a supervisor → owner switch through Demo tools lands on Home with no ROUTE_NAMES_CHANGED (F3 carry-over c)', async () => {
    const error = jest.spyOn(console, 'error');
    const warn = jest.spyOn(console, 'warn');
    // Every (tabs) navigator state the root ever held, by key: the route names it carried.
    const tabsSeen = new Map<string, string[][]>();
    type Node = { key?: string; routeNames?: string[]; routes?: { name: string; state?: Node }[] };
    const collect = (st: Node | undefined) => {
      for (const r of st?.routes ?? []) {
        if (r.name === '(tabs)' && r.state?.key && r.state.routeNames) {
          const seen = tabsSeen.get(r.state.key) ?? [];
          const last = seen.at(-1);
          if (!last || last.join() !== r.state.routeNames.join()) seen.push([...r.state.routeNames]);
          tabsSeen.set(r.state.key, seen);
        }
        collect(r.state);
      }
    };
    // The app's own shape: root stack → (app) stack → (tabs); Demo tools is a screen of (app).
    const appRoutes = {
      _layout: function Root() {
        collect(useRootNavigationState() as unknown as Node);
        return <Stack screenOptions={{ headerShown: false }} />;
      },
      '(app)/_layout': function AppLayout() {
        collect(useRootNavigationState() as unknown as Node);
        return <Stack screenOptions={{ headerShown: false }} />;
      },
      ...Object.fromEntries(Object.entries(routes).map(([k, v]) => [`(app)/${k}`, v])),
      '(app)/demo-tools': function DemoTools() {
        return <DemoPeopleList controls={mock.controls} />;
      },
    };
    setMockApi(mock);
    try {
      await signInAs('9100000014'); // Rohit, supervisor
      await renderRouter(appRoutes, { initialUrl: '/tasks', wrapper: Providers });
      await screen.findByText('tasks screen');
      await act(async () => router.navigate('/profile'));
      await screen.findByText('profile screen');
      await act(async () => router.push('/demo-tools'));
      const before = new Set(tabsSeen.keys());

      await fireEvent.press(await screen.findByRole('button', { name: /^Rahul Mehta/ }));
      expect(await screen.findByText('home screen')).toBeOnTheScreen();
      expect(screen).toHavePathname('/home');

      // The tabs the reset created carry the owner's tab order from the start: the mounted
      // navigator never has to send ROUTE_NAMES_CHANGED (which a switch could leave unhandled).
      const created = [...tabsSeen.entries()].filter(([k]) => !before.has(k)).map(([, v]) => v);
      expect(created).toEqual([[tabOrder('owner')]]);
      const mentions = [...error.mock.calls, ...warn.mock.calls].filter((args) =>
        args.some((a) => String(a).includes('ROUTE_NAMES_CHANGED')),
      );
      expect(mentions).toEqual([]);
    } finally {
      error.mockRestore();
      warn.mockRestore();
      setMockApi(null);
    }
  });
});
