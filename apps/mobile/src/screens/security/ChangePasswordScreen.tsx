import { type PasswordProblem, passwordProblems, passwordProblemsIn } from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { type ComponentRef, useRef, useState } from 'react';
import { StyleSheet, type TextInput, View } from 'react-native';
import { ApiError } from '../../api/client';
import { useChangePassword } from '../../api/hooks/auth';
import { useSessionInfo } from '../../api/hooks/session';
import { AUTH_COPY } from '../../copy/auth';
import { useTheme } from '../../theme/ThemeProvider';
import { Button, Icon, PasswordField, PasswordRules, Screen, Text, TextField, showToast } from '../../ui';
import { BackHeader } from '../admin/parts';
import { lockMinutes } from '../auth/authTime';
import { requestRefusal } from '../auth/refusals';

const C = AUTH_COPY.change;

/** A refusal that stands only while the same text is typed (the server's word on that exact value). */
type Refusal = { password: string; problems: PasswordProblem[] };

/**
 * Settings → Security → Change password (TON-65, spec 5.6), opened after Confirm it's you. The
 * current password, then a new one under the same rules as E5; the server also refuses the person's
 * name and the old password, shown as unticked rules. Saved, every other phone is signed out and
 * this one stays signed in.
 */
export function ChangePasswordScreen() {
  const router = useRouter();
  const { t } = useTheme();
  const person = useSessionInfo().data?.person;
  const change = useChangePassword();
  const [current, setCurrent] = useState('');
  const [wrongCurrent, setWrongCurrent] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [confirmLeft, setConfirmLeft] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const newRef = useRef<ComponentRef<typeof TextInput>>(null);
  const confirmRef = useRef<ComponentRef<typeof TextInput>>(null);

  const refused = refusal && refusal.password === password ? refusal.problems : [];
  const local = passwordProblems(password, {
    name: person?.name ?? null,
    email: person?.email ?? null,
    oldPassword: current,
  });
  const problems = new Set([...local, ...refused]);
  const rules: PasswordProblem[] = problems.has('personal')
    ? ['length', 'common', 'personal', 'same']
    : ['length', 'common', 'same'];
  const matches = confirm !== '' && confirm === password;
  const mismatch =
    confirm !== '' && confirm !== password && (confirmLeft || confirm.length >= password.length);
  const currentWrong = wrongCurrent !== null && wrongCurrent === current;
  const ready = current !== '' && !currentWrong && password !== '' && problems.size === 0 && matches;

  async function save() {
    if (inFlight.current || !ready) return;
    inFlight.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const res = await change.mutateAsync({ current, new: password });
      showToast(AUTH_COPY.reset.done(res.signedOutPhones));
      router.back();
    } catch (e) {
      const why = e instanceof ApiError && e.code === 'VALIDATION' ? passwordProblemsIn(e.details, 'new') : [];
      if (e instanceof ApiError && e.code === 'INVALID_CREDENTIALS') setWrongCurrent(current);
      else if (e instanceof ApiError && e.code === 'LOGIN_LOCKED') {
        setError(AUTH_COPY.signIn.lockedFor(lockMinutes(e.retryAfterSeconds)));
      } else if (why.length > 0) setRefusal({ password, problems: why });
      else setError(requestRefusal(e));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Screen title={C.title} keyboard header={<BackHeader />} contentStyle={styles.content}>
      <Text color="tx2">{C.lead}</Text>
      <PasswordField
        label={C.current}
        value={current}
        onChangeText={(v) => {
          setCurrent(v);
          setError(undefined);
        }}
        autoComplete="current-password"
        invalid={currentWrong}
        error={currentWrong ? C.wrongCurrent : undefined}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => newRef.current?.focus()}
      />
      <View style={styles.block}>
        <PasswordField
          ref={newRef}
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
        <PasswordRules
          password={password}
          name={person?.name ?? null}
          email={person?.email ?? null}
          oldPassword={current}
          rules={rules}
          refused={refused}
        />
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
            <View accessible accessibilityRole="image" accessibilityLabel={C.match} style={styles.tick}>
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
      <Button onPress={() => void save()} disabled={!ready} loading={saving}>
        {C.submit}
      </Button>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { gap: 18, paddingBottom: 24 },
  block: { gap: 8 },
  tick: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  warning: { flexDirection: 'row', gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12 },
  warningText: { flex: 1 },
});
