import { can } from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { useCompanies } from '../../api/hooks/companies';
import { useMe } from '../../api/hooks/me';
import { useSetup } from '../../api/hooks/setup';
import { setupCopy } from '../../copy/setup';
import { useTheme } from '../../theme/ThemeProvider';
import { EmptyState, Group, Icon, Row, Text } from '../../ui';
import { ContinueSetupRow } from '../setup/FirstRunEmpty';
import { stepHref } from '../setup/stepRoutes';

/**
 * Canvas board 38 / screen 54: no orders yet. Booking roles see why and the next step; the owner
 * also sees the setup checklist, the same 7 steps as Home's card (TON-62 PR 3a).
 */
export function FirstRun({ canCreate }: { canCreate: boolean }) {
  const router = useRouter();
  const { t } = useTheme();
  const { data: me } = useMe();
  const setup = useSetup().data;
  const { data: companies } = useCompanies();
  const owner = me ? can(me.role, 'settings.manage') : false;

  if (!canCreate) {
    return <EmptyState icon="orders" title="No orders yet" body="Orders for your plant show here as soon as they are booked." />;
  }
  const waiting = setup?.steps.find((s) => s.key === 'firstOrder')?.waitingFor ?? [];
  const missing = waiting[0];
  const firstCompanyId = (companies ?? []).find((c) => c.active)?.id ?? null;
  // A business created by sign-up and still in setup: steps open with their guide (PR 3b).
  const guided = owner && !!setup?.offered && !setup.complete;
  const go = (key: Parameters<typeof stepHref>[0]) => {
    const href = setup ? stepHref(key, setup, firstCompanyId, { guide: guided }) : null;
    if (href) router.push(href);
  };

  return (
    <View style={styles.wrap}>
      <EmptyState
        icon="orders"
        title="No orders yet"
        body={missing ? 'Needs a product and a customer first.' : 'Book your first order. It splits by company on its own.'}
        actions={
          missing
            ? [{ label: setupCopy.steps[missing].label, onPress: () => go(missing) }]
            : [{ label: 'Create first order', onPress: () => (guided ? go('firstOrder') : router.push('/order-form')) }]
        }
      />
      {owner && setup?.offered && !setup.complete ? (
        <Group>
          <ContinueSetupRow />
        </Group>
      ) : null}
      {owner && setup && !setup.offered ? (
        <>
          <Text variant="overline">{`Getting set up · ${setup.doneCount} of 7 done`}</Text>
          <Group>
            {setup.steps.map((s, i) => {
              const done = s.state !== 'todo';
              const label = setupCopy.steps[s.key].label;
              return (
                <Row key={s.key} onPress={done ? undefined : () => go(s.key)} accessibilityLabel={`${label}${done ? ', done' : ''}`}>
                  <View style={[styles.mark, { backgroundColor: done ? t.oks : t.ctl }]}>
                    {done ? <Icon name="check" size={14} color={t.okt} /> : <Text variant="caption" weight="semibold">{String(i + 1)}</Text>}
                  </View>
                  <Text weight="medium" color={done ? 'tx2' : 'tx'} style={styles.fill}>
                    {label}
                  </Text>
                  {done ? null : <Icon name="chevronRight" size={18} color={t.tx3} />}
                </Row>
              );
            })}
          </Group>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  mark: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  fill: { flex: 1, minWidth: 0 },
});
