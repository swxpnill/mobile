import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSessionInfo } from '../../api/hooks/session';
import { useSession } from '../../auth/session';
import { ACCOUNT_COPY, accountName } from '../../copy/account';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH, radius } from '../../theme/tokens';
import { Icon, IconTile, Screen, Text } from '../../ui';
import { messageFor } from '../messages';
import { routeOnward } from './enter';

const C = ACCOUNT_COPY.newHere;

/** Canvas 48: a signed-in account with no business and no invitation. */
export function NewHereScreen() {
  const router = useRouter();
  const { t } = useTheme();
  const info = useSessionInfo();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const account = info.data ? accountName(info.data.person) : '';

  async function checkAgain() {
    setChecking(true);
    setError(undefined);
    try {
      const r = await info.refetch();
      if (r.error) throw r.error;
      if (r.data && (r.data.invitations.length > 0 || r.data.tenants.length > 0)) await routeOnward(router, r.data);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setChecking(false);
    }
  }

  return (
    <Screen contentStyle={styles.content}>
      {account ? (
        <View style={[styles.verified, { backgroundColor: t.oks }]}>
          <Icon name="check" size={14} color={t.okt} />
          <Text variant="caption" weight="semibold" color="okt">
            {C.verified(account)}
          </Text>
        </View>
      ) : null}
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2">{C.lead}</Text>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${C.ownerTitle}. ${C.ownerText}`}
        onPress={() => router.push('/create-business')}
        style={({ pressed }) => [
          styles.card,
          { backgroundColor: t.card, borderColor: t.br, borderWidth: 1.5 },
          pressed ? { backgroundColor: t.ctl } : null,
        ]}
      >
        <IconTile icon="building" tone="bl" size={48} />
        <View style={styles.text}>
          <Text variant="heading" weight="semibold">
            {C.ownerTitle}
          </Text>
          <Text color="tx2">{C.ownerText}</Text>
        </View>
        <View style={styles.go}>
          <Text weight="semibold" color="brt">
            {C.ownerGo}
          </Text>
          <Icon name="arrowRight" size={16} color={t.brt} />
        </View>
      </Pressable>

      <View style={[styles.card, { backgroundColor: t.card, borderColor: t.bd, borderWidth: 1 }]}>
        <IconTile icon="mail" tone="vi" size={48} />
        <View style={styles.text}>
          <Text variant="heading" weight="semibold">
            {C.invitedTitle}
          </Text>
          <Text color="tx2">
            {C.invitedText[0]}
            <Text weight="semibold">{account}</Text>
            {C.invitedText[1]}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={C.checkAgain}
          accessibilityState={{ busy: checking, disabled: checking }}
          disabled={checking}
          onPress={() => void checkAgain()}
          style={styles.check}
        >
          <Icon name="refresh" size={16} color={t.brt} />
          <Text weight="semibold" color="brt">
            {C.checkAgain}
          </Text>
        </Pressable>
        {error ? (
          <Text color="dgt" accessibilityRole="alert" accessibilityLiveRegion="assertive">
            {error}
          </Text>
        ) : null}
      </View>

      <View style={styles.spacer} />
      <View style={styles.wrong}>
        <Text variant="caption">{C.otherEmail}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${C.otherEmail} ${C.signInWithIt}`}
          hitSlop={12}
          onPress={() => void useSession.getState().signOut()}
          style={styles.link}
        >
          <Text variant="caption" weight="semibold" color="brt">
            {C.signInWithIt}
          </Text>
        </Pressable>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingTop: 24, gap: 24 },
  verified: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 28,
    paddingHorizontal: 12,
    borderRadius: 14,
  },
  intro: { gap: 8 },
  card: { gap: 14, padding: 20, borderRadius: 20 },
  text: { gap: 4 },
  go: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  check: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: MIN_TOUCH, alignSelf: 'flex-start' },
  spacer: { flex: 1, minHeight: 8 },
  wrong: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 4 },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center', borderRadius: radius.control },
});
