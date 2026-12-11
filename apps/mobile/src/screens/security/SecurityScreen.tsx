import { type AutoLockMs, NetworkError, PIN_LENGTH, type Device } from '@tonnage/shared';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useDevices, useSignOutDevice } from '../../api/hooks/devices';
import { useSession } from '../../auth/session';
import { getAutoLockMs, setAutoLockMs } from '../../auth/unlock/autoLock';
import { useConfirmIdentity } from '../../auth/unlock/confirmIdentity';
import { phoneSecurity } from '../../auth/unlock/phoneLock';
import { checkPin, hasPin } from '../../auth/unlock/tonnagePin';
import { unlockCopy } from '../../copy/unlock';
import { relativeTime } from '../../format/time';
import { useTheme } from '../../theme/ThemeProvider';
import { Button, ChoiceRow, ConfirmSheet, Group, IconTile, MenuRow, Row, Screen, SectionLabel, Text } from '../../ui';
import { BackHeader } from '../admin/parts';
import { messageFor } from '../messages';
import { PinPad } from '../unlock/PinPad';
import { SetPinScreen } from '../unlock/SetPinScreen';
import { readPerson } from '../../auth/unlock/storage';
import { AccountGroup } from './AccountGroup';

const C = unlockCopy.security;

/**
 * Screen 59 (TON-62 PR 2): the account (email, mobile, Change password; TON-65), how this phone
 * unlocks, auto-lock, the Tonnage PIN (plant roles on a phone without a screen lock), signed-in
 * phones with Sign out each, and Sign out of this phone.
 */
export function SecurityScreen() {
  const [method, setMethod] = useState<'phone' | 'pin' | null>(null);
  const [autoLock, setAutoLock] = useState<AutoLockMs | null>(null);
  const [changing, setChanging] = useState<'verify' | 'set' | null>(null);
  const [mobile, setMobile] = useState('');
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    void (async () => {
      const [security, pin] = await Promise.all([phoneSecurity(), hasPin()]);
      setMethod(security === 'none' && pin ? 'pin' : 'phone');
      setAutoLock(await getAutoLockMs());
      setMobile((await readPerson())?.mobile ?? '');
    })();
  }, []);

  if (changing === 'verify') return <VerifyCurrentPin onOk={() => setChanging('set')} onCancel={() => setChanging(null)} />;
  if (changing === 'set') return <SetPinScreen mobile={mobile} onDone={() => setChanging(null)} />;

  return (
    <Screen title={C.title} header={<BackHeader />}>
      <AccountGroup />
      <SectionLabel>{C.unlocksWith}</SectionLabel>
      <Group>
        <Row>
          <IconTile icon="shield" tone="te" size={32} />
          <View style={styles.fill}>
            <Text weight="medium">{method === 'pin' ? C.tonnagePin : method === 'phone' ? C.phoneLock : ' '}</Text>
            {method === 'pin' ? (
              <Text variant="caption" color="wnt">
                {C.pinWarning}
              </Text>
            ) : null}
          </View>
        </Row>
        {method === 'pin' ? <MenuRow icon="lock" tone="bl" label={C.changePin} onPress={() => setChanging('verify')} /> : null}
      </Group>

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

      <SectionLabel>{C.phones}</SectionLabel>
      <Phones />

      <View style={styles.signOut}>
        <Button variant="danger" onPress={() => setSigningOut(true)}>
          {C.signOutHere}
        </Button>
      </View>
      <ConfirmSheet
        visible={signingOut}
        title={C.signOutTitle}
        body={C.signOutBody}
        confirmLabel={C.signOutYes}
        danger
        onConfirm={() => {
          setSigningOut(false);
          void useSession.getState().signOut();
        }}
        onCancel={() => setSigningOut(false)}
      />
    </Screen>
  );
}

function Phones() {
  const devices = useDevices();
  const signOut = useSignOutDevice();
  const confirm = useConfirmIdentity();
  const [error, setError] = useState<string | null>(null);

  if (devices.error) {
    return (
      <Group>
        <Row>
          <Text color="tx2">{devices.error instanceof NetworkError ? C.offline : messageFor(devices.error)}</Text>
        </Row>
      </Group>
    );
  }
  const items = [...(devices.data?.items ?? [])].sort((a, b) => Number(b.current) - Number(a.current));
  const out = async (d: Device) => {
    setError(null);
    if (!(await confirm(unlockCopy.confirm.signOutPhone))) {
      setError(unlockCopy.confirm.notConfirmed);
      return;
    }
    try {
      await signOut.mutateAsync(d.id);
    } catch (e) {
      setError(messageFor(e));
    }
  };
  return (
    <>
      <Group>
        {items.map((d) => {
          const name = d.name ?? C.unnamedPhone;
          return (
            <Row key={d.id}>
              <IconTile icon="phone" tone="gr" size={32} />
              <View style={styles.fill}>
                <Text weight="medium">{name}</Text>
                <Text variant="caption" color="tx2">
                  {d.current ? C.thisPhone : C.lastUsed(relativeTime(d.lastSeenAt, Date.now()))}
                </Text>
              </View>
              {d.current ? null : (
                <Button
                  variant="secondary"
                  accessibilityLabel={C.signOutPhone(name)}
                  disabled={signOut.isPending}
                  onPress={() => void out(d)}
                >
                  {unlockCopy.signOut}
                </Button>
              )}
            </Row>
          );
        })}
      </Group>
      {error ? (
        <Text color="dgt" accessibilityRole="alert" style={styles.hint}>
          {error}
        </Text>
      ) : null}
    </>
  );
}

/** Change Tonnage PIN, step 1: the current PIN (five wrong tries sign the phone out, as at unlock). */
function VerifyCurrentPin({ onOk, onCancel }: { onOk(): void; onCancel(): void }) {
  const { t } = useTheme();
  const [typed, setTyped] = useState('');
  const [line, setLine] = useState<string | null>(null);
  const onDigit = (d: string) => {
    const next = typed + d;
    if (next.length < PIN_LENGTH) {
      setTyped(next);
      return;
    }
    setTyped('');
    void checkPin(next).then((r) => {
      if (r === 'ok') onOk();
      else if (r !== 'wiped') setLine(unlockCopy.triesLeft(r.wrong));
    });
  };
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: t.bg }]} accessibilityViewIsModal>
      <Screen scroll={false} contentStyle={styles.pin}>
        <Text variant="title" accessibilityRole="header">
          {C.currentPin}
        </Text>
        {line ? (
          <Text color="dgt" accessibilityLiveRegion="polite">
            {line}
          </Text>
        ) : null}
        <PinPad length={typed.length} onDigit={onDigit} onDelete={() => setTyped((s) => s.slice(0, -1))} />
        <Button variant="secondary" onPress={onCancel}>
          {unlockCopy.cancel}
        </Button>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, gap: 2 },
  hint: { paddingHorizontal: 4, marginTop: 6 },
  signOut: { marginTop: 24 },
  pin: { paddingHorizontal: 24, paddingTop: 56, gap: 24 },
});
