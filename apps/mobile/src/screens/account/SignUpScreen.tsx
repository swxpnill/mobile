import {
  type CreateTenantResponse,
  type VerifyResponse,
  createTenantResponseSchema,
  type Session,
  normalizeIndianMobile,
  requestCodeResponseSchema,
  sessionSchema,
  verifyResponseSchema,
} from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { type ComponentRef, type ReactNode, useEffect, useRef, useState } from 'react';
import { Animated, BackHandler, Pressable, StyleSheet, type TextInput, View } from 'react-native';
import { useReduceMotion } from '../../a11y/useReduceMotion';
import { ApiError, api } from '../../api/client';
import { useSingleFlight } from '../../api/submitKey';
import { ChooseTenantError, useSession } from '../../auth/session';
import { deviceName } from '../../auth/unlock/deviceName';
import { ACCOUNT_COPY } from '../../copy/account';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH } from '../../theme/tokens';
import { Button, Icon, IconButton, OtpInput, Screen, Text, TextField } from '../../ui';
import { MSG, messageFor } from '../messages';
import { maskMobile } from '../SignInScreen';
import { completeVerify, isNewPerson, landIn } from './enter';
import { SIGN_UP_START, type SignUpState, type SignUpStep, detailsProblem, signUpBack, signUpStepNumber } from './signUpFlow';

const C = ACCOUNT_COPY.signUp;

/** The person token from verify ran out (15 minutes): only a new code helps. */
const expired = (e: unknown) =>
  (e instanceof ApiError && e.status === 401) || (e instanceof ChooseTenantError && e.status === 401);
const CODE_LENGTH = 6;
const RESEND_AFTER_S = 30;
const ENTER_MS = 220;
/** Long enough for the last step's input to have let go of the keyboard. */
const FOCUS_AFTER_MS = 80;

/**
 * The owner sign-up (design 2026-12-08): Welcome → Business details → Mobile → Verify → Created,
 * or "You already have an account" for a number that already uses Tonnage. The verify result is
 * held here, not in the session (the auth layout would move a signed-in person away): a new
 * person's business is created with their token, and the session is entered once, on Start setup.
 */
