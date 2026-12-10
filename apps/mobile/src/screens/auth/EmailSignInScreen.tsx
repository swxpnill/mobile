import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  emailInputSchema,
  invalidCredentialsDetailsSchema,
} from '@tonnage/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, type TextInput, View } from 'react-native';
import { ApiError } from '../../api/client';
import { demoToolsEnabled } from '../../api/demo';
import { useLogin } from '../../api/hooks/auth';
import { showGoogleButton } from '../../auth/googleSignIn';
import { getLastEmail } from '../../auth/lastEmail';
import { useUnlock } from '../../auth/unlock/store';
import { AUTH_COPY } from '../../copy/auth';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH } from '../../theme/tokens';
import { Button, Icon, PasswordField, Screen, Text, TextField } from '../../ui';
import { completeVerify } from '../account/enter';
import { Brand } from '../Brand';
import { messageFor } from '../messages';

const C = AUTH_COPY.signIn;

/** Why the last try was refused, as the canvas draws it (E1 "wrong password" / "locked"). */
type Refusal =
  | { kind: 'wrong'; triesLeft?: number }
  | { kind: 'locked'; minutes?: number }
  | { kind: 'other'; message: string };

/** Whole minutes to wait, rounded up, never 0; undefined when the server gave no `Retry-After`. */
export function lockMinutes(retryAfterSeconds: number | undefined): number | undefined {
  return retryAfterSeconds === undefined
    ? undefined
    : Math.max(1, Math.ceil(retryAfterSeconds / 60));
}

/** A refused login in the words of the canvas. Unverified is not a refusal: it routes to E3. */
export function refusalFor(e: unknown): Refusal {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'INVALID_CREDENTIALS': {
        const details = invalidCredentialsDetailsSchema.safeParse(e.details);
        const left = details.success ? details.data.triesLeft : undefined;
        return { kind: 'wrong', triesLeft: left !== undefined && left > 0 ? left : undefined };
      }
      // The server's own shape checks on a login only ever mean "not a real password".
      case 'VALIDATION':
        return { kind: 'wrong' };
      case 'LOGIN_LOCKED':
      case 'RATE_LIMITED':
        return { kind: 'locked', minutes: lockMinutes(e.retryAfterSeconds) };
    }
  }
  return { kind: 'other', message: messageFor(e) };
}

/**
 * Board E1: sign in with email and password. The email is prefilled from `?email=` or the one last
 * used on this phone; a wrong password says how many tries are left; a lock says for how long; an
 * account whose email is not confirmed yet goes to E3, where the server has just sent a code.
 */
