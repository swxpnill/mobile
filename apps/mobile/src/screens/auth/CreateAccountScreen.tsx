import {
  displayNameSchema,
  emailInputSchema,
  normalizeIndianMobile,
  passwordProblems,
} from '@tonnage/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { type ComponentRef, useRef, useState } from 'react';
import { Pressable, StyleSheet, type TextInput, View } from 'react-native';
import { ApiError } from '../../api/client';
import { useRegister } from '../../api/hooks/auth';
import { AUTH_COPY } from '../../copy/auth';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH } from '../../theme/tokens';
import {
  Button,
  Header,
  Icon,
  PasswordField,
  PasswordRules,
  Screen,
  Text,
  TextField,
} from '../../ui';
import { MSG, messageFor } from '../messages';
import { lockMinutes } from './authTime';

const C = AUTH_COPY.create;

type Touched = Partial<Record<'name' | 'email' | 'mobile' | 'confirm', true>>;

/** Why a registration was refused, in the screen's words. */
export function registerRefusal(e: unknown): string {
  if (e instanceof ApiError && e.code === 'RATE_LIMITED')
    return C.tooMany(lockMinutes(e.retryAfterSeconds));
  return messageFor(e);
}

/**
 * Board E2: name, email, mobile (a contact number, never identity) and a password that passes the
 * shared rules, confirmed. Create sends one registration, then E3 with the email; the passwords are
 * cleared on the way out, so going back ("Change it") keeps name, email and mobile only. Opened
 * with `?name&email&mobile` (E3's "Change it" after a cold start) it starts filled.
 */
export function CreateAccountScreen() {
  const router = useRouter();
  const { t } = useTheme();
  const params = useLocalSearchParams<{ name?: string; email?: string; mobile?: string }>();
  const register = useRegister();
  const [name, setName] = useState(str(params.name));
  const [email, setEmail] = useState(str(params.email));
  const [mobileRaw, setMobileRaw] = useState(str(params.mobile));
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState<Touched>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  // A state update lands a render later: two presses in one frame must still send one registration.
  const inFlight = useRef(false);
  const emailRef = useRef<ComponentRef<typeof TextInput>>(null);
  const mobileRef = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  const confirmRef = useRef<ComponentRef<typeof TextInput>>(null);

  const nameOk = displayNameSchema.safeParse(name);
  const emailOk = emailInputSchema.safeParse(email);
  const mobile = normalizeIndianMobile(mobileRaw);
  const problems = passwordProblems(password, { name, email });
  const matches = confirm !== '' && confirm === password;
  // While the confirmation is still being typed it is not "wrong" yet.
  const mismatch =
    confirm !== '' &&
    confirm !== password &&
    (touched.confirm || confirm.length >= password.length);
  const ready =
    nameOk.success &&
    emailOk.success &&
    mobile !== null &&
    password !== '' &&
    problems.length === 0 &&
    matches;

  const touch = (k: keyof Touched) => () => setTouched((s) => ({ ...s, [k]: true }));
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v);
    setError(undefined);
  };

  async function submit() {
    if (inFlight.current || !ready || !emailOk.success || !mobile) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const res = await register.mutateAsync({
        name: name.trim(),
        email: emailOk.data,
        mobile,
        password,
      });
      const sentAt = Date.now();
      // The password never outlives this screen's job; Back from E3 finds the other fields as typed.
      setPassword('');
      setConfirm('');
      setTouched((s) => ({ ...s, confirm: undefined }));
      router.push({
        pathname: '/verify-email',
        params: {
          email: emailOk.data,
          name: name.trim(),
          mobile: mobileRaw.trim(),
          sentAt: String(sentAt),
          wait: String(res.resendAfterSeconds),
        },
      });
    } catch (e) {
      setError(registerRefusal(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const back = () => (router.canGoBack() ? router.back() : router.replace('/get-started'));

  return (
    <Screen keyboard header={<Header onBack={back} />} contentStyle={styles.content}>
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2">{C.lead}</Text>
      </View>

      <TextField
        label={C.name}
        value={name}
        onChangeText={edit(setName)}
        onBlur={touch('name')}
        autoComplete="name"
        textContentType="name"
        autoCapitalize="words"
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => emailRef.current?.focus()}
        error={touched.name && !nameOk.success ? C.nameMissing : undefined}
      />
      <TextField
        ref={emailRef}
        label={C.email}
        value={email}
        onChangeText={edit(setEmail)}
        onBlur={touch('email')}
        keyboardType="email-address"
        inputMode="email"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        autoComplete="email"
        textContentType="emailAddress"
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => mobileRef.current?.focus()}
        hint={C.emailHint}
        error={
          touched.email && email.trim() !== '' && !emailOk.success ? C.emailInvalid : undefined
        }
      />
      <TextField
        ref={mobileRef}
        label={C.mobile}
        prefix="+91"
        value={mobileRaw}
        onChangeText={edit(setMobileRaw)}
        onBlur={touch('mobile')}
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
        maxLength={16}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => passwordRef.current?.focus()}
        hint={C.mobileHint}
        error={touched.mobile && mobileRaw.trim() !== '' && !mobile ? MSG.invalidMobile : undefined}
      />
      <View style={styles.passwordBlock}>
        <PasswordField
          ref={passwordRef}
          label={C.password}
          value={password}
          onChangeText={edit(setPassword)}
          autoComplete="new-password"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => confirmRef.current?.focus()}
        />
        <PasswordRules
          password={password}
          name={name}
          email={email}
          rules={['length', 'common', 'personal']}
        />
      </View>
      <TextField
        ref={confirmRef}
        label={C.confirm}
        value={confirm}
        onChangeText={edit(setConfirm)}
        onBlur={touch('confirm')}
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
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

      {error ? (
        <Text color="dgt" accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {error}
        </Text>
      ) : null}
      <View style={styles.spacer} />
      <Button onPress={() => void submit()} disabled={!ready} loading={busy}>
        {C.submit}
      </Button>
      <View style={styles.footer}>
        <Text color="tx2">{C.haveAccount}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={C.signIn}
          onPress={() => router.replace('/sign-in')}
          hitSlop={12}
          style={styles.link}
        >
          <Text weight="semibold" color="brt">
            {C.signIn}
          </Text>
        </Pressable>
      </View>
    </Screen>
  );
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingBottom: 24, gap: 16 },
  intro: { gap: 4, marginBottom: 4 },
  passwordBlock: { gap: 8 },
  tick: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  spacer: { flex: 1, minHeight: 8 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center' },
});
