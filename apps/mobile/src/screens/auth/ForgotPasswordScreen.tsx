import { emailInputSchema } from '@tonnage/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useForgotPassword } from '../../api/hooks/auth';
import { AUTH_COPY } from '../../copy/auth';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH } from '../../theme/tokens';
import { Button, Header, Icon, Screen, Text, TextField } from '../../ui';
import { requestRefusal } from './refusals';

const C = AUTH_COPY.forgot;

/**
 * Board E4: the email to send a reset code to. The server answers the same for every email, so
 * the screen always moves on to E5; only a refusal of the request itself (offline, too many
 * tries) keeps it here. Opened from Sign in with `?email=` it starts filled.
 */
export function ForgotPasswordScreen() {
  const router = useRouter();
  const { t } = useTheme();
  const params = useLocalSearchParams<{ email?: string }>();
  const forgot = useForgotPassword();
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  // A state update lands a render later: two presses in one frame must still send one request.
  const inFlight = useRef(false);
  const parsed = emailInputSchema.safeParse(email);

  async function submit() {
    if (inFlight.current || !parsed.success) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const res = await forgot.mutateAsync({ email: parsed.data });
      router.push({
        pathname: '/reset-password',
        params: {
          email: parsed.data,
          sentAt: String(Date.now()),
          wait: String(res.resendAfterSeconds),
        },
      });
    } catch (e) {
      setError(requestRefusal(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const back = () => (router.canGoBack() ? router.back() : router.replace('/sign-in'));

  return (
    <Screen keyboard header={<Header onBack={back} />} contentStyle={styles.content}>
      <View style={[styles.badge, { backgroundColor: t.brs }]}>
        <Icon name="key" size={26} color={t.brt} />
      </View>
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2">{C.lead}</Text>
      </View>
      <TextField
        label={C.email}
        value={email}
        onChangeText={(v) => {
          setEmail(v);
          setError(undefined);
        }}
        keyboardType="email-address"
        inputMode="email"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        autoComplete="username"
        textContentType="username"
        autoFocus={email === ''}
        returnKeyType="send"
        onSubmitEditing={() => void submit()}
      />
      <Text variant="caption" color="tx3">
        {C.note}
      </Text>
      {error ? (
        <Text color="dgt" accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {error}
        </Text>
      ) : null}
      <View style={styles.spacer} />
      <Button onPress={() => void submit()} disabled={!parsed.success} loading={busy}>
        {C.submit}
      </Button>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={C.signIn}
        onPress={back}
        hitSlop={4}
        style={styles.link}
      >
        <Text weight="semibold" color="brt">
          {C.signIn}
        </Text>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingBottom: 24, gap: 20 },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  intro: { gap: 6 },
  spacer: { flex: 1, minHeight: 8 },
  link: { minHeight: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
});