export function EmailSignInScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string }>();
  const login = useLogin();
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | undefined>();
  // Why the app signed this phone out (its screen lock was removed, too many wrong PINs).
  const notice = useUnlock((s) => s.notice);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  // A state update lands a render later: two presses in one frame must still send one login.
  const inFlight = useRef(false);
  const edited = useRef(email !== '');
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  useEffect(() => {
    if (edited.current) return;
    void getLastEmail().then((last) => {
      if (last && alive.current && !edited.current) setEmail(last);
    });
  }, []);

  const parsed = emailInputSchema.safeParse(email);
  const ready = parsed.success && password !== '';

  async function submit() {
    if (inFlight.current || !parsed.success || password === '') return;
    // Shorter or longer than any password Tonnage accepts: it cannot be right, so nothing is sent.
    if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
      setRefusal({ kind: 'wrong' });
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setRefusal(undefined);
    try {
      const verified = await login.mutateAsync({ email: parsed.data, password });
      await completeVerify(router, verified);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EMAIL_UNVERIFIED') {
        router.push({ pathname: '/verify-email', params: { email: parsed.data, from: 'sign-in' } });
      } else if (alive.current) {
        setRefusal(refusalFor(e));
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const edit = (set: (v: string) => void) => (v: string) => {
    edited.current = true;
    set(v);
    setRefusal(undefined);
  };

  const forgot = () => {
    const typed = email.trim();
    router.push({
      pathname: '/forgot-password',
      params: typed ? { email: typed.toLowerCase() } : {},
    });
  };

  return (
    <Screen keyboard contentStyle={styles.content}>
      <Brand />
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2" style={styles.lead}>
          {C.lead}
        </Text>
        {notice ? (
          <Text color="wnt" accessibilityLiveRegion="polite">
            {notice}
          </Text>
        ) : null}
      </View>

      {refusal ? <RefusalAlert refusal={refusal} /> : null}

      <View style={styles.fields}>
        <TextField
          label={C.email}
          value={email}
          onChangeText={edit(setEmail)}
          keyboardType="email-address"
          inputMode="email"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="username"
          textContentType="username"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => passwordRef.current?.focus()}
          invalid={refusal?.kind === 'wrong'}
        />
        <PasswordField
          ref={passwordRef}
          label={C.password}
          value={password}
          onChangeText={edit(setPassword)}
          autoComplete="current-password"
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
          invalid={refusal?.kind === 'wrong'}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={C.forgot}
          onPress={forgot}
          hitSlop={8}
          style={styles.forgot}
        >
          <Text variant="caption" weight="semibold" color="brt">
            {C.forgot}
          </Text>
        </Pressable>
      </View>

      <Button onPress={() => void submit()} disabled={!ready} loading={busy}>
        {C.submit}
      </Button>
      {showGoogleButton() ? (
        <>
          <Text variant="caption" style={styles.or}>
            {C.or}
          </Text>
          {/* Wired by the Google task (TON-65 PR 3); `showGoogleButton()` is false until then. */}
          <Button variant="secondary" onPress={() => undefined}>
            {AUTH_COPY.google}
          </Button>
        </>
      ) : null}
      {demoToolsEnabled() ? (
        // Mock mode only: rehearse any role without typing an email and password.
        <Button variant="secondary" onPress={() => router.push('/demo-sign-in')}>
          {C.demo}
        </Button>
      ) : null}

      <View style={styles.spacer} />
      <View style={styles.newHere}>
        <Text color="tx2">{C.newHere}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={C.create}
          onPress={() => router.push('/create-account')}
          hitSlop={12}
          style={styles.link}
        >
          <Text weight="semibold" color="brt">
            {C.create}
          </Text>
        </Pressable>
      </View>
      <Text variant="caption" style={styles.terms}>
        {AUTH_COPY.terms}
      </Text>
    </Screen>
  );
}

/** The canvas alert above the fields: red for a wrong password, amber with a lock for a pause. */
function RefusalAlert({ refusal }: { refusal: Refusal }) {
  const { t } = useTheme();
  const locked = refusal.kind === 'locked';
  const [title, detail] =
    refusal.kind === 'wrong'
      ? [C.wrong, refusal.triesLeft === undefined ? undefined : C.triesLeft(refusal.triesLeft)]
      : refusal.kind === 'locked'
        ? [C.locked, C.lockedFor(refusal.minutes)]
        : [refusal.message, undefined];
  const fg = locked ? 'wnt' : 'dgt';
  return (
    <View
      accessible
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      accessibilityLabel={detail ? `${title} ${detail}` : title}
      style={[styles.alert, { backgroundColor: locked ? t.wns : t.dgs }]}
    >
      <Icon name={locked ? 'lock' : 'alertCircle'} size={18} strokeWidth={2} color={t[fg]} />
      <View style={styles.alertText}>
        <Text weight="semibold" color={fg}>
          {title}
        </Text>
        {detail ? <Text color={fg}>{detail}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingTop: 56, paddingBottom: 24, gap: 22 },
  intro: { marginTop: 8, gap: 6 },
  lead: { fontSize: 15, lineHeight: 22 },
  fields: { gap: 16 },
  // Canvas: right under the password field; the 44 dp touch box overlaps the gap instead of widening it.
  forgot: {
    alignSelf: 'flex-end',
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: 4,
    marginTop: -10,
  },
  or: { textAlign: 'center' },
  spacer: { flex: 1, minHeight: 8 },
  newHere: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center' },
  terms: { textAlign: 'center', paddingHorizontal: 8 },
  alert: { flexDirection: 'row', gap: 10, padding: 12, borderRadius: 12, alignItems: 'flex-start' },
  alertText: { flex: 1, gap: 2 },
});
