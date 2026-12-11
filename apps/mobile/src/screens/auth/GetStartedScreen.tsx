import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { showGoogleButton } from '../../auth/googleSignIn';
import { AUTH_COPY } from '../../copy/auth';
import { useTheme } from '../../theme/ThemeProvider';
import { Button, Screen, Text } from '../../ui';
import { Brand } from '../Brand';

const C = AUTH_COPY.getStarted;

/**
 * Board 47, the signed-out entry: create an account (owners, and staff with the email their owner
 * invited) or sign in. Google appears only when `showGoogleButton()` allows it (TON-65 PR 3).
 */
export function GetStartedScreen() {
  const router = useRouter();
  const { t } = useTheme();
  return (
    <Screen contentStyle={styles.content}>
      <Brand />
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2" style={styles.lead}>
          {C.lead}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button onPress={() => router.push('/create-account')}>{C.create}</Button>
        <Button variant="secondary" onPress={() => router.push('/sign-in')}>
          {C.signIn}
        </Button>
        {/* Wired by the Google task (TON-65 PR 3); `showGoogleButton()` is false until then. */}
        {showGoogleButton() ? (
          <Button variant="secondary" onPress={() => undefined}>
            {AUTH_COPY.google}
          </Button>
        ) : null}
      </View>
      <View style={[styles.points, { backgroundColor: t.card, borderColor: t.bd }]}>
        {C.points.map(([lead, rest], i) => (
          <View key={lead} style={styles.point}>
            <View
              style={[styles.number, { backgroundColor: t.brs }]}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <Text variant="caption" weight="semibold" color="brt">
                {String(i + 1)}
              </Text>
            </View>
            <Text color="tx2" style={styles.pointText}>
              <Text weight="semibold">{lead}</Text> {rest}
            </Text>
          </View>
        ))}
      </View>
      <View style={styles.spacer} />
      <Text variant="caption" style={styles.terms}>
        {AUTH_COPY.terms}
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 24, paddingTop: 56, paddingBottom: 24, gap: 24 },
  intro: { marginTop: 16, gap: 8 },
  lead: { fontSize: 15, lineHeight: 22 },
  actions: { gap: 12 },
  points: { gap: 14, padding: 18, borderRadius: 16, borderWidth: 1 },
  point: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  number: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pointText: { flex: 1 },
  spacer: { flex: 1, minHeight: 8 },
  terms: { textAlign: 'center', paddingHorizontal: 8 },
});
