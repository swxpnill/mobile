// Profile screen (canvas 52): hero, Personal and Work rows, one-field edit sheets.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import * as SecureStore from 'expo-secure-store';
import { renderRouter, screen } from 'expo-router/testing-library';
import type { ReactNode } from 'react';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { fireEvent, waitFor, within } from '@testing-library/react-native';
import type { Transport, TransportRequest } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import ProfileRoute from '../app/(app)/profile';
import { UnitBasisProvider } from '../src/api/hooks/me';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests } from '../src/auth/session';
import { ProfileCard } from '../src/screens/ProfileCard';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { hideToast, ToastHost } from '../src/ui/Toast';
import { auditA11y } from './a11y/audit';
import { enterAfterVerify } from './enterAfterVerify';
import { loginAs } from './emailAuth';

let mock: MockApi;
let client: QueryClient;
let sent: TransportRequest[];

const spy = (inner: Transport): Transport => ({
  request: (req) => {
    sent.push(req);
    return inner.request(req);
  },
});

function Providers({ children }: { children: ReactNode }) {
  return (
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <UnitBasisProvider>
            {/* Stands in for the More card (Task 8): the name must follow the edit. */}
            <ProfileCard />
            {children}
            <ToastHost />
          </UnitBasisProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

const routes = { index: () => null, 'profile': ProfileRoute };
const start = async () => {
  await renderRouter(routes, { initialUrl: '/profile', wrapper: Providers });
  await screen.findByRole('button', { name: /^Name, / });
};
const patches = () => sent.filter((r) => r.method === 'PATCH' && r.path === '/v1/me');
const sheet = () => within(screen.getByTestId('sheet-modal'));

async function openRow(label: string) {
  await fireEvent.press(await screen.findByRole('button', { name: new RegExp(`^${label}, `) }));
}
const typeInto = async (value: string) => fireEvent.changeText(sheet().getByLabelText(/^(Name|Mobile|Designation)$/), value);
const save = async () => fireEvent.press(sheet().getByRole('button', { name: 'Save' }));

beforeEach(async () => {
  await AsyncStorage.clear();
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  hideToast();
  const clock = createFakeClock(Date.UTC(2026, 11, 7, 4, 30));
  mock = await createMockApi({ clock });
  sent = [];
  setTransport(spy(mock.transport));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  await enterAfterVerify(await loginAs(mock, 'rahul.mehta@acme.example'));
});

afterEach(() => {
  client.clear();
  jest.clearAllMocks();
});

describe('Profile screen', () => {
  it('shows the hero, Personal and Work rows, and passes the audit', async () => {
    await start();
    expect(screen.getAllByText('RM')).toHaveLength(2); // the More card and the hero
    expect(screen.getAllByText('Rahul Mehta').length).toBeGreaterThan(0);
    expect(screen.getByText(/^Owner · all \d+ units$/)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Name, Rahul Mehta, button' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Email, rahul.mehta@acme.example, button' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Mobile, +91 91000 00012, button' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Designation, Add, button' })).toBeOnTheScreen();
    expect(screen.getByText('Managed by your owner')).toBeOnTheScreen();
    expect(screen.getByLabelText('Business, Acme Group')).toBeOnTheScreen();
    expect(screen.getByLabelText('Role, Owner')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Plant \/ units, all \d+ units$/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Member since, /)).toBeOnTheScreen();
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON, { header: false })).toEqual([]);
  });

  it('a name that is too short shows the rule in the field and sends nothing', async () => {
    await start();
    await openRow('Name');
    await typeInto('  R  ');
    expect(sheet().getByText('Use 2 to 60 characters')).toBeOnTheScreen();
    await save();
    expect(patches()).toHaveLength(0);
  });

  it('saves a trimmed name, toasts Saved, closes, and the cards show it', async () => {
    await start();
    await openRow('Name');
    await typeInto('  Rahul M. ');
    await save();
    await waitFor(() => expect(screen.queryByTestId('sheet-modal')).toBeNull());
    expect(patches()).toHaveLength(1);
    expect(patches()[0]?.body).toEqual({ name: 'Rahul M.' });
    expect(screen.getByText('Saved')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Name, Rahul M., button' })).toBeOnTheScreen();
    expect(screen.getAllByText('Rahul M.').length).toBeGreaterThan(1); // hero and the card
    expect(Haptics.notificationAsync).toHaveBeenCalledTimes(1);
  });

  it('saves a typed mobile and shows it formatted; a short one shows the rule', async () => {
    await start();
    await openRow('Mobile');
    await typeInto('12345');
    expect(sheet().getByText('Enter a 10-digit mobile number')).toBeOnTheScreen();
    await typeInto('098261 00012');
    await save();
    await waitFor(() => expect(screen.queryByTestId('sheet-modal')).toBeNull());
    expect(patches()[0]?.body).toEqual({ mobile: '098261 00012' });
    expect(screen.getByRole('button', { name: 'Mobile, +91 98261 00012, button' })).toBeOnTheScreen();
  });

  it('Save is disabled until something valid changed', async () => {
    await start();
    await openRow('Designation');
    expect(sheet().getByRole('button', { name: 'Save' })).toBeDisabled();
    await typeInto('Director');
    expect(sheet().getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('clearing the designation shows Add again, even before the server answers', async () => {
    await start();
    await openRow('Designation');
    await typeInto('Director');
    await save();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Designation, Director, button' })).toBeOnTheScreen());
    await openRow('Designation');
    await typeInto('   ');
    mock.controls.setLatency(300);
    await save();
    // The server answers after 300 ms. Within 100 ms the row must already read Add (the optimistic
    // write), and the sheet is still open because the request is still in flight.
    const behind = { includeHiddenElements: true };
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Designation, Add, button', ...behind })).toBeOnTheScreen(),
      { timeout: 100 },
    );
    expect(screen.getByTestId('sheet-modal')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Designation, , button', ...behind })).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('sheet-modal')).toBeNull());
    expect(patches()[1]?.body).toEqual({ designation: '' });
    expect(screen.getByRole('button', { name: 'Designation, Add, button' })).toBeOnTheScreen();
  });

  it('the email row opens a note and has no field', async () => {
    await start();
    await openRow('Email');
    expect(sheet().getByText('You sign in with this email. It can’t be changed here.')).toBeOnTheScreen();
    expect(sheet().queryByTestId('textfield-box')).toBeNull();
    expect(sheet().queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('a dropped connection shows the error in the sheet and keeps the typed value and the old name', async () => {
    await start();
    await openRow('Name');
    await typeInto('Someone Else');
    mock.controls.dropNext();
    await save();
    expect(await sheet().findByText(/Can't reach the server/)).toBeOnTheScreen();
    expect(sheet().getByDisplayValue('Someone Else')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Name, Rahul Mehta, button' })).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Rahul Mehta, Owner · /)).toBeOnTheScreen(); // the More card
    expect(screen.queryByLabelText(/^Someone Else, Owner · /)).toBeNull();
    expect(screen.queryByText('Saved')).toBeNull();
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();
  });

  it('a double press on Save sends one request', async () => {
    await start();
    await openRow('Name');
    await typeInto('Rahul M.');
    mock.controls.setLatency(200);
    await save();
    await save();
    await waitFor(() => expect(screen.queryByTestId('sheet-modal')).toBeNull());
    expect(patches()).toHaveLength(1);
  });

  it('the camera badge opens a Coming soon sheet', async () => {
    await start();
    await fireEvent.press(screen.getByRole('button', { name: 'Change profile photo' }));
    expect(sheet().getByText('Profile photo · Coming soon')).toBeOnTheScreen();
  });
});
