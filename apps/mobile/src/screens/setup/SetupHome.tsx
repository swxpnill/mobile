import type { SetupStatus, SkippableStep } from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useCompanies } from '../../api/hooks/companies';
import { useMe } from '../../api/hooks/me';
import { useDismissSetup, useSkipStep, useUnskipStep } from '../../api/hooks/setup';
import { setupCopy } from '../../copy/setup';
import { istLongDate } from '../../format/time';
import { useTheme } from '../../theme/ThemeProvider';
import { Avatar, Icon, ProgressBar, Screen, Text, showToast } from '../../ui';
import { stepHref } from './stepRoutes';
import { SetupStepRow } from './SetupStepRow';

/**
 * Screen 52 (canvas SetupHome, TON-62 PR 3a): the owner of a new business sees the 7 steps that
 * make it ready, ticked from real data, until all are done or skipped or the guide is hidden.
 */
export function SetupHome({ status, onHidden }: { status: SetupStatus; onHidden(): void }) {
  const router = useRouter();
  const { t } = useTheme();
  const { data: me } = useMe();
  const { data: companies } = useCompanies();
  const skip = useSkipStep();
  const unskip = useUnskipStep();
  const dismiss = useDismissSetup();
  const business = me?.tenant.name ?? '';
  const firstCompanyId = (companies ?? []).find((c) => c.active)?.id ?? null;

  const open = (key: SetupStatus['steps'][number]['key']) => {
    // The card shows only for a business in setup, so every step opens with its guide (PR 3b).
    const href = stepHref(key, status, firstCompanyId, { guide: true });
    return href ? () => router.push(href) : null;
  };
  const hide = () => {
    dismiss.mutate(undefined, {
      onSuccess: onHidden,
      onError: () => showToast(setupCopy.hideFailed),
    });
  };

  return (
    <Screen edges={['top']}>
      <View style={styles.top}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Switch business — ${business}`}
          onPress={() => router.push('/switch-business')}
          style={({ pressed }) => [styles.pill, { backgroundColor: pressed ? t.act : t.card, borderColor: t.bd }]}
        >
          <Avatar name={business || '?'} tone="br" size={32} />
          <Text weight="medium">{business}</Text>
          <Icon name="chevronDown" size={16} color={t.tx3} />
        </Pressable>
        <View style={styles.fill} />
        <Pressable accessibilityRole="button" accessibilityLabel="Help" onPress={() => router.push('/help')} style={styles.icon}>
          <Icon name="info" size={22} color={t.tx2} />
        </Pressable>
        {me ? <Avatar name={me.name} tone="br" /> : null}
      </View>

      <View>
        <Text variant="caption" style={styles.date}>
          {istLongDate(Date.now())}
        </Text>
        <Text variant="title" accessibilityRole="header">
          {setupCopy.title(business)}
        </Text>
      </View>

      <View accessibilityLabel="Setup guide" style={[styles.card, { backgroundColor: t.card, borderColor: t.bd }]}>
        <View style={styles.head}>
          <View style={styles.headRow}>
            <Text weight="semibold" style={styles.cardTitle}>
              {setupCopy.card}
            </Text>
            <Text variant="caption" weight="medium">
              {setupCopy.doneOf(status.doneCount)}
            </Text>
          </View>
          <ProgressBar value={status.doneCount / status.total} label={setupCopy.card} />
          <Text variant="caption">{setupCopy.lead}</Text>
        </View>
        {status.steps.map((s, i) => (
          <SetupStepRow
            key={s.key}
            step={s}
            index={i}
            isNext={status.next === s.key}
            onOpen={open(s.key)}
            onSkip={s.skippable ? () => skip.mutate(s.key as SkippableStep) : undefined}
            onAddLater={
              s.skippable
                ? () => {
                    unskip.mutate(s.key as SkippableStep);
                    const go = open(s.key);
                    go?.();
                  }
                : undefined
            }
          />
        ))}
      </View>

      <Pressable accessibilityRole="button" onPress={hide} style={styles.hide} disabled={dismiss.isPending}>
        <Text variant="caption" weight="medium" color="tx2">
          {setupCopy.hide}
        </Text>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
    paddingLeft: 6,
    paddingRight: 14,
    borderRadius: 22,
    borderWidth: 1,
  },
  fill: { flex: 1 },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  date: { fontSize: 13 },
  card: { borderRadius: 20, borderWidth: 1, paddingBottom: 8, overflow: 'hidden' },
  head: { padding: 18, paddingBottom: 12, gap: 10 },
  headRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  cardTitle: { fontSize: 17 },
  hide: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
});
