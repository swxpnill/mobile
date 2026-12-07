import { normalizeIndianMobile, requestCodeResponseSchema } from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ApiError, api } from '../api/client';
import { demoToolsEnabled } from '../api/demo';
import { useUnlock } from '../auth/unlock/store';
import { ACCOUNT_COPY } from '../copy/account';
import { useTheme } from '../theme/ThemeProvider';
import { Button, Screen, Text, TextField } from '../ui';
import { Brand } from './Brand';
import { MSG, messageFor } from './messages';

/** "+919826012345" → "+91 98260 ••345" (the canvas verify subtitle). */
export function maskMobile(normalized: string): string {
  const d = normalized.replace(/^\+91/, '');
  return `+91 ${d.slice(0, 5)} ••${d.slice(7)}`;
}

export function SignInScreen() {
  const router = useRouter();
  const { t } = useTheme();
  const [raw, setRaw] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  // Why the app signed this phone out (its screen lock was removed, too many wrong PINs).
  const notice = useUnlock((s) => s.notice);

  const mobile = normalizeIndianMobile(raw);
  const fieldError = touched && raw.trim() !== '' && !mobile ? MSG.invalidMobile : undefined;

  async function send() {
    if (!mobile || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await api('/v1/auth/request-code', {
        method: 'POST',
        auth: false,
        body: { mobile },
        schema: requestCodeResponseSchema,
      });
      router.push({ pathname: '/verify', params: { mobile } });
    } catch (e) {
      // A code was sent under 30 s ago: it is still valid, so go and enter it.
      if (e instanceof ApiError && e.code === 'OTP_RESEND_TOO_SOON') {
        router.push({ pathname: '/verify', params: { mobile } });
      } else {
        setError(messageFor(e));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen keyboard contentStyle={styles.content}>
      <Brand />
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          Sign in
        </Text>
        <Text color="tx2" style={styles.lead}>
          Enter your mobile number. We&apos;ll send a 6-digit code to it.
        </Text>
        {notice ? (
          <Text color="wnt" accessibilityLiveRegion="polite">
            {notice}
          </Text>
        ) : null}
      </View>
      <TextField
        label="Mobile number"
        prefix="+91"
        value={raw}
        onChangeText={(v) => {
          setRaw(v);
          setError(undefined);
        }}
        onBlur={() => setTouched(true)}
        keyboardType="phone-pad"
        textContentType="telephoneNumber"
        autoComplete="tel"
        autoFocus
        maxLength={16}
        placeholder="98260 12345"
        returnKeyType="go"
        onSubmitEditing={() => void send()}
        hint={mobile ? "We'll send a 6-digit code to this number." : MSG.invalidMobile}
        error={fieldError}
      />
      {error ? (
        <Text color="dgt" accessibilityLiveRegion="assertive" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <View style={styles.spacer} />
      <Button onPress={() => void send()} disabled={!mobile} loading={busy}>
        Send code
      </Button>
      {demoToolsEnabled() ? (
        // Mock mode only: rehearse any role without typing a number and code.
        <Button variant="secondary" onPress={() => router.push('/demo-sign-in')}>
          Sign in as a sample person
        </Button>
      ) : null}
      {/* Canvas 47: who signs up and who is invited (TON-62). */}
      <View style={[styles.notes, { backgroundColor: t.card, borderColor: t.bd }]}>
        {ACCOUNT_COPY.signInNotes.map((note, i) => (
          <View key={note} style={styles.note}>
            <View style={[styles.dot, { backgroundColor: t.brs }]}>
              <Text variant="caption" weight="semibold" color="brt">
                {String(i + 1)}
              </Text>
            </View>
            <Text color="tx2" style={styles.fill}>
              {note}
            </Text>
          </View>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingTop: 56, gap: 24 },
  intro: { marginTop: 64, gap: 8 },
  lead: { fontSize: 15, lineHeight: 22 },
  spacer: { flex: 1, minHeight: 24 },
  notes: { gap: 14, padding: 18, borderRadius: 16, borderWidth: 1 },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  dot: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  fill: { flex: 1 },
});
