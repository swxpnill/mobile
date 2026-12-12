import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSession } from '../auth/session';
import { MORE_COPY } from '../copy/more';
import { notSent, useSyncStatus } from '../offline/useSync';
import { Group, Row, Text } from '../ui';
import { SignOutGuardSheet } from './supervisor/SignOutGuardSheet';
import { weights } from './supervisor/usePlantTitle';

/**
 * Plain red "Sign out" row in its own group; ignores repeat taps while signing out. With weights
 * not sent yet (waiting, or refused and held for the owner) it says so and opens the guard sheet
 * instead (Ruling 11).
 */
export function SignOutRow() {
  const [busy, setBusy] = useState(false);
  const [guard, setGuard] = useState(false);
  const pending = useSyncStatus(notSent);
  const note = pending > 0 ? `${weights(pending)} not sent yet` : undefined;

  function signOut() {
    if (busy) return;
    setBusy(true);
    setGuard(false);
    void useSession
      .getState()
      .signOut()
      .finally(() => setBusy(false));
  }

  return (
    <>
      <Group>
        <Row
          accessibilityLabel={note ? `${MORE_COPY.signOut}, ${note}` : MORE_COPY.signOut}
          onPress={() => (pending > 0 ? setGuard(true) : signOut())}
        >
          <View style={styles.center}>
            <Text weight="semibold" color="dgt">
              {MORE_COPY.signOut}
            </Text>
            {note ? <Text variant="caption">{note}</Text> : null}
          </View>
        </Row>
      </Group>
      <SignOutGuardSheet visible={guard} onClose={() => setGuard(false)} onConfirm={signOut} />
    </>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center' },
});
