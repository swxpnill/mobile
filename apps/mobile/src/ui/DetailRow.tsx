import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { Icon } from './Icon';
import { Text } from './Text';

/**
 * A profile line: small muted label over the value, optional trailing node, chevron when pressable.
 * Spoken as "{label}, {value}, button" when pressable, "{label}, {value}" otherwise.
 */
export function DetailRow({
  label,
  value,
  onPress,
  trailing,
  accessibilityLabel,
}: {
  label: string;
  value: string;
  onPress?: () => void;
  trailing?: ReactNode;
  accessibilityLabel?: string;
}) {
  const { t } = useTheme();
  const body = (
    <>
      <View style={styles.text}>
        <Text variant="caption" color="tx3">
          {label}
        </Text>
        <Text style={styles.value} numberOfLines={1}>
          {value}
        </Text>
      </View>
      {trailing}
      {onPress ? <Icon name="chevronRight" size={18} color={t.tx3} /> : null}
    </>
  );
  if (!onPress) {
    return (
      <View style={styles.row} accessible accessibilityLabel={accessibilityLabel ?? `${label}, ${value}`}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `${label}, ${value}, button`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.act } : null]}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8 },
  text: { flex: 1, gap: 2 },
  value: { fontSize: 15, lineHeight: 20 },
});
