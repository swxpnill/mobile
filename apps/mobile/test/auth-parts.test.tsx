// TON-65 PR 2 building blocks: code input, password field, password rules, last email, email app.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEV_PASSWORD, type Transport, type TransportRequest } from '@tonnage/shared';
import { createFakeClock, createMockApi } from '@tonnage/mock-api';
import * as IntentLauncher from 'expo-intent-launcher';
import * as SecureStore from 'expo-secure-store';
import { useState } from 'react';
import {
  useChangePassword,
  useForgotPassword,
  useLogin,
  useRegister,
  useResendCode,
  useResetPassword,
  useVerifyEmail,
} from '../src/api/hooks/auth';
import { setMockApi, setTransport } from '../src/api/transport';
import { getLastEmail, setLastEmail } from '../src/auth/lastEmail';
import { resetSessionForTests, useSession } from '../src/auth/session';
import { openEmailApp } from '../src/auth/openEmailApp';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { CodeInput } from '../src/ui/CodeInput';
import { PasswordField } from '../src/ui/PasswordField';
import { PasswordRules } from '../src/ui/PasswordRules';

/** The cells and the strength bar are drawn for the eye only (hidden from screen readers). */
const HIDDEN = { includeHiddenElements: true } as const;

const wrap = async (ui: React.ReactElement) => render(<ThemeProvider>{ui}</ThemeProvider>);

function Code({ onComplete }: { onComplete: (code: string) => void }) {
  const [value, setValue] = useState('');
  return <CodeInput value={value} onChange={setValue} onComplete={onComplete} testID="code" />;
}

