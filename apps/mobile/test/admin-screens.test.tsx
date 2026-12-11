import { enterAfterVerify } from './enterAfterVerify';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  NetworkError,
  SAMPLE_WORLD,
  type Transport,
  type TransportRequest,
} from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { CompaniesScreen } from '../src/screens/admin/CompaniesScreen';
import { CompanyFormScreen } from '../src/screens/admin/CompanyFormScreen';
import { InviteScreen } from '../src/screens/admin/InviteScreen';
import { PlantFormScreen } from '../src/screens/admin/PlantFormScreen';
import { UserDetailScreen } from '../src/screens/admin/UserDetailScreen';
import { UsersScreen } from '../src/screens/admin/UsersScreen';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { ToastHost, hideToast } from '../src/ui/Toast';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    useRouter: () => mockRouter,
    useNavigation: () => ({ addListener: () => () => undefined, dispatch: jest.fn() }),
    Redirect: ({ href }: { href: string }) => <Text testID="redirect">{href}</Text>,
  };
});

const { ids } = SAMPLE_WORLD;
let mock: MockApi;
let client: QueryClient;
let sent: TransportRequest[];
/** When set, the next matching request reaches the server but its answer is "lost". */
let dropAnswerOf: ((r: TransportRequest) => boolean) | null;
/** When set, matching answers are held (a slow network) until `release()`. */
let holdAnswerOf: ((r: TransportRequest) => boolean) | null;
let releaseHeld: () => void = () => undefined;
const release = () => releaseHeld();

async function signInAs(mobile: string) {
  const deviceId = await useSession.getState().ensureDeviceId();
  await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/request-code',
    headers: {},
    body: { mobile },
  });
  const res = await mock.transport.request({
    method: 'POST',
    path: '/v1/auth/verify',
    headers: {},
    body: { mobile, code: '123456', deviceId },
  });
  await enterAfterVerify(res.body);
}

/** Calls the API as the signed-in user, behind the screen's back (another phone). */
async function asOtherPhone(req: Omit<TransportRequest, 'headers'>) {
  return mock.transport.request({
    ...req,
    headers: { authorization: `Bearer ${useSession.getState().accessToken}` },
  });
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
          <UnitBasisProvider>
            {ui}
            <ToastHost />
          </UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );

const writes = (path: string, method = 'POST') =>
  sent.filter((r) => r.method === method && r.path === path);

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 10, 3, 4, 30)) });
  sent = [];
  dropAnswerOf = null;
  holdAnswerOf = null;
  hideToast();
  const spy: Transport = {
    request: async (req) => {
      sent.push(req);
      const res = await mock.transport.request(req);
      if (holdAnswerOf?.(req)) {
        await new Promise<void>((r) => {
          releaseHeld = r;
        });
      }
      if (dropAnswerOf?.(req)) {
        dropAnswerOf = null;
        throw new NetworkError('connection lost');
      }
      return res;
    },
  };
  setTransport(spy);
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
});

afterEach(() => client.clear());

// ── Invite ───────────────────────────────────────────────────────────────────────────────────────

