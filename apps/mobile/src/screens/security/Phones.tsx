import { type Device, NetworkError } from '@tonnage/shared';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useDevices, useSignOutDevice } from '../../api/hooks/devices';
import { useConfirmIdentity } from '../../auth/unlock/confirmIdentity';
import { unlockCopy } from '../../copy/unlock';
import { relativeTime } from '../../format/time';
import { Button, Group, IconTile, Row, Text } from '../../ui';
import { messageFor } from '../messages';

const C = unlockCopy.security;

/** Signed-in phones, this phone first; Sign out on another asks Confirm it's you. */
export function Phones() {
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

const styles = StyleSheet.create({
  fill: { flex: 1, gap: 2 },
  hint: { paddingHorizontal: 4, marginTop: 6 },
});