describe('CodeInput', () => {
  it.each([['482 913\n'], ['482-913'], ['Your Tonnage code: 482913']])(
    'keeps only digits from a paste (%j): six cells, onComplete once',
    async (pasted) => {
      const onComplete = jest.fn();
      await wrap(<Code onComplete={onComplete} />);
      await fireEvent.changeText(screen.getByTestId('code'), pasted);
      expect(
        ['4', '8', '2', '9', '1', '3'].map(
          (d, i) => screen.getByTestId(`code.cell.${i}`, HIDDEN).props.children,
        ),
      ).toEqual(['4', '8', '2', '9', '1', '3']);
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(onComplete).toHaveBeenCalledWith('482913');
    },
  );

  it('does not complete twice when the same full code is typed again', async () => {
    const onComplete = jest.fn();
    await wrap(<Code onComplete={onComplete} />);
    await fireEvent.changeText(screen.getByTestId('code'), '482913');
    await fireEvent.changeText(screen.getByTestId('code'), '482913');
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('completes again when the screen clears a wrong code and the same code is typed', async () => {
    const onComplete = jest.fn();
    function ClearsOnComplete() {
      const [value, setValue] = useState('');
      return (
        <CodeInput
          value={value}
          onChange={setValue}
          onComplete={(c) => {
            onComplete(c);
            setValue(''); // the server said "wrong code"
          }}
          testID="code"
        />
      );
    }
    await wrap(<ClearsOnComplete />);
    await fireEvent.changeText(screen.getByTestId('code'), '482913');
    await fireEvent.changeText(screen.getByTestId('code'), '482913');
    expect(onComplete).toHaveBeenCalledTimes(2);
  });

  it('shows an error politely and reads the digits typed so far', async () => {
    await wrap(
      <CodeInput
        value="4829"
        onChange={jest.fn()}
        onComplete={jest.fn()}
        error="That code is wrong."
        testID="code"
      />,
    );
    expect(screen.getByText('That code is wrong.').props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByTestId('code').props.accessibilityLabel).toBe('6-digit code, 4 entered');
  });

  it('is a one-time-code number pad', async () => {
    await wrap(<Code onComplete={jest.fn()} />);
    const input = screen.getByTestId('code');
    expect(input.props).toMatchObject({
      keyboardType: 'number-pad',
      autoComplete: 'one-time-code',
      textContentType: 'oneTimeCode',
    });
    // A native maxLength cuts the raw text before it is cleaned: "482 913" would become "482 91".
    expect(input.props.maxLength).toBeUndefined();
  });

  it('completes again after the code is cleared and typed anew', async () => {
    const onComplete = jest.fn();
    await wrap(<Code onComplete={onComplete} />);
    await fireEvent.changeText(screen.getByTestId('code'), '482913');
    await fireEvent.changeText(screen.getByTestId('code'), '');
    await fireEvent.changeText(screen.getByTestId('code'), '482913');
    expect(onComplete).toHaveBeenCalledTimes(2);
  });
});

describe('PasswordField', () => {
  it('the eye toggles secureTextEntry and its label', async () => {
    await wrap(
      <PasswordField
        label="Password"
        value="x"
        onChangeText={jest.fn()}
        autoComplete="current-password"
        testID="pw"
      />,
    );
    expect(screen.getByTestId('pw').props.secureTextEntry).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByTestId('pw').props.secureTextEntry).toBe(false);
    await fireEvent.press(screen.getByRole('button', { name: 'Hide password' }));
    expect(screen.getByTestId('pw').props.secureTextEntry).toBe(true);
  });
});

describe('PasswordRules', () => {
  it('ticks length, common and personal for steel-raipur-26 (Tara Joshi)', async () => {
    await wrap(
      <PasswordRules
        password="steel-raipur-26"
        name="Tara Joshi"
        email="tara@x.example"
        rules={['length', 'common', 'personal']}
      />,
    );
    expect(screen.getAllByTestId(/^rule\.(length|common|personal)\.met$/)).toHaveLength(3);
  });

  it('ticks "Different from your old password" only when it differs', async () => {
    const { rerender } = await wrap(
      <PasswordRules
        password="bilet-billet-2026"
        name="Tara Joshi"
        email="r@x.example"
        oldPassword="bilet-billet-2026"
        rules={['same']}
      />,
    );
    expect(screen.getByText('Different from your old password')).toBeTruthy();
    expect(screen.queryByTestId('rule.same.met')).toBeNull();
    await rerender(
      <ThemeProvider>
        <PasswordRules
          password="bilet-billet-2027"
          name="Tara Joshi"
          email="r@x.example"
          oldPassword="bilet-billet-2026"
          rules={['same']}
        />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('rule.same.met')).toBeTruthy();
  });

  it('leaves a rule the server refused unticked, beside the ones the phone checks', async () => {
    await wrap(
      <PasswordRules
        password="tonnage-dev-123"
        rules={['length', 'common', 'same']}
        refused={['same']}
      />,
    );
    expect(screen.getByTestId('rule.length.met')).toBeTruthy();
    expect(screen.getByTestId('rule.common.met')).toBeTruthy();
    expect(screen.getByTestId('rule.same')).toBeTruthy();
    expect(screen.getByLabelText('Different from your old password, not yet')).toBeTruthy();
  });

  it('fills the strength bar from passwordStrength and announces the rules politely', async () => {
    await wrap(
      <PasswordRules
        password="steel-raipur-26"
        name="Tara Joshi"
        email="r@x.example"
        rules={['length']}
      />,
    );
    expect(screen.getAllByTestId('strength.on', HIDDEN)).toHaveLength(3);
    expect(screen.getAllByTestId('strength.off', HIDDEN)).toHaveLength(1);
    expect(screen.getByTestId('password-rules').props.accessibilityLiveRegion).toBe('polite');
  });

  it('leaves personal unticked for a password built from the name', async () => {
    await wrap(
      <PasswordRules
        password="tara-2026-x"
        name="Tara Joshi"
        email="r@x.example"
        rules={['personal']}
      />,
    );
    expect(screen.queryByTestId('rule.personal.met')).toBeNull();
  });
});

describe('last email', () => {
  beforeEach(() => (SecureStore as unknown as { __reset(): void }).__reset());

  it('is kept in SecureStore, never in AsyncStorage', async () => {
    const asyncSet = jest.spyOn(AsyncStorage, 'setItem');
    await setLastEmail('Rahul.Mehta@acme.example');
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
      'tonnage.auth.lastEmail',
      'rahul.mehta@acme.example',
    );
    expect(asyncSet).not.toHaveBeenCalled();
    expect(await getLastEmail()).toBe('rahul.mehta@acme.example');
  });
});

