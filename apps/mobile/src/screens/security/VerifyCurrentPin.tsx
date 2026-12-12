import { PIN_LENGTH } from '@tonnage/shared';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { checkPin } from '../../auth/unlock/tonnagePin';
import { unlockCopy } from '../../copy/unlock';
import { useTheme } from '../../theme/ThemeProvider';
import { Button, Screen, Text } from '../../ui';
import { PinPad } from '../unlock/PinPad';

/** Change Tonnage PIN, step 1: the current PIN (five wrong tries sign the phone out, as at unlock). */
export function VerifyCurrentPin({ onOk, onCancel }: { onOk(): void; onCancel(): void }) {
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
          {unlockCopy.security.currentPin}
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
  pin: { paddingHorizontal: 24, paddingTop: 56, gap: 24 },
});
