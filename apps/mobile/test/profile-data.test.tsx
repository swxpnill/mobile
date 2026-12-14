// Profile data layer and building blocks: copy, DetailRow, useUpdateProfile.
import { act, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import type { ReactNode } from 'react';
import type { Me, Session } from '@tonnage/shared';
import { createFakeClock, createMockApi, type MockApi } from '@tonnage/mock-api';
import { ME_KEY, useMe } from '../src/api/hooks/me';
import { useUpdateProfile } from '../src/api/hooks/profile';
import { SESSION_KEY, useSessionInfo } from '../src/api/hooks/session';
import { readPerson } from '../src/auth/unlock/storage';
import { createAppQueryClient } from '../src/api/queryClient';
import { setTransport } from '../src/api/transport';
import { resetSessionForTests } from '../src/auth/session';
import { PROFILE_COPY } from '../src/copy/profile';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { DetailRow } from '../src/ui';
import { auditA11y } from './a11y/audit';
import { enterAfterVerify } from './enterAfterVerify';
import { loginAs } from './emailAuth';

let mock: MockApi;

const testClient = () => createAppQueryClient({ queries: { retry: false }, mutations: { gcTime: Infinity } });

beforeEach(async () => {
  (SecureStore as unknown as { __reset(): void }).__reset();
  resetSessionForTests();
  mock = await createMockApi({ clock: createFakeClock(Date.UTC(2026, 11, 7, 4, 30)) });
  setTransport(mock.transport);
  await enterAfterVerify(await loginAs(mock, 'rahul.mehta@acme.example'));
});

describe('PROFILE_COPY', () => {
  it('holds the canvas strings', () => {
    expect(PROFILE_COPY.title).toBe('Profile');
    expect(PROFILE_COPY.emailNote).toBe('You sign in with this email. It can’t be changed here.');
    expect(PROFILE_COPY.plants).toBe('Plant / units');
    expect(PROFILE_COPY.mobileRule).toBe('Enter a 10-digit mobile number');
  });
});

describe('DetailRow', () => {
  const wrap = (ui: ReactNode) => <ThemeProvider>{ui}</ThemeProvider>;

  it('reads label, value and button when tappable, and passes the audit', async () => {
    const onPress = jest.fn();
    const { toJSON } = await render(wrap(<DetailRow label="Mobile" value="+91 98261 00012" onPress={onPress} />));
    expect(screen.getByRole('button', { name: 'Mobile, +91 98261 00012' })).toBeTruthy();
    expect(auditA11y(toJSON() as never, { header: false })).toEqual([]);
  });

  it('does not say "button" in its label (the role already does)', async () => {
    await render(wrap(<DetailRow label="Mobile" value="+91 98261 00012" onPress={jest.fn()} />));
    const row = screen.getByRole('button', { name: 'Mobile, +91 98261 00012' });
    expect(row.props.accessibilityLabel).not.toMatch(/, button$/);
    expect(row.props.accessibilityRole).toBe('button');
  });

  it('is read as one item without a button when it has no press', async () => {
    await render(wrap(<DetailRow label="Business" value="Acme Group" />));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByLabelText('Business, Acme Group')).toBeTruthy();
  });
});

describe('useUpdateProfile', () => {
  const setup = async () => {
    const client = testClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = await renderHook(() => ({ me: useMe(), update: useUpdateProfile() }), { wrapper });
    await waitFor(() => expect(result.current.me.data).toBeDefined());
    return { client, result };
  };

  it('shows the change before the request resolves, then keeps the server answer', async () => {
    const { client, result } = await setup();
    mock.controls.setLatency(300);
    let pending!: Promise<Me>;
    await act(async () => {
      pending = result.current.update.mutateAsync({ name: 'Rahul M', mobile: '98261 00012', designation: 'Director' });
    });
    await waitFor(() => expect(client.getQueryData<Me>(ME_KEY)?.name).toBe('Rahul M'));
    expect(client.getQueryData<Me>(ME_KEY)).toMatchObject({ mobile: '+919826100012', designation: 'Director' });
    expect(mock.controls.getState().latencyMs).toBe(300); // still in flight
    const me = await pending;
    expect(me.designation).toBe('Director');
    expect(client.getQueryData<Me>(ME_KEY)).toMatchObject({ name: 'Rahul M', mobile: '+919826100012', designation: 'Director' });
  });

  it('restores the previous profile when the server answers 500', async () => {
    const { client, result } = await setup();
    const before = client.getQueryData<Me>(ME_KEY);
    mock.controls.failNext(500, 'INTERNAL');
    await act(async () => {
      await expect(result.current.update.mutateAsync({ name: 'Someone Else' })).rejects.toBeDefined();
    });
    expect(client.getQueryData<Me>(ME_KEY)).toEqual(before);
  });

  describe('the copies of the person outside `me`', () => {
    const setupWithSession = async () => {
      const client = testClient();
      const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
      const { result } = await renderHook(
        () => ({ me: useMe(), session: useSessionInfo(), update: useUpdateProfile() }),
        { wrapper },
      );
      await waitFor(() => expect(result.current.me.data).toBeDefined());
      await waitFor(() => expect(result.current.session.data).toBeDefined());
      await waitFor(async () => expect(await readPerson()).not.toBeNull());
      return { client, result };
    };
    const sessionNow = (client: ReturnType<typeof testClient>) =>
      client.getQueriesData<Session>({ queryKey: SESSION_KEY }).map(([, d]) => d?.person)[0];

    it('updates the session person and the lock screen greeting after a save', async () => {
      const { client, result } = await setupWithSession();
      await act(async () => {
        await result.current.update.mutateAsync({ name: 'Rahul M', mobile: '98261 00012' });
      });
      expect(sessionNow(client)).toMatchObject({ name: 'Rahul M', mobile: '+919826100012' });
      expect(await readPerson()).toEqual({ name: 'Rahul M', mobile: '+919826100012' });
    });

    it('leaves both unchanged when the save fails', async () => {
      const { client, result } = await setupWithSession();
      const before = { session: sessionNow(client), person: await readPerson() };
      mock.controls.failNext(500, 'INTERNAL');
      await act(async () => {
        await expect(result.current.update.mutateAsync({ name: 'Someone Else' })).rejects.toBeDefined();
      });
      expect(sessionNow(client)).toEqual(before.session);
      expect(await readPerson()).toEqual(before.person);
    });
  });
});
