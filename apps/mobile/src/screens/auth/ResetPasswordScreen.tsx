import {
  EMAIL_CODE_TTL_MS,
  type PasswordProblem,
  passwordProblems,
  passwordProblemsIn,
} from '@tonnage/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { type ComponentRef, useRef, useState } from 'react';
import { Pressable, StyleSheet, type TextInput, View } from 'react-native';
import { ApiError } from '../../api/client';
import { useForgotPassword, useResetPassword } from '../../api/hooks/auth';
import { AUTH_COPY } from '../../copy/auth';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH } from '../../theme/tokens';
import {
  Button,
  CodeInput,
  Header,
  Icon,
  PasswordField,
  PasswordRules,
  Screen,
  Text,
  TextField,
  showToast,
} from '../../ui';
import { completeVerify } from '../account/enter';
import { mmss, secondsUntil, useNow } from './authTime';
import { codeRefusal, isCodeRefusal, requestRefusal } from './refusals';

const C = AUTH_COPY.reset;

/** The server's resend wait when E5 was opened without one. */
const DEFAULT_WAIT_SECONDS = 30;

/** A password the server refused, with why; it stands only while that exact password is typed. */
type Refusal = { password: string; problems: PasswordProblem[] };

/**
 * Board E5: the emailed code and a new password. The phone checks what it can (length, common,
 * the email's own name); the server also refuses the old password and the person's name, and those
 * come back as unticked rules for that password. Saved, this phone is signed in with the reset's
 * answer (every other phone is signed out) and goes where every sign-in goes.
 */
export function ResetPasswordScreen() {
  const router = useRouter();
  const { t } = useTheme();
  const params = useLocalSearchParams<{ email?: string; sentAt?: string; wait?: string }>();
  const email = typeof params.email === 'string' ? params.email : '';
  const reset = useResetPassword();
  const forgot = useForgotPassword();
  const [sent, setSent] = useState(() => ({
    at: num(params.sentAt) ?? Date.now(),
    wait: num(params.wait) ?? DEFAULT_WAIT_SECONDS,
  }));
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | undefined>();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [confirmLeft, setConfirmLeft] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const [resending, setResending] = useState(false);
  // One request at a time, even for two presses (or a press and Enter) in one frame.
  const inFlight = useRef(false);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  const confirmRef = useRef<ComponentRef<typeof TextInput>>(null);
  const now = useNow();

  const expiresIn = secondsUntil(sent.at + EMAIL_CODE_TTL_MS, now);
  const resendIn = secondsUntil(sent.at + sent.wait * 1000, now);
  const refused = refusal && refusal.password === password ? refusal.problems : [];
  const local = passwordProblems(password, { email });
  const problems = new Set([...local, ...refused]);
  // The canvas lists three rules; "personal" joins them only when it is what is wrong.
  const rules: PasswordProblem[] = problems.has('personal')
    ? ['length', 'common', 'personal', 'same']
    : ['length', 'common', 'same'];
  const matches = confirm !== '' && confirm === password;
  const mismatch =
    confirm !== '' && confirm !== password && (confirmLeft || confirm.length >= password.length);
  const ready = code.length === 6 && password !== '' && problems.size === 0 && matches;

  async function save() {
    if (inFlight.current || !ready) return;
    inFlight.current = true;
    setSaving(true);
    setError(undefined);
    setCodeError(undefined);
    try {
      const res = await reset.mutateAsync({ email, code, newPassword: password });
      await completeVerify(router, res);
      showToast(C.done(res.signedOutPhones));
    } catch (e) {
      const why =
        e instanceof ApiError && e.code === 'VALIDATION'
          ? passwordProblemsIn(e.details, 'newPassword')
          : [];
      if (why.length > 0) {
        // The code was not spent: only the password needs to change.
        setRefusal({ password, problems: why });
      } else if (isCodeRefusal(e)) {
        setCodeError(codeRefusal(e));
        setCode('');
      } else {
        setError(requestRefusal(e));
      }
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  async function askAgain() {
    if (inFlight.current) return;
    inFlight.current = true;
    setResending(true);
    try {
      const res = await forgot.mutateAsync({ email });
      setSent({ at: Date.now(), wait: res.resendAfterSeconds });
      setCode('');
      setCodeError(undefined);
      showToast(C.resent);
    } catch (e) {
      setError(requestRefusal(e));
    } finally {
      inFlight.current = false;
      setResending(false);
    }
  }

  const back = () =>
    router.canGoBack()
      ? router.back()
      : router.replace({ pathname: '/forgot-password', params: { email } });

  return (
    <Screen keyboard header={<Header onBack={back} />} contentStyle={styles.content}>
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2">
          {C.sentTo}{' '}
          <Text weight="semibold" color="tx">
            {email}
          </Text>
        </Text>
      </View>

      <View style={styles.block}>
        <CodeInput
          testID="code"
          value={code}
          onChange={(v) => {
            setCode(v);
            if (codeError) setCodeError(undefined);
          }}
          onComplete={() => passwordRef.current?.focus()}
          editable={!saving}
          autoFocus
          error={codeError}
        />
        <View style={styles.timing}>
          <Text variant="caption" color={expiresIn === 0 ? 'dgt' : 'tx3'}>
            {expiresIn === 0 ? C.expired : C.expiresIn(mmss(expiresIn))}
          </Text>
          {resendIn > 0 ? (
            <Text variant="caption" color="tx3">
              {C.resendIn(mmss(resendIn))}
            </Text>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={C.resend}
              accessibilityState={{ busy: resending, disabled: resending }}
              disabled={resending}
              onPress={() => void askAgain()}
              hitSlop={8}
              style={styles.link}
            >
              <Text variant="caption" weight="semibold" color="brt">
                {C.resend}
              </Text>
            </Pressable>
          )}
        </View>
      </View>

      <View style={styles.block}>
        <PasswordField
          ref={passwordRef}
          label={C.password}
          value={password}
          onChangeText={(v) => {
            setPassword(v);
            setError(undefined);
          }}
          autoComplete="new-password"
          invalid={refused.length > 0}
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => confirmRef.current?.focus()}
        />
        <PasswordRules password={password} email={email} rules={rules} refused={refused} />
      </View>
      <TextField
        ref={confirmRef}
        label={C.confirm}
        value={confirm}
        onChangeText={(v) => {
          setConfirm(v);
          setError(undefined);
        }}
        onBlur={() => setConfirmLeft(true)}
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={() => void save()}
        error={mismatch ? C.noMatch : undefined}
        trailing={
          matches ? (
            <View
              accessible
              accessibilityRole="image"
              accessibilityLabel={C.match}
              style={styles.tick}
            >
              <Icon name="check" size={18} strokeWidth={2.25} color={t.okt} />
            </View>
          ) : null
        }
      />

      <View style={[styles.warning, { backgroundColor: t.wns }]}>
        <Icon name="smartphone" size={18} color={t.wnt} />
        <Text variant="caption" color="wnt" style={styles.warningText}>
          {C.warning}
        </Text>
      </View>
      {error ? (
        <Text color="dgt" accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {error}
        </Text>
      ) : null}

      <View style={styles.spacer} />
      <Button onPress={() => void save()} disabled={!ready} loading={saving}>
        {C.submit}
      </Button>
    </Screen>
  );
}

const num = (v: unknown) => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : undefined;
};

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingBottom: 24, gap: 18 },
  intro: { gap: 6 },
  block: { gap: 8 },
  timing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'wrap',
    paddingHorizontal: 4,
  },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center' },
  tick: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  warning: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
  },
  warningText: { flex: 1 },
  spacer: { flex: 1, minHeight: 8 },
});
