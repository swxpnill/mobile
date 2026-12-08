import { useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { Brand } from '../../screens/Brand';
import { useTheme } from '../../theme/ThemeProvider';

/**
 * A plain cover while Tonnage is leaving the screen (TON-62 PR 2): Android snapshots the app for
 * recent apps on `background`, before any lock can mount, so prices and names never show there.
 */
export function PrivacyCover() {
  const { t } = useTheme();
  const [away, setAway] = useState(false);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAway(s === 'background' || s === 'inactive'));
    return () => sub.remove();
  }, []);
  if (!away) return null;
  return (
    <View
      testID="privacy-cover"
      style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: t.bg }]}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <Brand />
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { alignItems: 'center', justifyContent: 'center' },
});
