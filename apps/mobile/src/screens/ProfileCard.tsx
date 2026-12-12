import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useMe } from '../api/hooks/me';
import { ROLE_LABEL } from '../nav/roles';
import { useTheme } from '../theme/ThemeProvider';
import { Icon, initials, Text } from '../ui';

/** More header: initials tile, name, "{Role} · {Business}". The whole card opens Profile. */
export function ProfileCard() {
  const { t } = useTheme();
  const router = useRouter();
  const { data: me } = useMe();
  if (!me) return null;
  const line = `${ROLE_LABEL[me.role]} · ${me.tenant.name}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${me.name}, ${line}`}
      onPress={() => router.push('/profile')}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: pressed ? t.act : t.card, borderColor: t.bd },
      ]}
    >
      <View style={[styles.avatar, { backgroundColor: t.brs }]}>
        <Text weight="semibold" color="brt">
          {initials(me.name)}
        </Text>
      </View>
      <View style={styles.fill}>
        <Text weight="semibold" style={{ fontSize: 16 }}>
          {me.name}
        </Text>
        <Text variant="caption">{line}</Text>
      </View>
      <Icon name="chevronRight" size={18} color={t.tx3} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: 1,
    minHeight: 56,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