describe('openEmailApp', () => {
  it('opens the email app with a new task', async () => {
    await expect(openEmailApp()).resolves.toBe(true);
    expect(IntentLauncher.startActivityAsync).toHaveBeenCalledWith('android.intent.action.MAIN', {
      category: 'android.intent.category.APP_EMAIL',
      flags: 268435456,
    });
  });

  it('answers false when no app can open it', async () => {
    jest
      .mocked(IntentLauncher.startActivityAsync)
      .mockRejectedValueOnce(new Error('No Activity found'));
    await expect(openEmailApp()).resolves.toBe(false);
  });
});

describe('email-auth hooks (over the mock)', () => {
  let sent: TransportRequest[];
  let clock: ReturnType<typeof createFakeClock>;
  const RAHUL = 'rahul.mehta@acme.example';

  beforeEach(async () => {
    (SecureStore as unknown as { __reset(): void }).__reset();
    resetSessionForTests();
    sent = [];
    clock = createFakeClock(Date.parse('2026-12-10T05:30:00Z'));
    const mock = await createMockApi({ clock });
    const t: Transport = { request: async (r) => (sent.push(r), mock.transport.request(r)) };
    setMockApi(mock);
    setTransport(t);
  });
  afterEach(() => {
    setTransport(null);
    setMockApi(null);
  });

  function hooks() {
    const client = new QueryClient({
      defaultOptions: { mutations: { gcTime: Infinity, retry: false } },
    });
    return renderHook(
      () => ({
        register: useRegister(),
        verify: useVerifyEmail(),
        resend: useResendCode(),
        login: useLogin(),
        forgot: useForgotPassword(),
        reset: useResetPassword(),
        change: useChangePassword(),
      }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
  }

  it('register, resend and verify: public calls that name this phone', async () => {
    const { result } = await hooks();
    const deviceId = await useSession.getState().ensureDeviceId();
    const email = 'meera.kumar@kumar.example';
    await expect(
      result.current.register.mutateAsync({
        name: 'Meera Kumar',
        email,
        mobile: '9900000077',
        password: 'billet-yard-2026',
      }),
    ).resolves.toEqual({ resendAfterSeconds: expect.any(Number) });
    clock.advance(31_000); // resend opens after 30 s
    await expect(result.current.resend.mutateAsync({ email })).resolves.toEqual({
      resendAfterSeconds: expect.any(Number),
    });
    const signedIn = await result.current.verify.mutateAsync({ email, code: '123456' });
    expect(signedIn.session.person.name).toBe('Meera Kumar');
    expect(sent.map((r) => r.path)).toEqual([
      '/v1/auth/register',
      '/v1/auth/verify-email/resend',
      '/v1/auth/verify-email',
    ]);
    for (const r of sent) {
      expect(r.headers.authorization).toBeUndefined();
      expect((r.body as { deviceId: string }).deviceId).toBe(deviceId);
    }
  });

  it('login, forgot and reset', async () => {
    const { result } = await hooks();
    const signedIn = await result.current.login.mutateAsync({
      email: RAHUL,
      password: DEV_PASSWORD,
    });
    expect(signedIn.session.person.name).toBe('Rahul Mehta');
    await expect(result.current.forgot.mutateAsync({ email: RAHUL })).resolves.toEqual({
      resendAfterSeconds: expect.any(Number),
    });
    const reset = await result.current.reset.mutateAsync({
      email: RAHUL,
      code: '123456',
      newPassword: 'billet-yard-2026',
    });
    expect(reset.signedOutPhones).toBe(0);
    expect(sent.every((r) => r.headers.authorization === undefined)).toBe(true);
  });

  it('change password is signed with the session (a person route)', async () => {
    const { result } = await hooks();
    await useSession
      .getState()
      .signIn(await result.current.login.mutateAsync({ email: RAHUL, password: DEV_PASSWORD }));
    await expect(
      result.current.change.mutateAsync({ current: DEV_PASSWORD, new: 'billet-yard-2026' }),
    ).resolves.toEqual({
      signedOutPhones: 0,
    });
    expect(sent.at(-1)).toMatchObject({
      path: '/v1/auth/password/change',
      headers: { authorization: expect.stringMatching(/^Bearer /) },
    });
  });
});
