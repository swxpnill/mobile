// TON-62 screens 47–51 and Switch business, under expo-router's test harness with the real routes.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import { Stack } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';
import type { ReactNode } from 'react';
import { Text } from 'react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { fireEvent, waitFor } from '@testing-library/react-native';
import {
  SAMPLE_WORLD,
  type Transport,
  type TransportRequest,
  meSchema,
  verifyResponseSchema,
} from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import Index from '../app/index';
import AccountLayout from '../app/(account)/_layout';
import NewHere from '../app/(account)/new-here';
import CreateBusiness from '../app/(account)/create-business';
import Invitations from '../app/(account)/invitations';
import ChooseBusiness from '../app/(account)/choose-business';
import SwitchBusiness from '../app/(app)/switch-business';
import TabsLayout from '../app/(app)/(tabs)/_layout';
import Profile from '../app/(app)/(tabs)/profile';
import More from '../app/(app)/(tabs)/more';
import { api } from '../src/api/client';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { auditA11y } from './a11y/audit';

const ids = SAMPLE_WORLD.ids;
const MIN = 60_000;
let mock: MockApi;
let clock: ReturnType<typeof createFakeClock>;
let client: QueryClient;
let sent: TransportRequest[];

function spy(inner: Transport): Transport {
  return {
    request: (req) => {
      sent.push(req);
      return inner.request(req);
    },
  };
}

function Providers({ children }: { children: ReactNode }) {
  return (
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <UnitBasisProvider>{children}</UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const stub = (name: string) => () => <Text>{`${name} screen`}</Text>;
const routes = {
  index: Index,
  'sign-in': stub('sign-in'),
  '(account)/_layout': AccountLayout,
  '(account)/new-here': NewHere,
  '(account)/create-business': CreateBusiness,
  '(account)/invitations': Invitations,
  '(account)/choose-business': ChooseBusiness,
  '(app)/_layout': () => <Stack screenOptions={{ headerShown: false }} />,
  '(app)/switch-business': SwitchBusiness,
  '(app)/(tabs)/_layout': TabsLayout,
  '(app)/(tabs)/home': stub('home'),
  '(app)/(tabs)/orders': stub('orders'),
  '(app)/(tabs)/new': stub('new'),
  '(app)/(tabs)/dispatch': stub('dispatch'),
  '(app)/(tabs)/more': More,
  '(app)/(tabs)/tasks': stub('tasks'),
  '(app)/(tabs)/done': stub('done'),
  '(app)/(tabs)/profile': Profile,
};

/** The verify step: the person is signed in, no business entered (what Verify does before routing). */
async function verifyAs(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
  const res = await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/verify',
    headers: {},
    body: { mobile, code: '123456', deviceId },
  });
  const v = verifyResponseSchema.parse(res.body);
  await useSession.getState().signIn(v);
  return v;
}

/** Rajesh (owner) invites a number to the sample business, as a supervisor at Siltara. */
async function inviteAsOwner(mobile: string, name = 'Meera Jain') {
  const owner = await mock.controls.signInAs(ids.users.rajesh, 'owner-phone');
  const res = await mock.transport.request({
    method: 'POST',
    path: '/v1/users',
    headers: { authorization: `Bearer ${owner.accessToken}`, 'idempotency-key': `k-${mobile}` },
    body: { name, mobile, role: 'supervisor', plantIds: [ids.plants.siltara] },
  });
  expect(res.status).toBe(201);
}

const start = () => renderRouter(routes, { initialUrl: '/', wrapper: Providers });
const audit = () => expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);

beforeEach(async () => {
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  clock = createFakeClock(Date.UTC(2026, 10, 3, 4, 30));
  // The screens read the phone's clock ("2 h ago", "Expires in"); keep it on the mock's.
  jest.spyOn(Date, 'now').mockImplementation(() => clock.now());
  mock = await createMockApi({ clock });
  sent = [];
  setTransport(spy(mock.transport));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
});

afterEach(() => {
  client.clear();
  jest.restoreAllMocks();
});

