import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH, unitBarColor } from '../../theme/tokens';
import { Icon, Text } from '../../ui';

/** The four unit colours, in slot order (canvas 53 swatches). */
export const COLOUR_NAMES = ['blue', 'violet', 'teal', 'amber'] as const;

/**
 * A company's colour (TON-62 PR 3b): Automatic, or one of the four unit colour slots. A radio
 * group; the chosen swatch is ringed.
 */
export function ColourPicker({ value, onChange }: { value: number | null; onChange(v: number | null): void }) {
  const { t, scheme } = useTheme();
  const ring = (on: boolean, color: string) =>
    on ? { borderColor: color, borderWidth: 2 } : { borderColor: 'transparent', borderWidth: 2 };
  return (
    <View style={styles.wrap}>
      <Text weight="medium" color="tx2" style={styles.label}>
        Colour
      </Text>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Colour">
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel="Automatic colour"
          accessibilityState={{ checked: value === null }}
          onPress={() => onChange(null)}
          style={[styles.auto, { backgroundColor: t.ctl }, ring(value === null, t.inv)]}
        >
          <Text weight="medium" style={styles.autoText}>
            Automatic
          </Text>
        </Pressable>
        {COLOUR_NAMES.map((name, slot) => {
          const color = unitBarColor(slot, scheme);
          const on = value === slot;
          return (
            <Pressable
              key={name}
              accessibilityRole="radio"
              accessibilityLabel={`Colour ${slot + 1} (${name})`}
              accessibilityState={{ checked: on }}
              onPress={() => onChange(slot)}
              style={[styles.swatchHit, ring(on, color)]}
            >
              <View style={[styles.swatch, { backgroundColor: color }]}>
                {on ? <Icon name="check" size={16} color={t.invtx} strokeWidth={2.5} /> : null}
              </View>
            </Pressable>
          );
        })}
      </View>
      <Text variant="caption">Optional. Tells units apart on Home, Orders and Dispatch.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  label: { fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  auto: { minHeight: MIN_TOUCH, paddingHorizontal: 14, borderRadius: 22, justifyContent: 'center' },
  autoText: { fontSize: 13 },
  swatchHit: { width: MIN_TOUCH, height: MIN_TOUCH, borderRadius: MIN_TOUCH / 2, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
});