export function SignUpScreen() {
  const router = useRouter();
  const once = useSingleFlight();
  const [s, setS] = useState<SignUpState>(SIGN_UP_START);
  const [fieldError, setFieldError] = useState<{ personName?: string; tenantName?: string; mobile?: string }>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [codeFor, setCodeFor] = useState<{ mobile: string; at: number } | null>(null);
  const verified = useRef<VerifyResponse | null>(null);
  const made = useRef<CreateTenantResponse | null>(null);
  /** The person's session after the business was created: it lists the new business as owner. */
  const ownerSession = useRef<Session | null>(null);

  /**
   * Starts the verification over: a spent code or an expired token can only be replaced by a new
   * code. Re-checking also means a number that meanwhile got a business ends on "existing".
   */
  const restartVerification = () => {
    verified.current = null;
    made.current = null;
    ownerSession.current = null;
    setCodeFor(null);
    setCode('');
  };
  // The step's first field takes focus once the step change has settled. Android does not reliably
  // honour autoFocus on a new input while the last step's input (holding the keyboard) unmounts.
  const firstField = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    const id = setTimeout(() => firstField.current?.focus(), FOCUS_AFTER_MS);
    return () => clearTimeout(id);
  }, [s.step]);

  const go = (step: SignUpStep) => {
    setError(undefined);
    setS((x) => ({ ...x, step }));
  };
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/sign-in'));
  const back = () => {
    const prev = signUpBack(s);
    if (prev === 'leave') return leave();
    setError(undefined);
    setCode('');
    // Back after the code was used: whatever changes next (number, names) needs a new code.
    if (s.step === 'verify' && verified.current) restartVerification();
    setS(prev);
  };

  // Hardware back follows the steps; once the code is spent (created, existing) it stays put.
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      backRef.current();
      return true;
    });
    return () => sub.remove();
  }, []);

  const details = () => {
    const problem = detailsProblem(s);
    setFieldError(problem ? { [problem.field]: problem.message } : {});
    if (!problem) go('mobile');
  };

  const sendCode = () =>
    once(async () => {
      const mobile = normalizeIndianMobile(s.mobile);
      if (!mobile) return setFieldError({ mobile: MSG.invalidMobile });
      setFieldError({});
      // Back from Verify and forward again: the code already sent is still good.
      if (codeFor?.mobile === mobile) return go('verify');
      setBusy(true);
      setError(undefined);
      try {
        await api('/v1/auth/request-code', { method: 'POST', auth: false, body: { mobile }, schema: requestCodeResponseSchema });
        setCodeFor({ mobile, at: Date.now() });
        go('verify');
      } catch (e) {
        if (e instanceof ApiError && e.code === 'OTP_RESEND_TOO_SOON') {
          setCodeFor({ mobile, at: Date.now() });
          go('verify');
        } else setError(messageFor(e));
      } finally {
        setBusy(false);
      }
    });

  const resend = () =>
    once(async () => {
      if (!codeFor) return;
      setError(undefined);
      setCode('');
      try {
        await api('/v1/auth/request-code', { method: 'POST', auth: false, body: { mobile: codeFor.mobile }, schema: requestCodeResponseSchema });
        setCodeFor({ mobile: codeFor.mobile, at: Date.now() });
      } catch (e) {
        setError(messageFor(e));
      }
    });

  /** Checks the code once, then creates the business (retried with the same key) or ends on "existing". */
  const submit = (value: string) =>
    once(async () => {
      if (!codeFor) return;
      setBusy(true);
      setError(undefined);
      try {
        if (!verified.current) {
          if (value.length !== CODE_LENGTH) return;
          const deviceId = await useSession.getState().ensureDeviceId();
          verified.current = await api('/v1/auth/verify', {
            method: 'POST',
            auth: false,
            body: { mobile: codeFor.mobile, code: value, deviceId, ...(deviceName() ? { deviceName: deviceName() } : {}) },
            schema: verifyResponseSchema,
          });
        }
        const v = verified.current;
        if (!isNewPerson(v)) return go('existing');
        // A person route: no Idempotency-Key. A retry of the same names within 10 minutes returns
        // the business already made (server dedupe); other changes go through a new code (`back`).
        made.current ??= await api('/v1/tenants', {
          method: 'POST',
          token: v.accessToken,
          body: { personName: s.personName.trim(), tenantName: s.tenantName.trim() },
          schema: createTenantResponseSchema,
        });
        ownerSession.current = await api('/v1/session', { token: v.accessToken, schema: sessionSchema });
        go('created');
      } catch (e) {
        // After the code was accepted, a 401 is the person token running out (a wrong code is 401 too).
        if (verified.current && expired(e)) {
          restartVerification();
          setS((x) => ({ ...x, step: 'mobile' }));
          setError(C.expired);
          return;
        }
        if (!verified.current) setCode('');
        setError(messageFor(e));
      } finally {
        setBusy(false);
      }
    });

  const startSetup = () =>
    once(async () => {
      const v = verified.current;
      const m = made.current;
      const session = ownerSession.current;
      if (!v || !m || !session) return;
      setBusy(true);
      try {
        // The session that lists the new business as owner, so the lock rule is the owner's at once.
        await useSession.getState().signIn({ ...v, session, accessToken: m.accessToken, accessExpiresAt: m.accessExpiresAt, tenantId: m.tenantId });
        landIn(router, 'owner');
      } catch (e) {
        setError(messageFor(e));
        setBusy(false);
      }
    });

  const signInInstead = () =>
    once(async () => {
      if (!verified.current) return;
      setBusy(true);
      try {
        await completeVerify(router, verified.current);
      } catch (e) {
        setBusy(false);
        if (expired(e)) {
          restartVerification();
          setS((x) => ({ ...x, step: 'mobile' }));
          setError(C.expired);
        } else setError(messageFor(e));
      }
    });

  const n = signUpStepNumber(s.step);
  const masked = codeFor ? maskMobile(codeFor.mobile) : '';

  let body: ReactNode;
  let footer: ReactNode;
  switch (s.step) {
    case 'welcome':
      body = <Welcome />;
      footer = (
        <>
          <Button onPress={() => go('details')}>{C.getStarted}</Button>
          <View style={styles.inline}>
            <Text variant="caption">{C.haveAccount}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={C.signIn} onPress={leave} hitSlop={12} style={styles.link}>
              <Text weight="semibold" color="brt">
                {C.signIn}
              </Text>
            </Pressable>
          </View>
          <Text variant="caption" style={styles.center}>
            {C.terms}
          </Text>
        </>
      );
      break;
    case 'details':
      body = (
        <>
          <StepTitle n={1} title={C.detailsTitle} lead={C.detailsLead} />
          <TextField
            label={C.yourName}
            value={s.personName}
            onChangeText={(personName) => setS((x) => ({ ...x, personName }))}
            error={fieldError.personName}
            ref={firstField}
            autoCapitalize="words"
            autoComplete="name"
            returnKeyType="next"
            maxLength={60}
          />
          <TextField
            label={C.businessName}
            value={s.tenantName}
            onChangeText={(tenantName) => setS((x) => ({ ...x, tenantName }))}
            error={fieldError.tenantName}
            hint={C.businessHint}
            autoCapitalize="words"
            returnKeyType="next"
            onSubmitEditing={details}
            maxLength={60}
          />
          <OwnerCard business={s.tenantName} name={s.personName} />
        </>
      );
      footer = <Button onPress={details}>{C.continue}</Button>;
      break;
    case 'mobile': {
      const valid = normalizeIndianMobile(s.mobile) !== null;
      body = (
        <>
          <StepTitle n={2} title={C.mobileTitle} lead={C.mobileLead(s.tenantName)} />
          <TextField
            label={C.mobile}
            prefix="+91"
            value={s.mobile}
            onChangeText={(mobile) => setS((x) => ({ ...x, mobile }))}
            error={fieldError.mobile}
            hint={valid ? `✓ ${C.mobileValid}` : undefined}
            ref={firstField}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            autoComplete="tel"
            returnKeyType="send"
            onSubmitEditing={() => void sendCode()}
            maxLength={16}
            placeholder="98260 12345"
          />
          <Trust text={C.mobilePrivacy} />
        </>
      );
      footer = (
        <Button onPress={() => void sendCode()} loading={busy}>
          {C.sendCode}
        </Button>
      );
      break;
    }
    case 'verify':
      body = (
        <>
          <StepTitle n={3} title={C.verifyTitle}>
            <View style={[styles.inline, styles.start]}>
              <Text color="tx2">{C.sentTo(masked)}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`${C.change} number`} onPress={back} hitSlop={12} style={styles.link}>
                <Text weight="semibold" color="brt">
                  {C.change}
                </Text>
              </Pressable>
            </View>
          </StepTitle>
          <OtpInput
            length={CODE_LENGTH}
            value={code}
            onChange={(v) => {
              setCode(v);
              if (v.length === CODE_LENGTH) void submit(v);
            }}
            autoFocus
            invalid={Boolean(error) && !verified.current}
            editable={!busy}
          />
          <Resend since={codeFor?.at ?? 0} onResend={() => void resend()} />
        </>
      );
      footer = (
        <>
          <Button onPress={() => void submit(code)} loading={busy} disabled={!verified.current && code.length !== CODE_LENGTH}>
            {C.create}
          </Button>
          <Text variant="caption" style={styles.center}>
            {C.autofill}
          </Text>
        </>
      );
      break;
    case 'created':
      body = <Outcome icon="check" tone="ok" title={C.createdTitle(s.tenantName)} lead={C.createdLead} />;
      footer = (
        <>
          <Button onPress={() => void startSetup()} loading={busy}>
            {C.startSetup}
          </Button>
          <Text variant="caption" style={styles.center}>
            {C.later}
          </Text>
        </>
      );
      break;
    case 'existing':
      body = <Outcome icon="user" tone="br" title={C.existingTitle} lead={C.existingLead(masked)} />;
      footer = (
        <Button onPress={() => void signInInstead()} loading={busy}>
          {C.continueSignIn}
        </Button>
      );
      break;
  }

  return (
    <Screen
      keyboard
      header={n ? <StepBar n={n} onBack={back} /> : undefined}
      contentStyle={styles.content}
      footer={
        <>
          {error ? (
            <Text color="dgt" accessibilityRole="alert" accessibilityLiveRegion="assertive">
              {error}
            </Text>
          ) : null}
          {footer}
        </>
      }
    >
      <StepIn step={s.step}>{body}</StepIn>
    </Screen>
  );
}

