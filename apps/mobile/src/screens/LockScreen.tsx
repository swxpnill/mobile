import { useEffect, useState } from 'react';
import { AppState, BackHandler, StyleSheet, View } from 'react-native';
import { useSession } from '../auth/session';
import { readPerson } from '../auth/unlock/storage';
import { useUnlock } from '../auth/unlock/store';
import { maskedMobile, unlockCopy } from '../copy/unlock';
import { useTheme } from '../theme/ThemeProvider';
import { Button, Screen, Text } from '../ui';
import { Brand } from './Brand';
import { PinScreen } from './unlock/PinScreen';
import { SetPhoneLockScreen } from './unlock/SetPhoneLockScreen';

/**
 * Canvas 58 (TON-62 PR 2): every cold start and every auto-lock. Tonnage unlocks the way the phone
 * does (face, fingerprint or the phone's PIN); without a phone lock, a money role must set one.
 */
export function LockScreen() {
  const phase = useUnlock((s) => s.phase);
  const [who, setWho] = useState<{ first: string | null; masked: string | null }>({ first: null, masked: null });

  useEffect(() => {
    void readPerson().then((p) =>
      setWho({ first: p?.name?.trim().split(/\s+/)[0] ?? null, masked: maskedMobile(p?.mobile ?? null) }),
    );
    void useUnlock.getState().evaluate(); // ask straight away; the buttons are for retry and fallback
  }, []);

  useEffect(() => {
    // Back from the phone's settings: a lock may exist now. Only then, so a cancelled prompt (which
    // also brings the app back to the foreground) never re-prompts in a loop.
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && useUnlock.getState().phase === 'set_phone_lock') void useUnlock.getState().evaluate();
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    // Android back must not reach the app underneath the lock.
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, []);

  const { t } = useTheme();
  if (phase === 'set_phone_lock') return <SetPhoneLockScreen />;
  if (phase === 'pin') return <PinScreen greeting={unlockCopy.welcome(who.first)} />;
  const line =
    phase === 'lockout' ? unlockCopy.lockout : phase === 'error' ? unlockCopy.failed : null;
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: t.bg }]} accessibilityViewIsModal>
      <Screen scroll={false} contentStyle={styles.content}>
        <Brand />
        <View style={styles.intro}>
          <Text variant="title" accessibilityRole="header">
            {unlockCopy.welcome(who.first)}
          </Text>
          {who.masked ? <Text color="tx2">{who.masked}</Text> : null}
          <Text color="tx2" style={styles.lead}>
            {unlockCopy.lead}
          </Text>
          {line ? (
            <Text color="dgt" accessibilityLiveRegion="polite">
              {line}
            </Text>
          ) : null}
        </View>
        <View style={styles.spacer} />
        <View style={styles.actions}>
          <Button onPress={() => void useUnlock.getState().unlockWithPhone()} disabled={phase === 'prompting'}>
            {unlockCopy.unlock}
          </Button>
          <Button variant="secondary" onPress={() => void useSession.getState().signOut()}>
            {unlockCopy.signInWithPassword}
          </Button>
        </View>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingTop: 56 },
  intro: { marginTop: 64, gap: 8 },
  lead: { fontSize: 15, lineHeight: 22 },
  spacer: { flex: 1 },
  actions: { gap: 10 },
});
