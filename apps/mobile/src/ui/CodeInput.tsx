import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { AUTH_COPY } from '../copy/auth';
import { useTheme } from '../theme/ThemeProvider';
import { inputTheme } from './inputTheme';
import { Text } from './Text';

export interface CodeInputProps {
  value: string;
  onChange(value: string): void;
  /** Called once each time the value becomes a full code (again after it was cleared or changed). */
  onComplete(code: string): void;
  length?: number;
  /** Shown under the cells, which turn red. */
  error?: string;
  /** False while the code is being checked. */
  editable?: boolean;
  autoFocus?: boolean;
  /** On the text field; the cells are `<testID>.cell.<i>`. */
  testID?: string;
}

/** Digits only, at most `length`: "482 913\n", "482-913" and "Your code: 482913" all become "482913". */
export function cleanCode(raw: string, length: number): string {
  return raw.replace(/\D/g, '').slice(0, length);
}

/**
 * The emailed code (canvas E3, E5): one real text field drawn as `length` cells, so paste, the
 * keyboard's one-time-code suggestion and screen readers all see a single field. There is no native
 * `maxLength`: it would cut the raw text before cleaning ("482 913" → "482 91"); `cleanCode` caps it.
 */
export function CodeInput({
  value,
  onChange,
  onComplete,
  length = 6,
  error,
  editable = true,
  autoFocus,
  testID = 'code',
}: CodeInputProps) {
  const { scheme, t } = useTheme();
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(Boolean(autoFocus));
  const completeRef = useRef(onComplete);
  completeRef.current = onComplete;
  // The full code last reported. Driven by `value`, not by typing, so a screen that clears a wrong
  // code itself gets the next full code reported even when it is the same digits.
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (value.length < length) {
      reported.current = null;
      return;
    }
    if (reported.current === value) return;
    reported.current = value;
    completeRef.current(value);
  }, [value, length]);
  // Android may ignore autoFocus while the screen before still holds the keyboard: ask once more.
  useEffect(() => {
    if (!autoFocus) return undefined;
    const id = setTimeout(() => ref.current?.focus(), 80);
    return () => clearTimeout(id);
  }, [autoFocus]);
  const active = Math.min(value.length, length - 1);

  return (
    <View style={styles.wrap}>
      <Pressable onPress={() => ref.current?.focus()} style={styles.row} accessible={false}>
        {Array.from({ length }, (_, i) => {
          const isActive = focused && i === active;
          return (
            <View key={i} style={styles.slot} importantForAccessibility="no-hide-descendants">
              {isActive ? <View style={[styles.ring, { backgroundColor: t.brs }]} /> : null}
              <View
                style={[
                  styles.cell,
                  {
                    backgroundColor: t.card,
                    borderColor: error ? t.dgt : isActive ? t.br : t.bd2,
                    borderWidth: isActive || error ? 1.5 : 1,
                  },
                ]}
              >
                <Text
                  testID={`${testID}.cell.${i}`}
                  variant="subtitle"
                  numeric
                  maxFontSizeMultiplier={1.5}
                  style={styles.digit}
                >
                  {value[i] ?? ''}
                </Text>
              </View>
            </View>
          );
        })}
        <TextInput
          {...inputTheme(t, scheme)}
          ref={ref}
          testID={testID}
          accessibilityLabel={AUTH_COPY.code.label(length, value.length)}
          accessibilityHint={error}
          value={value}
          onChangeText={(raw) => onChange(cleanCode(raw, length))}
          keyboardType="number-pad"
          inputMode="numeric"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          autoFocus={autoFocus}
          editable={editable}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          caretHidden
          // The cursor stays after the last digit: a tap on an early cell cannot insert there.
          selection={{ start: value.length, end: value.length }}
          style={styles.hidden}
        />
      </Pressable>
      {error ? (
        <Text variant="caption" color="dgt" accessibilityLiveRegion="polite" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  row: { flexDirection: 'row', gap: 8 },
  // Cells shrink on narrow phones (6 × 52 + gaps is wider than a 360 dp screen's content area).
  slot: { flex: 1, maxWidth: 52, height: 60 },
  cell: { flex: 1, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', top: -4, bottom: -4, left: -4, right: -4, borderRadius: 18 },
  digit: { fontSize: 24 },
  // Covers the cells so a tap anywhere focuses it; invisible but on screen for autofill.
  hidden: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0.011,
    color: 'transparent',
  },
  error: { paddingHorizontal: 4 },
});
