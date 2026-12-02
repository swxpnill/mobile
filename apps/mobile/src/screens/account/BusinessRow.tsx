import { initialsOf, type Membership, type Role } from '@tonnage/shared';
import { Pressable, StyleSheet, View } from 'react-native';
import { ACCOUNT_COPY } from '../../copy/account';
import { ROLE_SHORT } from '../../nav/roles';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH, type Tokens } from '../../theme/tokens';
import { Badge, Icon, Text } from '../../ui';

/** Logo tile tint by role, as on canvas 51 (owner blue, city staff teal, plant roles amber). */
const TINT: Record<Role, { bg: keyof Tokens; fg: keyof Tokens }> = {
  owner: { bg: 'brs', fg: 'brt' },
  city_staff: { bg: 'tes', fg: 'te' },
  plant_head: { bg: 'wns', fg: 'wnt' },
  supervisor: { bg: 'wns', fg: 'wnt' },
};

/** The business's initials in a tinted rounded tile (canvas `.lg`). Decorative. */
export function BusinessLogo({ name, role, size = 44 }: { name: string; role: Role; size?: number }) {
  const { t } = useTheme();
  const c = TINT[role];
  return (
    <View
      style={[styles.logo, { width: size, height: size, borderRadius: size * 0.32, backgroundColor: t[c.bg] }]}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <Text weight="semibold" style={{ color: t[c.fg] }}>
        {initialsOf(name)}
      </Text>
    </View>
  );
}

/** "Owner · all units", "Supervisor · 1 plant". */
export function membershipLine(m: Pick<Membership, 'role' | 'plantIds'>): string {
  if (m.role === 'owner' || m.role === 'city_staff') return `${ROLE_SHORT[m.role]} · ${ACCOUNT_COPY.choose.allUnits}`;
  const n = m.plantIds.length;
  return `${ROLE_SHORT[m.role]} · ${n} ${n === 1 ? 'plant' : 'plants'}`;
}

/** One business on Choose business (canvas 51 `.row`): logo, name, "Last used", role line, chevron. */
export function BusinessRow({
  membership,
  lastUsed,
  onPress,
  disabled,
}: {
  membership: Membership;
  lastUsed: boolean;
  onPress(): void;
  disabled?: boolean;
}) {
  const { t } = useTheme();
  const line = membershipLine(membership);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${membership.tenantName}, ${line}${lastUsed ? `, ${ACCOUNT_COPY.choose.lastUsed}` : ''}`}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.ctl } : null]}
    >
      <BusinessLogo name={membership.tenantName} role={membership.role} />
      <View style={styles.fill}>
        <View style={styles.title}>
          <Text weight="semibold" style={styles.name} numberOfLines={1}>
            {membership.tenantName}
          </Text>
          {lastUsed ? <Badge kind="ok">{ACCOUNT_COPY.choose.lastUsed}</Badge> : null}
        </View>
        <Text variant="caption" style={styles.sub}>
          {line}
        </Text>
      </View>
      <Icon name="chevronRight" size={18} color={t.tx3} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  logo: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, minHeight: Math.max(76, MIN_TOUCH) },
  fill: { flex: 1, minWidth: 0 },
  title: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  name: { fontSize: 16, lineHeight: 22, flexShrink: 1 },
  sub: { fontSize: 13, lineHeight: 18 },
});
