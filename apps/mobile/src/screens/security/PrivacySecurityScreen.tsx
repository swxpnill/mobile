import type { AutoLockMs } from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import { useSessionInfo } from '../../api/hooks/session';
import { getAutoLockMs, setAutoLockMs } from '../../auth/unlock/autoLock';
import { useConfirmIdentity } from '../../auth/unlock/confirmIdentity';
import { phoneSecurity } from '../../auth/unlock/phoneLock';
import { readPerson } from '../../auth/unlock/storage';
import { hasPin } from '../../auth/unlock/tonnagePin';
import { unlockCopy } from '../../copy/unlock';
import { ChoiceRow, DetailRow, Group, MenuRow, Screen, SectionLabel, Text } from '../../ui';
import { BackHeader } from '../admin/parts';
import { SetPinScreen } from '../unlock/SetPinScreen';
import { Phones } from './Phones';
import { VerifyCurrentPin } from './VerifyCurrentPin';

const C = unlockCopy.security;

/**
 * Privacy & security: sign-in (email, Change password), app lock (how this phone unlocks, the
 * Tonnage PIN, auto-lock), signed-in phones, and the privacy rows that are coming soon.
 */
export function PrivacySecurityScreen() {
  const router = useRouter();
  const email = useSessionInfo().data?.person?.email;
  const confirm = useConfirmIdentity();
  const [method, setMethod] = useState<'phone' | 'pin' | null>(null);
  const [autoLock, setAutoLock] = useState<AutoLockMs | null>(null);
  const [changing, setChanging] = useState<'verify' | 'set' | null>(null);
  const [mobile, setMobile] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const [security, pin] = await Promise.all([phoneSecurity(), hasPin()]);
      setMethod(security === 'none' && pin ? 'pin' : 'phone');
      setAutoLock(await getAutoLockMs());
      setMobile((await readPerson())?.mobile ?? '');
    })();
  }, []);

  async function changePassword() {
    setNotice(null);
    if (!(await confirm(unlockCopy.confirm.changePassword))) {
      setNotice(unlockCopy.confirm.notConfirmed);
      return;
    }
    router.push('/change-password');
  }

  if (changing === 'verify') return <VerifyCurrentPin onOk={() => setChanging('set')} onCancel={() => setChanging(null)} />;
  if (changing === 'set') return <SetPinScreen mobile={mobile} onDone={() => setChanging(null)} />;

  return (
    <Screen title={C.title} header={<BackHeader />}>
      <SectionLabel>{C.signIn}</SectionLabel>
      <Group>
        <MenuRow icon="lock" tone="bl" label={C.changePassword} onPress={() => void changePassword()} />
        {email ? <DetailRow label={C.email} value={C.emailValue(email)} /> : null}
      </Group>
      {notice ? (
        <Text color="dgt" accessibilityRole="alert" style={styles.hint}>
          {notice}
        </Text>
      ) : null}

      <SectionLabel>{C.appLock}</SectionLabel>
      <Group>
        <DetailRow
          label={C.unlocksWithLabel}
          value={method === 'pin' ? C.tonnagePin : method === 'phone' ? C.phoneLock : ' '}
        />
        {method === 'pin' ? <MenuRow icon="lock" tone="bl" label={C.changePin} onPress={() => setChanging('verify')} /> : null}
      </Group>
      {method === 'pin' ? (
        <Text variant="caption" color="wnt" style={styles.hint}>
          {C.pinWarning}
        </Text>
      ) : null}
      <SectionLabel>{C.autoLock}</SectionLabel>
      <Group>
        {C.autoLockChoices.map((c) => (
          <ChoiceRow
            key={c.ms}
            kind="radio"
            title={c.label}
            checked={autoLock === c.ms}
            onPress={() => {
              setAutoLock(c.ms);
              void setAutoLockMs(c.ms);
            }}
          />
        ))}
      </Group>
      <Text variant="caption" color="tx2" style={styles.hint}>
        {C.autoLockHint}
      </Text>

      <SectionLabel>{C.devices}</SectionLabel>
      <Text variant="caption" color="tx2" style={styles.hint}>
        {C.phones}
      </Text>
      <Phones />

      <SectionLabel>{C.privacy}</SectionLabel>
      <Group>
        <MenuRow icon="info" tone="gy" label={C.privacyPolicy} comingSoon />
        <MenuRow icon="file" tone="gy" label={C.downloadData} comingSoon />
        <MenuRow icon="trash" tone="rd" label={C.deleteAccount} danger comingSoon />
      </Group>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hint: { paddingHorizontal: 4, marginTop: 6 },
});
