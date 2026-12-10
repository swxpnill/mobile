import { EMAIL_CODE_TTL_MS } from '@tonnage/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ApiError } from '../../api/client';
import { useResendCode, useVerifyEmail } from '../../api/hooks/auth';
import { openEmailApp } from '../../auth/openEmailApp';
import { AUTH_COPY } from '../../copy/auth';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH } from '../../theme/tokens';
import { Button, CodeInput, Header, Icon, Screen, Text, showToast } from '../../ui';
import { completeVerify } from '../account/enter';
import { messageFor } from '../messages';
import { lockMinutes, mmss, secondsUntil, useNow } from './authTime';

const C = AUTH_COPY.verify;

/** The server's resend wait when E3 was opened without one (Sign in's "unverified" path). */
const DEFAULT_WAIT_SECONDS = 30;

type Params = {
  email?: string;
  name?: string;
  mobile?: string;
  /** When the code was sent (ms since the epoch); the countdowns run from it, not from the mount. */
  sentAt?: string;
  /** Seconds before a new code may be asked for. */
  wait?: string;
  /** `sign-in`: E1 sent us here (unverified login); Change it goes back there. */
  from?: string;
};

/** A refused code in the screen's words. */
export function codeRefusal(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'CODE_INVALID') return C.codeInvalid;
    if (e.code === 'CODE_EXPIRED') return C.codeExpired;
    if (e.code === 'CODE_LOCKED') return C.codeLocked;
    if (e.code === 'RATE_LIMITED')
      return AUTH_COPY.create.tooMany(lockMinutes(e.retryAfterSeconds));
  }
  return messageFor(e);
}

/**
 * Board E3: the 6-digit code mailed to confirm the email. The sixth digit submits (also a paste);
 * a wrong code empties the boxes. "Code expires in m:ss" and the resend wait count from the send.
 * Verified, the person goes where `completeVerify` sends every sign-in (Invitations, Choose
 * business, the business, or New here). "Change it" returns to the form that sent the code.
 */
export function VerifyEmailScreen() {
  const router = useRouter();
  const { t } = useTheme();
  const params = useLocalSearchParams<Params>();
  const email = str(params.email);
  const verify = useVerifyEmail();
  const resend = useResendCode();
  const [sent, setSent] = useState(() => ({
    at: num(params.sentAt) ?? Date.now(),
    wait: num(params.wait) ?? DEFAULT_WAIT_SECONDS,
  }));
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [canOpenEmail, setCanOpenEmail] = useState(true);
  // One request at a time, even for two presses (or a paste and a press) in one frame.
  const inFlight = useRef(false);
  const now = useNow();

  const expiresIn = secondsUntil(sent.at + EMAIL_CODE_TTL_MS, now);
  const resendIn = secondsUntil(sent.at + sent.wait * 1000, now);

  async function submit(value: string) {
    if (inFlight.current || value.length !== 6) return;
    inFlight.current = true;
    setChecking(true);
    setError(undefined);
    try {
      const verified = await verify.mutateAsync({ email, code: value });
      await completeVerify(router, verified);
    } catch (e) {
      setError(codeRefusal(e));
      setCode('');
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  }

  async function askAgain() {
    if (inFlight.current) return;
    inFlight.current = true;
    setResending(true);
    try {
      const res = await resend.mutateAsync({ email });
      setSent({ at: Date.now(), wait: res.resendAfterSeconds });
      setCode('');
      setError(undefined);
      showToast(C.resent);
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.code === 'RESEND_TOO_SOON' &&
        e.retryAfterSeconds !== undefined
      ) {
        // Our clock and the server's disagree: wait as long as the server says.
        setSent({ at: Date.now(), wait: e.retryAfterSeconds });
      } else {
        setError(codeRefusal(e));
      }
    } finally {
      inFlight.current = false;
      setResending(false);
    }
  }

  function changeEmail() {
    if (router.canGoBack()) return router.back();
    if (params.from === 'sign-in') return router.replace('/sign-in');
    // Cold start (no history): reopen E2 filled; the password is never carried.
    router.replace({
      pathname: '/create-account',
      params: { name: str(params.name), email, mobile: str(params.mobile) },
    });
  }

  async function openInbox() {
    if (!(await openEmailApp())) setCanOpenEmail(false);
  }

  return (
    <Screen keyboard header={<Header onBack={changeEmail} />} contentStyle={styles.content}>
      <View style={[styles.badge, { backgroundColor: t.brs }]}>
        <Icon name="mail" size={28} color={t.brt} />
      </View>
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2">{C.lead}</Text>
        <Text weight="semibold">{email}</Text>
      </View>

      <CodeInput
        testID="code"
        value={code}
        onChange={(v) => {
          setCode(v);
          if (error) setError(undefined);
        }}
        onComplete={(v) => void submit(v)}
        editable={!checking}
        autoFocus
        error={error}
      />
      <Text
        variant="caption"
        color={expiresIn === 0 ? 'dgt' : 'tx2'}
        accessibilityLiveRegion="polite"
      >
        {expiresIn === 0 ? C.expired : C.expiresIn(mmss(expiresIn))}
      </Text>

      {canOpenEmail ? (
        <Button variant="secondary" icon="externalLink" onPress={() => void openInbox()}>
          {C.openEmail}
        </Button>
      ) : null}

      <View style={styles.help}>
        <Text color="tx2">
          {resendIn > 0
            ? `${C.notGot} ${C.spam} ${C.resendIn(mmss(resendIn))}`
            : `${C.notGot} ${C.spam}`}
        </Text>
        {resendIn === 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={C.resend}
            accessibilityState={{ busy: resending, disabled: resending }}
            disabled={resending}
            onPress={() => void askAgain()}
            hitSlop={8}
            style={styles.link}
          >
            <Text weight="semibold" color="brt">
              {C.resend}
            </Text>
          </Pressable>
        ) : null}
        <View style={styles.row}>
          <Text color="tx2">{C.wrongEmail}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={C.change}
            onPress={changeEmail}
            hitSlop={12}
            style={styles.link}
          >
            <Text weight="semibold" color="brt">
              {C.change}
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.spacer} />
      <Button onPress={() => void submit(code)} disabled={code.length !== 6} loading={checking}>
        {C.submit}
      </Button>
    </Screen>
  );
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : undefined;
};

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingBottom: 24, gap: 16 },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  intro: { gap: 4 },
  help: { gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center', alignSelf: 'flex-start' },
  spacer: { flex: 1, minHeight: 8 },
});
