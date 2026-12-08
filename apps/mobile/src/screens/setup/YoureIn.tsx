import { StyleSheet, View } from 'react-native';
import { setupCopy } from '../../copy/setup';
import { useTheme } from '../../theme/ThemeProvider';
import { Group, Icon, Row, Text } from '../../ui';

/** Shown while the person has nothing to do and has not taken their role's tour (spec §4.4). */
export function showYoureIn(i: { empty: boolean; tourDone: boolean }): boolean {
  return i.empty && !i.tourDone;
}

const ROLE_NAME = { supervisor: 'Supervisor', plant_head: 'Plant head' } as const;

/**
 * Screen 55 (canvas WaitingRole, TON-62 PR 3a): an invited supervisor or plant head with nothing
 * assigned sees that they are in, what will appear and when, and a one-minute tour.
 */
export function YoureIn({
  role,
  firstName,
  plantName,
  businessName,
  onTour,
}: {
  role: 'supervisor' | 'plant_head';
  firstName: string;
  plantName: string;
  businessName: string;
  onTour(): void;
}) {
  const { t } = useTheme();
  const c = setupCopy.youreIn;
  return (
    <View style={styles.wrap}>
      <View style={styles.hero}>
        <View style={[styles.tile, { backgroundColor: t.wns }]}>
          <Icon name={role === 'supervisor' ? 'truck' : 'orders'} size={36} color={t.wnt} />
        </View>
        <Text variant="heading" accessibilityRole="header" style={styles.center}>
          {c.title(firstName)}
        </Text>
        <Text color="tx2" style={[styles.center, styles.body]}>
          {role === 'supervisor' ? c.supervisorBody(plantName) : c.plantHeadBody(plantName)}
        </Text>
      </View>
      <Group>
        <Row accessibilityLabel={c.joined(businessName, ROLE_NAME[role])}>
          <View style={[styles.mark, { backgroundColor: t.oks }]}>
            <Icon name="check" size={16} color={t.okt} />
          </View>
          <Text style={styles.fill}>{c.joined(businessName, ROLE_NAME[role])}</Text>
        </Row>
        <Row onPress={onTour} accessibilityLabel={role === 'supervisor' ? c.supervisorTour : c.plantHeadTour}>
          <View style={[styles.mark, { backgroundColor: t.brs }]}>
            <Icon name="arrowRight" size={16} color={t.brt} />
          </View>
          <Text weight="medium" style={styles.fill}>
            {role === 'supervisor' ? c.supervisorTour : c.plantHeadTour}
          </Text>
          <Text variant="caption" weight="semibold" color="brt">
            Start
          </Text>
        </Row>
      </Group>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 18 },
  hero: { alignItems: 'center', gap: 10, paddingTop: 24, paddingHorizontal: 8 },
  tile: { width: 80, height: 80, borderRadius: 26, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  center: { textAlign: 'center' },
  body: { maxWidth: 300 },
  mark: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  fill: { flex: 1, minWidth: 0 },
});