describe('Invite user', () => {
  beforeEach(() => signInAs('9100000012'));

  async function fillNameAndMobile(mobile = '99261 44508', email = 'dinesh.kumar@example.com') {
    await fireEvent.changeText(screen.getByLabelText('Full name'), 'Dinesh Kumar');
    await fireEvent.changeText(screen.getByLabelText('Email'), email);
    await fireEvent.changeText(screen.getByLabelText('Mobile number'), mobile);
  }

  it('choosing Loading supervisor shows a single plant picker; Send invite stays disabled until one plant is chosen', async () => {
    await wrap(<InviteScreen />);
    await fillNameAndMobile();
    expect(screen.queryByText('Plant access')).toBeNull(); // no role yet
    await fireEvent.press(screen.getByRole('radio', { name: /Loading supervisor/ }));
    expect(await screen.findByText('Plant access')).toBeOnTheScreen();
    // Radios (single choice), one per active plant, with the supervisor count.
    const cedarwood = await screen.findByRole('radio', { name: /Delta Alloys · Cedarwood/ });
    expect(screen.getAllByRole('radio', { name: /· (Birchwood|Driftwood|Ashwood|Cedarwood)/ })).toHaveLength(4);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send invite' })).toBeDisabled();

    await fireEvent.press(cedarwood);
    expect(screen.getByRole('button', { name: 'Send invite' })).toBeEnabled();
    // Picking another plant replaces the first: still exactly one.
    await fireEvent.press(screen.getByRole('radio', { name: /Beta Rolling · Ashwood/ }));
    expect(screen.getByRole('radio', { name: /Delta Alloys · Cedarwood/ })).not.toBeChecked();
  });

  it('preview shows "✓ See trucks assigned to Delta · Cedarwood" after picking Cedarwood', async () => {
    await wrap(<InviteScreen />);
    await fillNameAndMobile();
    await fireEvent.press(screen.getByRole('radio', { name: /Loading supervisor/ }));
    await fireEvent.press(await screen.findByRole('radio', { name: /Delta Alloys · Cedarwood/ }));
    expect(screen.getByText('Dinesh will be able to')).toBeOnTheScreen();
    expect(screen.getByLabelText('Can: See trucks assigned to Delta · Cedarwood')).toBeOnTheScreen();
    expect(
      screen.getByLabelText('Cannot: See rates, order values or broker money'),
    ).toBeOnTheScreen();
  });

  it('plant head picks several plants with checkboxes', async () => {
    await wrap(<InviteScreen />);
    await fillNameAndMobile();
    await fireEvent.press(screen.getByRole('radio', { name: /Plant head/ }));
    const boxes = await screen.findAllByRole('checkbox');
    expect(boxes).toHaveLength(4);
    await fireEvent.press(screen.getByRole('checkbox', { name: /Alpha Ispat · Birchwood/ }));
    await fireEvent.press(screen.getByRole('checkbox', { name: /Delta Alloys · Cedarwood/ }));
    expect(
      screen.getByLabelText('Can: See orders and dispatch of Alpha · Birchwood and Delta · Cedarwood'),
    ).toBeOnTheScreen();
  });

  it('the email is required: a wrong one shows the field error, Send invite stays off, nothing is sent', async () => {
    await wrap(<InviteScreen />);
    expect(screen.getByText('They create their Tonnage account with this email, then see your invite.')).toBeOnTheScreen();
    expect(screen.getByText('For calls and WhatsApp. They don’t sign in with it.')).toBeOnTheScreen();
    await fillNameAndMobile('99261 44508', 'dinesh@');
    await fireEvent(screen.getByLabelText('Email'), 'blur');
    await fireEvent.press(screen.getByRole('radio', { name: /City staff/ }));
    expect(await screen.findByText('Enter a valid email address')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Send invite' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Email'), '');
    expect(await screen.findByText('Enter their email')).toBeOnTheScreen();
    expect(writes('/v1/users')).toHaveLength(0);
  });

  it('sends the email, trimmed and lower-cased, with the mobile as contact', async () => {
    await wrap(<InviteScreen />);
    await fillNameAndMobile('99261 44508', '  Dinesh.Kumar@Example.com ');
    await fireEvent.press(screen.getByRole('radio', { name: /City staff/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite' }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(writes('/v1/users')[0]!.body).toMatchObject({ email: 'dinesh.kumar@example.com', mobile: '+919926144508' });
    expect(await screen.findByText('Dinesh Kumar can join after signing in with dinesh.kumar@example.com')).toBeOnTheScreen();
  });

  it('EMAIL_EXISTS renders under the email field', async () => {
    await wrap(<InviteScreen />);
    await fillNameAndMobile('99261 44508', 'pooja.kapoor@acme.example'); // already in the business
    await fireEvent.press(screen.getByRole('radio', { name: /City staff/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite' }));
    expect(await screen.findByText('Someone in your business already uses this email')).toBeOnTheScreen();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it('a retry after a lost answer reuses the key: one user, not two', async () => {
    await wrap(<InviteScreen />);
    await fillNameAndMobile();
    await fireEvent.press(screen.getByRole('radio', { name: /City staff/ }));
    dropAnswerOf = (r) => r.method === 'POST' && r.path === '/v1/users';
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite' }));
    expect(await screen.findByText(/Can't reach the server/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite' }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());

    const posts = writes('/v1/users');
    expect(posts).toHaveLength(2);
    expect(posts[0]!.headers['idempotency-key']).toBe(posts[1]!.headers['idempotency-key']);
    const users = (await asOtherPhone({ method: 'GET', path: '/v1/users' })).body as {
      name: string;
    }[];
    expect(users.filter((u) => u.name === 'Dinesh Kumar')).toHaveLength(1);
    expect(
      await screen.findByText('Dinesh Kumar can join after signing in with dinesh.kumar@example.com'),
    ).toBeOnTheScreen();
  });
});

// ── Users list and detail ────────────────────────────────────────────────────────────────────────

describe('Users & roles', () => {
  beforeEach(() => signInAs('9100000012'));

  it('lists people with scope line and role badge, invited shown; Roles tab explains each role', async () => {
    await wrap(<UsersScreen />);
    const rohit = await screen.findByRole('button', { name: /Rohit Singh/ });
    expect(within(rohit).getByText('Alpha · Birchwood only · rohit.singh@acme.example')).toBeOnTheScreen();
    expect(within(rohit).getByText('Supervisor')).toBeOnTheScreen(); // short badge in the list
    const rahul = screen.getByRole('button', { name: /Rahul Mehta/ });
    expect(within(rahul).getByText('All units · rahul.mehta@acme.example')).toBeOnTheScreen();
    expect(screen.getAllByText('Invited').length).toBeGreaterThan(0);

    await fireEvent.press(screen.getByRole('radio', { name: /^Roles/ }));
    expect(await screen.findByText('Plant head')).toBeOnTheScreen();
    expect(screen.getByText('Everything, including delete and settings')).toBeOnTheScreen();
  });

  it('detail: change a supervisor to plant head with two plants', async () => {
    await wrap(<UserDetailScreen id={ids.users.rohit} />);
    expect(await screen.findByText('rohit.singh@acme.example · +91 91000 00014')).toBeOnTheScreen();
    await fireEvent.press(await screen.findByRole('radio', { name: /Plant head/ }));
    await fireEvent.press(await screen.findByRole('checkbox', { name: /Delta Alloys · Cedarwood/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(writes(`/v1/users/${ids.users.rohit}`, 'PATCH')).toHaveLength(1));
    expect(writes(`/v1/users/${ids.users.rohit}`, 'PATCH')[0]!.body).toEqual({
      role: 'plant_head',
      plantIds: [ids.plants.birchwood, ids.plants.cedarwood],
      version: 1,
    });
    expect(await screen.findByText('Saved')).toBeOnTheScreen();
  });

  it('detail: STALE reloads the latest and says so', async () => {
    await wrap(<UserDetailScreen id={ids.users.rohit} />);
    await screen.findByRole('radio', { name: /Plant head/ });
    // Another owner phone changes Rohit meanwhile.
    await asOtherPhone({
      method: 'PATCH',
      path: `/v1/users/${ids.users.rohit}`,
      body: { plantIds: [ids.plants.driftwood], version: 1 },
    });
    await fireEvent.press(screen.getByRole('radio', { name: /Plant head/ }));
    await fireEvent.press(await screen.findByRole('checkbox', { name: /Delta Alloys · Cedarwood/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText('Someone else changed this. Showing the latest.'),
    ).toBeOnTheScreen();
    // The form now shows the other phone's change (Driftwood), as a supervisor again.
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Gamma Steels · Driftwood/ })).toBeChecked(),
    );
  });

  it('detail: deactivate asks first, then shows Inactive and Reactivate', async () => {
    await wrap(<UserDetailScreen id={ids.users.rohit} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Deactivate' }));
    // Confirmation step in the screen (no system dialog).
    await fireEvent.press(await screen.findByRole('button', { name: 'Yes, deactivate Rohit' }));
    expect(await screen.findByRole('button', { name: 'Reactivate' })).toBeOnTheScreen();
    expect(screen.getByText('Inactive')).toBeOnTheScreen();
  });

  it("detail: deactivate waits for Confirm it's you; a cancel changes nothing", async () => {
    const LA = jest.requireMock('expo-local-authentication') as { authenticateAsync: jest.Mock };
    jest.requireActual('../src/auth/unlock/confirmIdentity').resetConfirmWindow(); // a test before may have confirmed
    LA.authenticateAsync.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
    await wrap(<UserDetailScreen id={ids.users.rohit} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Deactivate' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Yes, deactivate Rohit' }));
    expect(await screen.findByText('Not confirmed. Nothing was changed.')).toBeOnTheScreen();
    expect(LA.authenticateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ promptMessage: "Confirm it's you to deactivate Rohit" }),
    );
    expect(sent.some((r) => r.method === 'PATCH' || r.path.endsWith('/deactivate'))).toBe(false);
  });

  it('detail: your own account cannot be deactivated or have its role changed here', async () => {
    await wrap(<UserDetailScreen id={ids.users.rahul} />);
    expect(await screen.findByText(/This is you/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).toBeNull();
    expect(screen.getByRole('radio', { name: /City staff/ })).toBeDisabled();
  });
});

// ── Companies ────────────────────────────────────────────────────────────────────────────────────

describe('Companies & units', () => {
  beforeEach(() => signInAs('9100000012'));

  it('lists each company with code, Active, plants and GSTIN, order prefix and staff', async () => {
    await wrap(<CompaniesScreen />);
    const alp = await screen.findByRole('button', { name: /Alpha Ispat Pvt Ltd/ });
    expect(within(alp).getByText('Birchwood, Raipur · GSTIN 22AAACA1001A1ZQ')).toBeOnTheScreen();
    expect(within(alp).getByText('Active')).toBeOnTheScreen();
    expect(within(alp).getByText('SO-ALP')).toBeOnTheScreen();
    await fireEvent.press(alp);
    expect(mockRouter.push).toHaveBeenCalledWith(`/companies/${ids.companies.ALP}`);
  });

  it('invalid GSTIN shows "Enter a valid 15-character GSTIN" and nothing is sent', async () => {
    await wrap(<CompanyFormScreen id="new" />);
    await fireEvent.changeText(screen.getByLabelText('Code'), 'BSP');
    await fireEvent.changeText(screen.getByLabelText('Company name'), 'Bhilai Steel Products');
    await fireEvent.changeText(screen.getByLabelText('GSTIN'), '22AAB');
    await fireEvent.press(screen.getByRole('button', { name: 'Add company' }));
    expect(await screen.findByText('Enter a valid 15-character GSTIN')).toBeOnTheScreen();
    expect(writes('/v1/companies')).toHaveLength(0);
  });

  it('new company: prefix follows the code until edited; saves once and goes back', async () => {
    await wrap(<CompanyFormScreen id="new" />);
    await fireEvent.changeText(screen.getByLabelText('Code'), 'bsp');
    expect(screen.getByLabelText('Order number prefix').props.value).toBe('SO-BSP');
    await fireEvent.changeText(screen.getByLabelText('Company name'), 'Bhilai Steel Products');
    await fireEvent.press(screen.getByRole('button', { name: 'Add company' }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(writes('/v1/companies')[0]!.body).toEqual({
      code: 'BSP',
      name: 'Bhilai Steel Products',
      gstin: null,
      orderPrefix: 'SO-BSP',
    });
  });

  it('choosing a colour on a new company sends colorSlot', async () => {
    await wrap(<CompanyFormScreen id="new" />);
    await fireEvent.changeText(screen.getByLabelText('Code'), 'BSP');
    await fireEvent.changeText(screen.getByLabelText('Company name'), 'Bhilai Steel Products');
    expect(screen.getByRole('radio', { name: 'Automatic colour' })).toBeChecked();
    await fireEvent.press(screen.getByRole('radio', { name: 'Colour 3 (teal)' }));
    expect(screen.getByRole('radio', { name: 'Colour 3 (teal)' })).toBeChecked();
    await fireEvent.press(screen.getByRole('button', { name: 'Add company' }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(writes('/v1/companies')[0]!.body).toMatchObject({ code: 'BSP', colorSlot: 2 });
  });

  it('editing back to Automatic sends null', async () => {
    const path = `/v1/companies/${ids.companies.ALP}`;
    const cur = await asOtherPhone({ method: 'GET', path });
    await asOtherPhone({ method: 'PATCH', path, body: { colorSlot: 1, version: (cur.body as { version: number }).version } });
    await wrap(<CompanyFormScreen id={ids.companies.ALP} />);
    expect(await screen.findByRole('radio', { name: 'Colour 2 (violet)' })).toBeChecked();
    await fireEvent.press(screen.getByRole('radio', { name: 'Automatic colour' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(writes(path, 'PATCH')).toHaveLength(1));
    expect(writes(path, 'PATCH')[0]!.body).toMatchObject({ colorSlot: null });
  });

  it('GSTIN is checked as it is typed: count, then the state', async () => {
    await wrap(<CompanyFormScreen id="new" />);
    await fireEvent.changeText(screen.getByLabelText('GSTIN'), '22AAA');
    expect(screen.getByText('5 of 15 characters')).toBeOnTheScreen();
    // The check character of 22AAACA1001A1Z is 5 (the sample world's ZQ is not a real GSTIN).
    await fireEvent.changeText(screen.getByLabelText('GSTIN'), '22AAACA1001A1Z5');
    expect(screen.getByText('Valid · Chhattisgarh')).toBeOnTheScreen();
  });

  it('a wrong GSTIN check digit warns but does not block saving', async () => {
    await wrap(<CompanyFormScreen id="new" />);
    await fireEvent.changeText(screen.getByLabelText('Code'), 'BSP');
    await fireEvent.changeText(screen.getByLabelText('Company name'), 'Bhilai Steel Products');
    await fireEvent.changeText(screen.getByLabelText('GSTIN'), '22AAACA1001A1ZR');
    expect(screen.getByText('Chhattisgarh · check digit doesn’t match — double-check')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Add company' }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(writes('/v1/companies')[0]!.body).toMatchObject({ gstin: '22AAACA1001A1ZR' });
  });

  it('duplicate code shows the server message under Code', async () => {
    await wrap(<CompanyFormScreen id="new" />);
    await fireEvent.changeText(screen.getByLabelText('Code'), 'ALP');
    await fireEvent.changeText(screen.getByLabelText('Company name'), 'Another');
    await fireEvent.press(screen.getByRole('button', { name: 'Add company' }));
    expect(
      await screen.findByText('This code is already used by another company'),
    ).toBeOnTheScreen();
  });

  it('edit: STALE shows the toast and the latest values', async () => {
    await wrap(<CompanyFormScreen id={ids.companies.BRM} />);
    const name = await screen.findByLabelText('Company name');
    await waitFor(() => expect(name.props.value).toBe('Beta Rolling Mills'));
    await asOtherPhone({
      method: 'PATCH',
      path: `/v1/companies/${ids.companies.BRM}`,
      body: { name: 'Beta Rolling Mills Ltd', version: 1 },
    });
    await fireEvent.changeText(name, 'Beta Steel');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText('Someone else changed this. Showing the latest.'),
    ).toBeOnTheScreen();
    await waitFor(() =>
      expect(screen.getByLabelText('Company name').props.value).toBe('Beta Rolling Mills Ltd'),
    );
  });

  it('edit: lists the company plants and adds one', async () => {
    await wrap(<CompanyFormScreen id={ids.companies.BRM} />);
    expect(await screen.findByRole('button', { name: /Ashwood, Durg/ })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Add plant' }));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/companies/plant',
      params: { companyId: ids.companies.BRM },
    });
  });
});

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────

describe('Settings', () => {
  it('tolerance shows "1.000" with MT and "1,000" with kg; entering 0.5 in MT saves 500 kg', async () => {
    await signInAs('9100000012');
    await wrap(<SettingsScreen />);
    const field = await screen.findByLabelText('Completion tolerance (MT)');
    await waitFor(() => expect(field.props.value).toBe('1.000'));

    await fireEvent.changeText(field, '0.5');
    await fireEvent(field, 'blur');
    await waitFor(() => expect(writes('/v1/settings', 'PATCH')).toHaveLength(1));
    expect(writes('/v1/settings', 'PATCH')[0]!.body).toEqual({ completionToleranceKg: 500 });

    await fireEvent.press(screen.getByRole('radio', { name: 'kg / ₹ per kg' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Completion tolerance (kg)').props.value).toBe('500'),
    );
  });

  it('tolerance field rejects 4 decimals in MT without saving', async () => {
    await signInAs('9100000012');
    await wrap(<SettingsScreen />);
    const field = await screen.findByLabelText('Completion tolerance (MT)');
    await waitFor(() => expect(field.props.value).toBe('1.000'));
    await fireEvent.changeText(field, '0.0005');
    await fireEvent(field, 'blur');
    expect(await screen.findByText('Up to 3 decimals in MT')).toBeOnTheScreen();
    expect(writes('/v1/settings', 'PATCH')).toHaveLength(0);
  });

  it('city staff does not see Orders & dispatch; everyone sees Appearance and Units', async () => {
    await signInAs('9100000013');
    await wrap(<SettingsScreen />);
    expect(await screen.findByText('Appearance')).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'MT / ₹ per MT' })).toBeOnTheScreen();
    expect(screen.queryByText('Orders & dispatch')).toBeNull();
    expect(screen.queryByLabelText(/Completion tolerance/)).toBeNull();
    expect(screen.getByText(/Tonnage v\d+\.\d+\.\d+ · /)).toBeOnTheScreen();
  });
});

// ── Review fixes (Task 9 review) ─────────────────────────────────────────────────────────────────

describe('Task 9 review fixes', () => {
  beforeEach(() => signInAs('9100000012'));

  /** A background refetch (app back in foreground, 30 s stale time) that the screen renders. */
  const refetchAndSettle = (key: string[]) =>
    act(async () => {
      await client.refetchQueries({ queryKey: key });
      await new Promise((r) => setTimeout(r, 20));
    });

  const otherPhoneChange = (path: string, body: object) =>
    asOtherPhone({ method: 'PATCH', path, body });

  async function fillInvite(mobile = '99261 44508') {
    await fireEvent.changeText(screen.getByLabelText('Full name'), 'Dinesh Kumar');
    await fireEvent.changeText(screen.getByLabelText('Email'), 'dinesh.kumar@example.com');
    await fireEvent.changeText(screen.getByLabelText('Mobile number'), mobile);
    await fireEvent.press(screen.getByRole('radio', { name: /City staff/ }));
  }

  it('C1 company: a background refetch mid-edit does not turn STALE into a silent overwrite', async () => {
    await wrap(<CompanyFormScreen id={ids.companies.BRM} />);
    const name = await screen.findByLabelText('Company name');
    await waitFor(() => expect(name.props.value).toBe('Beta Rolling Mills'));
    await fireEvent.changeText(name, 'Beta Steel');
    await otherPhoneChange(`/v1/companies/${ids.companies.BRM}`, {
      orderPrefix: 'BRM-',
      version: 1,
    });
    await refetchAndSettle(['companies']);
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText('Someone else changed this. Showing the latest.'),
    ).toBeOnTheScreen();
    const brm = (await asOtherPhone({ method: 'GET', path: `/v1/companies/${ids.companies.BRM}` }))
      .body as { orderPrefix: string; name: string };
    expect(brm).toMatchObject({ orderPrefix: 'BRM-', name: 'Beta Rolling Mills' });
  });

  it('C1 plant: after a refetch, saving never sends the old location back', async () => {
    await wrap(<PlantFormScreen companyId={ids.companies.BRM} id={ids.plants.ashwood} />);
    const loc = await screen.findByLabelText('Town or city');
    await waitFor(() => expect(loc.props.value).toBe('Durg'));
    await fireEvent.changeText(screen.getByLabelText('Plant name'), 'Ashwood 2');
    await otherPhoneChange(`/v1/plants/${ids.plants.ashwood}`, { location: 'Bhilai', version: 1 });
    await refetchAndSettle(['plants']);
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText('Someone else changed this. Showing the latest.'),
    ).toBeOnTheScreen();
    const ashwood = (await asOtherPhone({ method: 'GET', path: `/v1/plants/${ids.plants.ashwood}` }))
      .body as { location: string; name: string };
    expect(ashwood).toMatchObject({ location: 'Bhilai', name: 'Ashwood' });
  });

  it('C1 user: a draft held across a refetch gets STALE, not a revert of the other change', async () => {
    await wrap(<UserDetailScreen id={ids.users.kavya} />);
    await fireEvent.press(await screen.findByRole('checkbox', { name: /Delta Alloys · Cedarwood/ }));
    await otherPhoneChange(`/v1/users/${ids.users.kavya}`, {
      plantIds: [ids.plants.birchwood, ids.plants.driftwood],
      version: 1,
    });
    await refetchAndSettle(['users']);
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText('Someone else changed this. Showing the latest.'),
    ).toBeOnTheScreen();
    const users = (await asOtherPhone({ method: 'GET', path: '/v1/users' })).body as {
      id: string;
      plantIds: string[];
    }[];
    expect(users.find((u) => u.id === ids.users.kavya)!.plantIds).toEqual([
      ids.plants.birchwood,
      ids.plants.driftwood,
    ]);
  });

  it('I2 invite: a corrected retry after a lost answer says the first try went through and opens it', async () => {
    await wrap(<InviteScreen />);
    await fillInvite();
    dropAnswerOf = (r) => r.method === 'POST' && r.path === '/v1/users';
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite' }));
    await screen.findByText(/Can't reach the server/);
    await fireEvent.changeText(screen.getByLabelText('Mobile number'), '99261 44509');
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite' }));
    expect(
      await screen.findByText(
        'Your first try went through as Dinesh Kumar, dinesh.kumar@example.com. Check the details.',
      ),
    ).toBeOnTheScreen();
    expect(mockRouter.replace).toHaveBeenCalledWith(expect.stringMatching(/^\/users\/[0-9a-f-]+$/));
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it('I5: an answer that lands after sign-out neither toasts nor navigates', async () => {
    await wrap(<InviteScreen />);
    await fillInvite();
    holdAnswerOf = (r) => r.method === 'POST' && r.path === '/v1/users';
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite' }));
    await waitFor(() => expect(writes('/v1/users')).toHaveLength(1));
    await act(() => useSession.getState().signOut());
    await act(async () => release());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('toast')).toBeNull();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it('I3: switching units mid-edit never saves the typed number in the new unit', async () => {
    await wrap(<SettingsScreen />);
    const field = await screen.findByLabelText('Completion tolerance (MT)');
    await waitFor(() => expect(field.props.value).toBe('1.000'));
    await fireEvent(field, 'focus');
    await fireEvent.changeText(field, '2');
    await fireEvent.press(screen.getByRole('radio', { name: 'kg / ₹ per kg' }));
    const kg = await screen.findByLabelText('Completion tolerance (kg)');
    await fireEvent(kg, 'blur');
    await new Promise((r) => setTimeout(r, 50));
    expect(writes('/v1/settings', 'PATCH')).toHaveLength(0);
    expect(screen.getByLabelText('Completion tolerance (kg)').props.value).toBe('1,000');
  });

  it('I4: the typed value stays while saving, and Done then blur save once', async () => {
    await wrap(<SettingsScreen />);
    const field = await screen.findByLabelText('Completion tolerance (MT)');
    await waitFor(() => expect(field.props.value).toBe('1.000'));
    holdAnswerOf = (r) => r.method === 'PATCH' && r.path === '/v1/settings';
    await fireEvent(field, 'focus');
    await fireEvent.changeText(field, '0.5');
    await fireEvent(field, 'submitEditing');
    await fireEvent(field, 'blur');
    await waitFor(() => expect(writes('/v1/settings', 'PATCH')).toHaveLength(1));
    expect(screen.getByLabelText('Completion tolerance (MT)').props.value).toBe('0.5');
    await act(async () => release());
    await waitFor(() =>
      expect(screen.getByLabelText('Completion tolerance (MT)').props.value).toBe('0.500'),
    );
    expect(writes('/v1/settings', 'PATCH')).toHaveLength(1);
  });

  it('M9: tolerance above 100 MT is refused without saving', async () => {
    await wrap(<SettingsScreen />);
    const field = await screen.findByLabelText('Completion tolerance (MT)');
    await waitFor(() => expect(field.props.value).toBe('1.000'));
    await fireEvent.changeText(field, '9999999');
    await fireEvent(field, 'blur');
    expect(await screen.findByText('Keep it within 100 MT')).toBeOnTheScreen();
    expect(writes('/v1/settings', 'PATCH')).toHaveLength(0);
  });
});
