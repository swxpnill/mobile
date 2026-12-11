import { pinProblem, PIN_LENGTH } from '@tonnage/shared';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { savePin } from '../../auth/unlock/tonnagePin';
import { unlockCopy } from '../../copy/unlock';
import { useTheme } from '../../theme/ThemeProvider';
import { Screen, Text } from '../../ui';
import { PinPad } from './PinPad';

/**
 * Canvas 56 (TON-62 PR 2): a plant role whose phone has no screen lock sets a 4-digit Tonnage PIN,
 * right after signing in (or from Security → Change PIN). Weak PINs are refused with the reason.
 */
export function SetPinScreen({
  mobile,
  onDone,
  iterations,
}: {
  mobile: string;
  onDone(): void;
  /** Tests only: a cheap hash. */
  iterations?: number;
}) {
  const { t } = useTheme();
  const [first, setFirst] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const complete = async (pin: string) => {
    if (first === null) {
      const problem = pinProblem(pin, mobile);
      if (problem) {
        setLine(unlockCopy.pinProblems[problem]);
        return;
      }
      setFirst(pin);
      setLine(null);
      return;
    }
    if (pin !== first) {
      setFirst(null);
      setLine(unlockCopy.pinMismatch);
      return;
    }
    setBusy(true);
    await savePin(pin, iterations);
    onDone();
  };

  const onDigit = (d: string) => {
    const next = typed + d;
    if (next.length < PIN_LENGTH) {
      setTyped(next);
      return;
    }
    setTyped('');
    void complete(next);
  };

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: t.bg }]} accessibilityViewIsModal>
      <Screen scroll={false} contentStyle={styles.content}>
        <View style={styles.intro}>
          <Text variant="title" accessibilityRole="header">
            {first === null ? unlockCopy.pinSetTitle : unlockCopy.pinAgain}
          </Text>
          <Text color="tx2">{unlockCopy.pinSetLead}</Text>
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
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingTop: 56, gap: 32 },
  intro: { gap: 8 },
});