describe('New here (48) and Create business (49)', () => {
  it('a new number lands on New here, which passes the audit', async () => {
    await verifyAs('9899900001');
    await start();
    expect(await screen.findByText('You’re new here')).toBeOnTheScreen();
    expect(screen.getByText('+91 98999 00001 verified')).toBeOnTheScreen();
    audit();
  });

  it('"I run a steel business" → Create business; creating "Jain Steels" lands on Home in it', async () => {
    await verifyAs('9899900001');
    await start();
    await fireEvent.press(await screen.findByRole('button', { name: /I run a steel business/ }));
    expect(await screen.findByText('Create your business')).toBeOnTheScreen();
    audit();
    await fireEvent.changeText(screen.getByLabelText('Your name'), 'Meera Jain');
    await fireEvent.changeText(screen.getByLabelText('Business group name'), 'Jain Steels');
    expect(screen.getByText('Jain Steels')).toBeOnTheScreen(); // the preview
    expect(screen.getByText(/You’ll be the Owner/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));
    expect(await screen.findByText('home screen')).toBeOnTheScreen();
    expect(useSession.getState().status).toBe('signedIn');
    const me = await api('/v1/me', { schema: meSchema });
    expect(me).toMatchObject({ role: 'owner', tenant: { name: 'Jain Steels' } });
  });

  it('"Check again" asks the server again and shows an invitation that arrived meanwhile', async () => {
    await verifyAs('9899900002');
    await start();
    await screen.findByText('You’re new here');
    await inviteAsOwner('9899900002');
    const before = sent.filter((r) => r.path === '/v1/session').length;
    await fireEvent.press(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('You’ve been invited')).toBeOnTheScreen();
    expect(sent.filter((r) => r.path === '/v1/session').length).toBeGreaterThan(before);
  });
});

describe('Invitations (50)', () => {
  it('Join lands on the role’s first tab (a supervisor: Tasks), in that business', async () => {
    await inviteAsOwner('9899900002');
    await verifyAs('9899900002');
    await start();
    expect(await screen.findByText('You’ve been invited')).toBeOnTheScreen();
    expect(screen.getByText(/Invited by Rajesh Agrawal/)).toBeOnTheScreen();
    expect(screen.getByText('Weighs trucks at Siltara, no prices')).toBeOnTheScreen();
    audit();
    await fireEvent.press(screen.getByRole('button', { name: /Join Agrawal Group/ }));
    expect(await screen.findByText('tasks screen')).toBeOnTheScreen();
    expect(useSession.getState()).toMatchObject({ status: 'signedIn', tenantId: SAMPLE_WORLD.tenant.id });
  });

  it('Decline removes the card (nothing left: New here)', async () => {
    await inviteAsOwner('9899900002');
    await verifyAs('9899900002');
    await start();
    await fireEvent.press(await screen.findByRole('button', { name: /Decline Agrawal Group/ }));
    expect(await screen.findByText('You’re new here')).toBeOnTheScreen();
    expect(screen.queryByText('Agrawal Group')).toBeNull();
  });
});

describe('Choose business (51) and Switch business', () => {
  /** Priya: city staff in the sample business, and owner of one she makes a minute later. */
  async function priyaInTwo() {
    await verifyAs('9826100013');
    clock.advance(MIN);
    await api('/v1/tenants', { method: 'POST', body: { personName: 'Priya Sharma', tenantName: 'Sharma Traders' } });
  }

  it('two businesses → Choose business, "Last used" on the most recent; choosing one enters it', async () => {
    await priyaInTwo();
    await useSession.getState().leaveToChooser();
    await start();
    expect(await screen.findByText('Choose a business')).toBeOnTheScreen();
    expect(screen.getByText('Signed in as +91 98261 00013')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /Sharma Traders.*Last used/ })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /^Agrawal Group/ })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Agrawal Group.*Last used/ })).toBeNull();
    audit();
    await fireEvent.press(screen.getByRole('button', { name: /^Agrawal Group/ }));
    expect(await screen.findByText('home screen')).toBeOnTheScreen();
    expect(useSession.getState().tenantId).toBe(SAMPLE_WORLD.tenant.id);
  });

  it('Switch business from More changes the business and empties the old one’s cached data', async () => {
    await priyaInTwo();
    await useSession.getState().chooseTenant(SAMPLE_WORLD.tenant.id);
    client.setQueryData(['orders', 'list', 'cached-for-test'], { items: ['an old order'] });
    await renderRouter(routes, { initialUrl: '/more', wrapper: Providers });
    await fireEvent.press(await screen.findByRole('button', { name: /Switch business/ }));
    await fireEvent.press(await screen.findByRole('button', { name: /^Sharma Traders/ }));
    await waitFor(() => expect(useSession.getState().tenantId).not.toBe(SAMPLE_WORLD.tenant.id));
    const me = await api('/v1/me', { schema: meSchema });
    expect(me.tenant.name).toBe('Sharma Traders');
    expect(client.getQueryData(['orders', 'list', 'cached-for-test'])).toBeUndefined();
  });
});

describe('Profile (supervisors)', () => {
  it('has Switch business too', async () => {
    const pair = await mock.controls.signInAs(ids.users.ravi, await useSession.getState().ensureDeviceId());
    await useSession.getState().signIn(pair);
    await renderRouter(routes, { initialUrl: '/profile', wrapper: Providers });
    expect(await screen.findByRole('button', { name: /Switch business/ })).toBeOnTheScreen();
  });
});
