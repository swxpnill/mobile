import type { SetupStep } from '@tonnage/shared';
import { Pressable, StyleSheet, View } from 'react-native';
import { setupCopy } from '../../copy/setup';
import { useTheme } from '../../theme/ThemeProvider';
import { Icon, Text } from '../../ui';

/**
 * One row of the setup card (canvas SetupHome): done (ticked, struck through, what was added),
 * the next step (highlighted, Start), skipped ("Skipped · Add later"), waiting, or to do.
 */
export function SetupStepRow({
  step,
  index,
  isNext,
  onOpen,
  onSkip,
  onAddLater,
}: {
  step: SetupStep;
  index: number;
  isNext: boolean;
  /** Null when the step cannot start yet. */
  onOpen: (() => void) | null;
  onSkip?: () => void;
  onAddLater?: () => void;
}) {
  const { t } = useTheme();
  const c = setupCopy.steps[step.key];
  const done = step.state === 'done';
  const skipped = step.state === 'skipped';
  const waiting = !done && !skipped && step.waitingFor.length > 0;
  const sub = done
    ? step.summary
    : skipped
      ? setupCopy.skipped
      : waiting
        ? step.key === 'plant'
          ? setupCopy.waitingCompany
          : setupCopy.waiting
        : c.hint;

  const mark = (
    <View
      style={[
        styles.mark,
        done ? { backgroundColor: t.oks } : isNext ? { backgroundColor: t.inv } : { borderWidth: 1.5, borderColor: t.bd2 },
      ]}
    >
      {done ? (
        <Icon name="check" size={14} color={t.okt} />
      ) : (
        <Text variant="caption" weight="semibold" color={isNext ? 'invtx' : 'tx3'}>
          {String(index + 1)}
        </Text>
      )}
    </View>
  );
  const text = (
    <View style={styles.fill}>
      <Text weight={isNext ? 'semibold' : 'medium'} color={done ? 'tx3' : 'tx'} style={done ? styles.struck : undefined}>
        {c.label}
      </Text>
      {sub ? <Text variant="caption">{sub}</Text> : null}
    </View>
  );

  if (isNext && onOpen) {
    return (
      <View style={[styles.row, styles.next, { backgroundColor: t.brs }]}>
        {mark}
        {text}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${setupCopy.start}: ${c.label}`}
          onPress={onOpen}
          style={({ pressed }) => [styles.go, { backgroundColor: pressed ? t.brt : t.inv }]}
        >
          <Text weight="semibold" color="invtx">
            {setupCopy.start}
          </Text>
        </Pressable>
      </View>
    );
  }
  const tappable = !done && !waiting && (skipped ? onAddLater !== undefined : onOpen !== null);
  const spoken = skipped ? `Add later: ${c.label}` : `${c.label}${done ? ', done' : ''}${sub ? `. ${sub}` : ''}`;
  return (
    <View style={styles.row}>
      {tappable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={spoken}
          onPress={skipped ? onAddLater : (onOpen ?? undefined)}
          style={({ pressed }) => [styles.press, pressed ? { backgroundColor: t.act } : null]}
        >
          {mark}
          {text}
        </Pressable>
      ) : (
        // Done or waiting: read as one item, nothing to press.
        <View style={styles.press} accessible accessibilityLabel={spoken}>
          {mark}
          {text}
        </View>
      )}
      {step.skippable && step.state === 'todo' && onSkip ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${setupCopy.skip}: ${c.label}`}
          onPress={onSkip}
          hitSlop={8}
          style={styles.skip}
        >
          <Text variant="caption" weight="medium" color="tx2">
            {setupCopy.skip}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, paddingHorizontal: 8 },
  press: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 10, borderRadius: 14 },
  next: { marginHorizontal: 0, borderRadius: 14, paddingVertical: 10, paddingHorizontal: 18, gap: 12 },
  mark: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  fill: { flex: 1, minWidth: 0, gap: 2 },
  struck: { textDecorationLine: 'line-through' },
  go: { minHeight: 44, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  skip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
});
