import { formatMobile, type Membership } from '@tonnage/shared';
import { useNavigation, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSessionInfo } from '../../api/hooks/session';
import { useSession } from '../../auth/session';
import { ACCOUNT_COPY } from '../../copy/account';
import { freshStartOn } from '../../nav/freshStart';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH } from '../../theme/tokens';
import { Group, Header, Icon, Screen, Text } from '../../ui';
import { LoadingScreen } from '../Loading';
import { messageFor } from '../messages';
import { BusinessRow } from './BusinessRow';
import { landIn } from './enter';

const C = ACCOUNT_COPY.choose;

/**
 * Canvas 51. `choose`: after sign-in with several businesses (Sign out below). `switch`: from
 * Profile or More while in a business (Back; the new business starts on fresh tabs).
 */
export function ChooseBusinessScreen({ mode = 'choose' }: { mode?: 'choose' | 'switch' }) {
  const router = useRouter();
  const navigation = useNavigation();
  const { t } = useTheme();
  const info = useSessionInfo();
  const current = useSession((s) => s.tenantId);
  const [busy, setBusy] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  async function choose(m: Membership) {
    if (mode === 'switch' && m.tenantId === current) {
      router.back();
      return;
    }
    setBusy(m.tenantId);
    setError(undefined);
    try {
      await useSession.getState().chooseTenant(m.tenantId);
      if (mode === 'switch') freshStartOn(navigation, m.role);
      else landIn(router, m.role);
    } catch (e) {
      setError(messageFor(e));
      setBusy(undefined);
    }
  }

  if (!info.data) return <LoadingScreen />;
  const { person, tenants } = info.data;
  // Sorted by the server: most recently used first. Only a business actually used is "Last used".
  const lastUsedId = tenants.find((m) => m.lastUsedAt !== null)?.tenantId;

  return (
    <Screen
      contentStyle={styles.content}
      header={mode === 'switch' ? <Header onBack={() => router.back()} /> : undefined}
    >
      <View style={styles.intro}>
        <Text variant="caption" style={styles.sub}>
          {C.signedInAs(formatMobile(person.mobile))}
        </Text>
        <Text variant="title" accessibilityRole="header">
          {mode === 'switch' ? C.switchTitle : C.title}
        </Text>
        {tenants.length > 1 ? <Text color="tx2">{C.lead(tenants.length)}</Text> : null}
      </View>
      <Group>
        {tenants.map((m) => (
          <BusinessRow
            key={m.tenantId}
            membership={m}
            lastUsed={m.tenantId === lastUsedId}
            onPress={() => void choose(m)}
            disabled={busy !== undefined}
          />
        ))}
      </Group>
      {error ? (
        <Text color="dgt" accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {error}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${C.createNew}. ${C.createNewText}`}
        onPress={() => router.push('/create-business')}
        style={({ pressed }) => [styles.create, { borderColor: t.bd2 }, pressed ? { backgroundColor: t.ctl } : null]}
      >
        <View style={[styles.plus, { backgroundColor: t.ctl }]}>
          <Icon name="plus" size={20} color={t.tx2} />
        </View>
        <View style={styles.fill}>
          <Text weight="semibold">{C.createNew}</Text>
          <Text variant="caption" style={styles.sub}>
            {C.createNewText}
          </Text>
        </View>
      </Pressable>
      {mode === 'choose' ? (
        <>
          <View style={styles.spacer} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={C.signOut}
            onPress={() => void useSession.getState().signOut()}
            style={styles.signOut}
          >
            <Text weight="semibold" color="tx2">
              {C.signOut}
            </Text>
          </Pressable>
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingTop: 24, gap: 22 },
  intro: { gap: 6 },
  sub: { fontSize: 13, lineHeight: 18 },
  fill: { flex: 1 },
  create: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 18, borderWidth: 1.5, borderStyle: 'dashed' },
  plus: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  spacer: { flex: 1, minHeight: 8 },
  signOut: { alignItems: 'center', justifyContent: 'center', minHeight: MIN_TOUCH },
});
