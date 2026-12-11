import { PIN_LENGTH } from '@tonnage/shared';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSession } from '../../auth/session';
import { useUnlock } from '../../auth/unlock/store';
import { checkPin, deletePin } from '../../auth/unlock/tonnagePin';
import { unlockCopy } from '../../copy/unlock';
import { useTheme } from '../../theme/ThemeProvider';
import { Button, Screen, Text } from '../../ui';
import { PinPad } from './PinPad';

/** The lock screen for a Tonnage PIN (plant roles on phones without a screen lock). */
export function PinScreen({ greeting }: { greeting: string }) {
  const { t } = useTheme();
  const [typed, setTyped] = useState('');
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);

  const submit = async (pin: string) => {
    setBusy(true);
    const r = await checkPin(pin);
    setBusy(false);
    if (r === 'ok') {
      await useSession.getState().unlock();
      return;
    }
    if (r === 'wiped') {
      useUnlock.setState({ notice: unlockCopy.wiped });
      return;
    }
    setLine(unlockCopy.triesLeft(r.wrong));
  };

  const onDigit = (d: string) => {
    const next = typed + d;
    if (next.length < PIN_LENGTH) {
      setTyped(next);
      return;
    }
    setTyped('');
    void submit(next);
  };

  if (forgot) {
    return (
      <View style={[StyleSheet.absoluteFill, { backgroundColor: t.bg }]} accessibilityViewIsModal>
        <Screen scroll={false} contentStyle={styles.content}>
          <View style={styles.intro}>
            <Text variant="title" accessibilityRole="header">
              {unlockCopy.forgotTitle}
            </Text>
            <Text color="tx2">{unlockCopy.forgotBody}</Text>
          </View>
          <View style={styles.actions}>
            <Button
              onPress={async () => {
                // Signing in again is the proof of identity; a new PIN is set right after it.
                await deletePin();
                await useSession.getState().signOut();
              }}
            >
              {unlockCopy.forgotGo}
            </Button>
            <Button variant="secondary" onPress={() => setForgot(false)}>
              {unlockCopy.cancel}
            </Button>
          </View>
        </Screen>
      </View>
    );
  }

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: t.bg }]} accessibilityViewIsModal>
      <Screen scroll={false} contentStyle={styles.content}>
        <View style={styles.intro}>
          <Text variant="title" accessibilityRole="header">
            {greeting}
          </Text>
          <Text color="tx2">{busy ? unlockCopy.checking : unlockCopy.pinEnter}</Text>
          {line ? (
            <Text color="dgt" accessibilityLiveRegion="polite">
              {line}
            </Text>
          ) : null}
        </View>
        <PinPad
          length={typed.length}
          onDigit={onDigit}
          onDelete={() => setTyped((s) => s.slice(0, -1))}
          disabled={busy}
        />
        <Button variant="secondary" onPress={() => setForgot(true)}>
          {unlockCopy.forgotPin}
        </Button>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingTop: 56, gap: 28 },
  intro: { gap: 8 },
  actions: { gap: 10 },
});
