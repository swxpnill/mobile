import { deviceName } from '../auth/unlock/deviceName';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { requestCodeResponseSchema, verifyResponseSchema } from '@tonnage/shared';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { api } from '../api/client';
import { useSession } from '../auth/session';
import { nextAccountRoute } from '../nav/accountRoute';
import { Button, OtpInput, Screen, Text } from '../ui';
import { Brand } from './Brand';
import { messageFor } from './messages';
import { maskMobile } from './SignInScreen';

const RESEND_AFTER_S = 30;
const CODE_LENGTH = 6;

export function VerifyScreen() {
  const router = useRouter();
  const { mobile = '' } = useLocalSearchParams<{ mobile?: string }>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [secondsLeft, setSecondsLeft] = useState(RESEND_AFTER_S);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const id = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [secondsLeft]);

  async function verify(value: string) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const deviceId = await useSession.getState().ensureDeviceId();
      const signedIn = await api('/v1/auth/verify', {
        method: 'POST',
        auth: false,
        body: { mobile, code: value, deviceId, ...(deviceName() ? { deviceName: deviceName() } : {}) },
        schema: verifyResponseSchema,
      });
      // TON-62: one business → straight in; otherwise the account screens (invitations, Choose
      // business, New here) take over.
      const next = nextAccountRoute(signedIn.session);
      if (next.kind === 'tenant') {
        await useSession.getState().signInTo(signedIn, next.tenantId);
        router.replace('/');
      } else {
        await useSession.getState().signIn(signedIn);
        router.replace(next.href);
      }
    } catch (e) {
      setError(messageFor(e));
      setCode('');
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function resend() {
    setError(undefined);
    setCode('');
    try {
      await api('/v1/auth/request-code', {
        method: 'POST',
        auth: false,
        body: { mobile },
        schema: requestCodeResponseSchema,
      });
      setSecondsLeft(RESEND_AFTER_S);
    } catch (e) {
      setError(messageFor(e));
    }
  }

  const mm = Math.floor(secondsLeft / 60);
  const ss = String(secondsLeft % 60).padStart(2, '0');

  return (
    <Screen keyboard contentStyle={styles.content}>
      <Brand />
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          Enter the code
        </Text>
        <Text color="tx2" style={styles.lead}>
          We sent a 6-digit code to{' '}
          <Text weight="medium" style={styles.lead}>
            {maskMobile(mobile)}
          </Text>
          .{' '}
          <Text
            weight="medium"
            color="brt"
            style={styles.lead}
            accessibilityRole="link"
            onPress={() => router.back()}
          >
            Change
          </Text>
        </Text>
      </View>

      <View style={styles.codeBlock}>
        <OtpInput
          length={CODE_LENGTH}
          value={code}
          autoFocus
          invalid={Boolean(error)}
          editable={!busy}
          onChange={(v) => {
            setCode(v);
            if (error) setError(undefined);
            if (v.length === CODE_LENGTH) void verify(v);
          }}
        />
        {error ? (
          <Text color="dgt" accessibilityLiveRegion="assertive" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        {secondsLeft > 0 ? (
          <Text variant="caption" style={styles.resend}>
            {`Resend code in ${mm}:${ss}`}
          </Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => void resend()}
            hitSlop={12}
            style={styles.resendBtn}
          >
            <Text weight="medium" color="brt" style={styles.resend}>
              Resend code
            </Text>
          </Pressable>
        )}
      </View>

      <View style={styles.spacer} />

      <Button
        onPress={() => void verify(code)}
        disabled={code.length !== CODE_LENGTH}
        loading={busy}
      >
        Verify and continue
      </Button>
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: 24, paddingTop: 56, gap: 16 },
  intro: { marginTop: 64, gap: 8 },
  lead: { fontSize: 15, lineHeight: 22 },
  codeBlock: { marginTop: 16, gap: 16 },
  resend: { fontSize: 13 },
  resendBtn: { alignSelf: 'flex-start', minHeight: 24, justifyContent: 'center' },
  spacer: { flex: 1, minHeight: 24 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 14,
    borderWidth: 1,
  },
});
