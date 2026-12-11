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
import { SAMPLE_WORLD, type Transport, type TransportRequest, meSchema } from '@tonnage/shared';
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
import { loginAs, ownerInvites, registerAndVerify } from './emailAuth';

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

const MEERA = { name: 'Meera Kumar', email: 'meera@kumarsteels.example', mobile: '9899900001' };

/** The verify step: the person is signed in, no business entered (what E3 does before routing). */
async function verifyAs(who = MEERA) {
  const v = await registerAndVerify(mock, who);
  await useSession.getState().signIn(v);
  return v;
}

const inviteMeera = () => ownerInvites(mock, MEERA);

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
  it('a new email lands on New here, which names the email and passes the audit', async () => {
    await verifyAs();
    await start();
    expect(await screen.findByText('You’re new here')).toBeOnTheScreen();
    expect(screen.getByText('meera@kumarsteels.example verified')).toBeOnTheScreen();
    expect(screen.getByText('Your email isn’t part of any business on Tonnage yet. How are you joining?')).toBeOnTheScreen();
    expect(
      screen.getByText(/Ask your owner to invite meera@kumarsteels\.example in Tonnage → Users\. Your invite appears here automatically\./),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/\+91/)).toBeNull();
    audit();
  });

  it('"Invited on a different email? Sign in with it" signs out to Sign in', async () => {
    await verifyAs();
    await start();
    await screen.findByText('You’re new here');
    await fireEvent.press(screen.getByRole('button', { name: /Sign in with it/ }));
    expect(await screen.findByText('sign-in screen')).toBeOnTheScreen();
    expect(useSession.getState().status).toBe('signedOut');
  });

  it('"I run a steel business" → Create business with the account card; "Kumar Steels" lands on Home in it', async () => {
    await verifyAs();
    await start();
    await fireEvent.press(await screen.findByRole('button', { name: /I run a steel business/ }));
    expect(await screen.findByText('Create your business')).toBeOnTheScreen();
    expect(screen.getByText('One thing and you’re in. Companies, plants and products come next — the setup guide shows you how.')).toBeOnTheScreen();
    expect(screen.getByText('Meera Kumar')).toBeOnTheScreen(); // the account card
    expect(screen.getByText('meera@kumarsteels.example · +91 98999 00001')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Your name')).toBeNull(); // the account already has a name
    audit();
    await fireEvent.changeText(screen.getByLabelText('Business group name'), 'Kumar Steels');
    expect(screen.getByText('Kumar Steels')).toBeOnTheScreen(); // the preview
    expect(screen.getByText('You’ll be the Owner · full access')).toBeOnTheScreen();
    expect(screen.getByText('Free to start. You can rename it later in Settings.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));
    expect(await screen.findByText('home screen')).toBeOnTheScreen();
    expect(useSession.getState().status).toBe('signedIn');
    const me = await api('/v1/me', { schema: meSchema });
    expect(me).toMatchObject({ role: 'owner', name: 'Meera Kumar', tenant: { name: 'Kumar Steels' } });
  });

  it('"Check again" asks the server again and shows an invitation that arrived meanwhile', async () => {
    await verifyAs();
    await start();
    await screen.findByText('You’re new here');
    await inviteMeera();
    const before = sent.filter((r) => r.path === '/v1/session').length;
    await fireEvent.press(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('You’ve been invited')).toBeOnTheScreen();
    expect(sent.filter((r) => r.path === '/v1/session').length).toBeGreaterThan(before);
  });
});

describe('Invitations (50)', () => {
  it('names the email the invites were sent to; Join lands on the role’s first tab (a supervisor: Tasks)', async () => {
    await inviteMeera();
    await verifyAs();
    await start();
    expect(await screen.findByText('You’ve been invited')).toBeOnTheScreen();
    expect(
      screen.getByText('Invites sent to meera@kumarsteels.example. You can belong to more than one business.'),
    ).toBeOnTheScreen();
    expect(screen.getByText(/Invited by Rahul Mehta/)).toBeOnTheScreen();
    expect(screen.getByText('Weighs trucks at Birchwood, no prices')).toBeOnTheScreen();
    audit();
    await fireEvent.press(screen.getByRole('button', { name: /Join Acme Group/ }));
    expect(await screen.findByText('tasks screen')).toBeOnTheScreen();
    expect(useSession.getState()).toMatchObject({ status: 'signedIn', tenantId: SAMPLE_WORLD.tenant.id });
  });

  it('Decline removes the card (nothing left: New here)', async () => {
    await inviteMeera();
    await verifyAs();
    await start();
    await fireEvent.press(await screen.findByRole('button', { name: /Decline Acme Group/ }));
    expect(await screen.findByText('You’re new here')).toBeOnTheScreen();
    expect(screen.queryByText('Acme Group')).toBeNull();
  });
});

describe('Choose business (51) and Switch business', () => {
  /** Pooja: city staff in the sample business, and owner of one she makes a minute later. */
  async function poojaInTwo() {
    await useSession.getState().signIn(await loginAs(mock, 'pooja.kapoor@acme.example'));
    clock.advance(MIN);
    await api('/v1/tenants', { method: 'POST', body: { personName: 'Pooja Kapoor', tenantName: 'Kapoor Traders' } });
  }

  it('two businesses → Choose business, "Last used" on the most recent; choosing one enters it', async () => {
    await poojaInTwo();
    await useSession.getState().leaveToChooser();
    await start();
    expect(await screen.findByText('Choose a business')).toBeOnTheScreen();
    expect(screen.getByText('Signed in as pooja.kapoor@acme.example')).toBeOnTheScreen();
    expect(screen.getByText('Your account is part of 2 businesses. Switch any time from Profile.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /Kapoor Traders.*Last used/ })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /^Acme Group/ })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Acme Group.*Last used/ })).toBeNull();
    audit();
    await fireEvent.press(screen.getByRole('button', { name: /^Acme Group/ }));
    expect(await screen.findByText('home screen')).toBeOnTheScreen();
    expect(useSession.getState().tenantId).toBe(SAMPLE_WORLD.tenant.id);
  });

  it('Sign out goes to Sign in', async () => {
    await poojaInTwo();
    await useSession.getState().leaveToChooser();
    await start();
    await fireEvent.press(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('sign-in screen')).toBeOnTheScreen();
    expect(useSession.getState().status).toBe('signedOut');
  });

  it('Switch business from More changes the business and empties the old one’s cached data', async () => {
    await poojaInTwo();
    await useSession.getState().chooseTenant(SAMPLE_WORLD.tenant.id);
    client.setQueryData(['orders', 'list', 'cached-for-test'], { items: ['an old order'] });
    await renderRouter(routes, { initialUrl: '/more', wrapper: Providers });
    await fireEvent.press(await screen.findByRole('button', { name: /Switch business/ }));
    await fireEvent.press(await screen.findByRole('button', { name: /^Kapoor Traders/ }));
    await waitFor(() => expect(useSession.getState().tenantId).not.toBe(SAMPLE_WORLD.tenant.id));
    const me = await api('/v1/me', { schema: meSchema });
    expect(me.tenant.name).toBe('Kapoor Traders');
    expect(client.getQueryData(['orders', 'list', 'cached-for-test'])).toBeUndefined();
  });
});

describe('Profile (supervisors)', () => {
  it('has Switch business too', async () => {
    const pair = await mock.controls.signInAs(ids.users.rohit, await useSession.getState().ensureDeviceId());
    await useSession.getState().signIn(pair);
    await renderRouter(routes, { initialUrl: '/profile', wrapper: Providers });
    expect(await screen.findByRole('button', { name: /Switch business/ })).toBeOnTheScreen();
  });
});
