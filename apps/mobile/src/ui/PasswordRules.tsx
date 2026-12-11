import { type PasswordProblem, passwordProblems, passwordStrength } from '@tonnage/shared';
import { StyleSheet, View } from 'react-native';
import { AUTH_COPY } from '../copy/auth';
import { useTheme } from '../theme/ThemeProvider';
import type { Tokens } from '../theme/tokens';
import { Icon } from './Icon';
import { Text } from './Text';

export interface PasswordRulesProps {
  password: string;
  name?: string | null;
  email?: string | null;
  /** Reset and change: the old password, for the `same` rule. */
  oldPassword?: string;
  /** Which rules to show, in order: E2 shows length, common, personal; E5 length, common, same. */
  rules: readonly PasswordProblem[];
  /** Problems a server found that the phone cannot check (`same`, `personal` by name): shown unticked. */
  refused?: readonly PasswordProblem[];
}

const SEGMENTS = 4;

/** The colour of the filled strength segments: weak red, fair amber, good green (display only). */
function strengthColour(t: Tokens, score: number): string {
  if (score <= 1) return t.dg;
  if (score === 2) return t.wn;
  return t.ok;
}

/**
 * The live password checklist under a new-password field (canvas E2, E5): a 4-segment strength bar
 * from `passwordStrength` (hidden from screen readers: it decides nothing) and one line per rule,
 * ticked when `passwordProblems` finds no fault of that kind. Nothing is ticked before anything is
 * typed. Changes are announced politely.
 */
export function PasswordRules({
  password,
  name,
  email,
  oldPassword,
  rules,
  refused = [],
}: PasswordRulesProps) {
  const { t } = useTheme();
  const problems = new Set([
    ...passwordProblems(password, { name, email, oldPassword }),
    ...refused,
  ]);
  const score = password ? passwordStrength(password) : 0;
  const fill = strengthColour(t, score);
  return (
    <View style={styles.wrap}>
      <View
        style={styles.bar}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <View
            key={i}
            testID={i < score ? 'strength.on' : 'strength.off'}
            style={[styles.segment, { backgroundColor: i < score ? fill : t.ctl }]}
          />
        ))}
      </View>
      <View testID="password-rules" accessibilityLiveRegion="polite" style={styles.rules}>
        {rules.map((rule) => {
          const met = password.length > 0 && !problems.has(rule);
          const label = AUTH_COPY.rules[rule];
          return (
            <View
              key={rule}
              testID={met ? `rule.${rule}.met` : `rule.${rule}`}
              accessible
              accessibilityLabel={`${label}, ${met ? AUTH_COPY.ruleMet : AUTH_COPY.ruleNotMet}`}
              style={styles.rule}
            >
              <View
                style={[
                  styles.mark,
                  met ? { backgroundColor: t.ok } : { borderWidth: 1.5, borderColor: t.tx3 },
                ]}
              >
                {met ? <Icon name="check" size={11} strokeWidth={3} color={t.invtx} /> : null}
              </View>
              <Text variant="caption" color={met ? 'okt' : 'tx3'}>
                {label}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8, paddingHorizontal: 4 },
  bar: { flexDirection: 'row', gap: 4 },
  segment: { flex: 1, height: 4, borderRadius: 2 },
  rules: { gap: 6 },
  rule: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mark: { width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});
