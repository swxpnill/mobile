import { Pressable, StyleSheet, View } from 'react-native';
import { unlockCopy } from '../../copy/unlock';
import { useTheme } from '../../theme/ThemeProvider';
import { Text } from '../../ui';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'] as const;

/** Four dots and a large number pad (keys at least 56 dp). The dots announce progress to TalkBack. */
export function PinPad({
  length,
  onDigit,
  onDelete,
  disabled,
}: {
  length: number;
  onDigit(d: string): void;
  onDelete(): void;
  disabled?: boolean;
}) {
  const { t } = useTheme();
  return (
    <View style={styles.wrap}>
      <View
        style={styles.dots}
        accessible
        accessibilityLabel={length > 0 ? unlockCopy.digitEntered(length) : unlockCopy.pinEnter}
        accessibilityLiveRegion="polite"
      >
        {[0, 1, 2, 3].map((i) => (
          <View
            key={i}
            style={[styles.dot, { borderColor: t.tx2, backgroundColor: i < length ? t.tx : 'transparent' }]}
          />
        ))}
      </View>
      <View style={styles.grid}>
        {KEYS.map((k, i) =>
          k === '' ? (
            <View key={i} style={styles.key} />
          ) : (
            <Pressable
              key={i}
              accessibilityRole="button"
              accessibilityLabel={k === 'del' ? unlockCopy.deleteDigit : k}
              disabled={disabled}
              onPress={() => (k === 'del' ? onDelete() : onDigit(k))}
              style={({ pressed }) => [styles.key, { backgroundColor: pressed ? t.act : t.ctl }]}
            >
              <Text variant="title" color="tx">
                {k === 'del' ? '⌫' : k}
              </Text>
            </Pressable>
          ),
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: 24 },
  dots: { flexDirection: 'row', gap: 16, minHeight: 44, alignItems: 'center' },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', width: 3 * 76 + 2 * 12, gap: 12 },
  key: { width: 76, minHeight: 56, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
});
