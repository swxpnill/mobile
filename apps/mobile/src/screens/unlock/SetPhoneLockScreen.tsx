import { Linking, StyleSheet, View } from 'react-native';
import { useSession } from '../../auth/session';
import { unlockCopy } from '../../copy/unlock';
import { useTheme } from '../../theme/ThemeProvider';
import { Button, Screen, Text } from '../../ui';
import { Brand } from '../Brand';

/** Opens Android's screen-lock settings; falls back to this app's settings page. */
async function openSecuritySettings(): Promise<void> {
  try {
    await Linking.sendIntent('android.settings.SECURITY_SETTINGS');
  } catch {
    await Linking.openSettings();
  }
}

/**
 * TON-62 PR 2: owner and city staff see prices and payments, so their phone must have a screen
 * lock. Checked again whenever the app comes back to the foreground (see LockScreen).
 */
export function SetPhoneLockScreen() {
  const { t } = useTheme();
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: t.bg }]} accessibilityViewIsModal>
      <Screen scroll={false} contentStyle={styles.content}>
        <Brand />
        <View style={styles.intro}>
          <Text variant="title" accessibilityRole="header">
            {unlockCopy.setLockTitle}
          </Text>
          <Text color="tx2" style={styles.lead}>
            {unlockCopy.setLockBody}
          </Text>
          <Text color="tx2">{unlockCopy.setLockHint}</Text>
        </View>
        <View style={styles.spacer} />
        <View style={styles.actions}>
          <Button onPress={() => void openSecuritySettings()}>{unlockCopy.openSettings}</Button>
          <Button variant="secondary" onPress={() => void useSession.getState().signOut()}>
            {unlockCopy.signOut}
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