/** Each step eases in: up 24 px and from transparent over 220 ms (none with Remove animations). */
function StepIn({ step, children }: { step: SignUpStep; children: ReactNode }) {
  const reduce = useReduceMotion();
  const p = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) return p.setValue(1);
    p.setValue(0);
    Animated.timing(p, { toValue: 1, duration: ENTER_MS, useNativeDriver: true }).start();
  }, [step, reduce, p]);
  const translateY = p.interpolate({ inputRange: [0, 1], outputRange: [24, 0] });
  return (
    <Animated.View testID="sign-up-step" style={[styles.step, { opacity: p, transform: [{ translateY }] }]}>
      {children}
    </Animated.View>
  );
}

function StepBar({ n, onBack }: { n: 1 | 2 | 3; onBack(): void }) {
  const { t } = useTheme();
  return (
    <View style={styles.bar}>
      <View style={styles.barTop}>
        <IconButton icon="back" label="Back" onPress={onBack} />
        <Text variant="caption" weight="medium">
          {C.stepOf(n)}
        </Text>
        <View style={styles.barSpacer} />
      </View>
      <View style={styles.segments} accessible accessibilityLabel={`${C.stepOf(n)}: ${C.steps[n - 1]}`}>
        {C.steps.map((label, i) => (
          <View key={label} style={styles.segment}>
            <View style={[styles.segmentLine, { backgroundColor: i < n ? t.inv : t.bd2 }]} />
            <Text variant="caption" weight={i === n - 1 ? 'semibold' : undefined} color={i === n - 1 ? 'tx' : 'tx3'}>
              {label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function StepTitle({ n, title, lead, children }: { n: 1 | 2 | 3; title: string; lead?: string; children?: ReactNode }) {
  return (
    <View style={styles.titleBlock}>
      <Text variant="title" accessibilityRole="header" accessibilityLabel={`${C.stepOf(n)}, ${title}`}>
        {title}
      </Text>
      {lead ? <Text color="tx2">{lead}</Text> : null}
      {children}
    </View>
  );
}

function Welcome() {
  const { t } = useTheme();
  return (
    <>
      <View style={[styles.mark, { backgroundColor: t.inv }]} accessible accessibilityLabel="Tonnage">
        <Text weight="semibold" style={{ color: t.invtx, fontSize: 18 }}>
          T
        </Text>
      </View>
      <View style={styles.titleBlock}>
        <Text variant="title" accessibilityRole="header">
          {C.welcomeTitle}
        </Text>
        <Text color="tx2">{C.welcomeLead}</Text>
      </View>
      <View style={[styles.outline, { borderColor: t.bd }]}>
        {C.outline.map((o, i) => (
          <View key={o.title} style={[styles.outlineRow, { borderColor: t.bd }]} accessible accessibilityLabel={`${i + 1}. ${o.title}. ${o.detail}`}>
            <View style={[styles.num, { borderColor: t.bd2 }]}>
              <Text variant="caption" weight="semibold" color="tx2">
                {String(i + 1)}
              </Text>
            </View>
            <View style={styles.fill}>
              <Text weight="semibold">{o.title}</Text>
              <Text variant="caption">{o.detail}</Text>
            </View>
          </View>
        ))}
      </View>
      <Trust text={C.privacy} />
    </>
  );
}

function Trust({ text }: { text: string }) {
  const { t } = useTheme();
  return (
    <View style={styles.trust}>
      <Icon name="lock" size={14} color={t.tx3} />
      <Text variant="caption" style={styles.fill}>
        {text}
      </Text>
    </View>
  );
}

function OwnerCard({ business, name }: { business: string; name: string }) {
  const { t } = useTheme();
  const initials = business.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '··';
  return (
    <View style={[styles.owner, { backgroundColor: t.card, borderColor: t.bd }]} accessible accessibilityLabel={`${business.trim() || 'Your business'}, ${C.ownerLine(name)}`}>
      <View style={[styles.initials, { backgroundColor: t.brs }]}>
        <Text weight="semibold" color="brt">
          {initials}
        </Text>
      </View>
      <View style={styles.fill}>
        <Text weight="semibold">{business.trim() || 'Your business'}</Text>
        <Text variant="caption">{C.ownerLine(name)}</Text>
      </View>
    </View>
  );
}

function Outcome({ icon, tone, title, lead }: { icon: 'check' | 'user'; tone: 'ok' | 'br'; title: string; lead: string }) {
  const { t } = useTheme();
  return (
    <View style={styles.outcome}>
      <View style={[styles.outcomeIcon, { backgroundColor: tone === 'ok' ? t.oks : t.brs }]}>
        <Icon name={icon} size={26} color={tone === 'ok' ? t.okt : t.brt} strokeWidth={2.5} />
      </View>
      <Text variant="title" accessibilityRole="header" style={styles.center}>
        {title}
      </Text>
      <Text color="tx2" style={styles.center}>
        {lead}
      </Text>
    </View>
  );
}

function Resend({ since, onResend }: { since: number; onResend(): void }) {
  const left = () => Math.max(0, RESEND_AFTER_S - Math.floor((Date.now() - since) / 1000));
  const [secondsLeft, setSecondsLeft] = useState(left);
  useEffect(() => {
    setSecondsLeft(left());
    const id = setInterval(() => setSecondsLeft(left()), 1000);
    return () => clearInterval(id);
  }, [since]);
  return secondsLeft > 0 ? (
    <Text variant="caption">{C.resendIn(secondsLeft)}</Text>
  ) : (
    <Pressable accessibilityRole="button" accessibilityLabel={C.resend} onPress={onResend} hitSlop={12} style={styles.link}>
      <Text weight="semibold" color="brt">
        {C.resend}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 8 },
  step: { gap: 18 },
  fill: { flex: 1, minWidth: 0 },
  center: { textAlign: 'center' },
  inline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, flexWrap: 'wrap' },
  start: { justifyContent: 'flex-start' },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center' },
  bar: { paddingHorizontal: 20, paddingBottom: 6, gap: 4 },
  barTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginLeft: -12 },
  barSpacer: { width: MIN_TOUCH },
  segments: { flexDirection: 'row', gap: 6 },
  segment: { flex: 1, gap: 6 },
  segmentLine: { height: 3, borderRadius: 2 },
  titleBlock: { gap: 8 },
  mark: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 16 },
  outline: { borderTopWidth: StyleSheet.hairlineWidth },
  outlineRow: { flexDirection: 'row', gap: 12, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, alignItems: 'flex-start' },
  num: { width: 22, height: 22, borderRadius: 11, borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  trust: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  owner: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 14, borderWidth: 1 },
  initials: { width: 40, height: 40, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  outcome: { alignItems: 'center', gap: 14, paddingTop: 72, paddingHorizontal: 8 },
  outcomeIcon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
});
