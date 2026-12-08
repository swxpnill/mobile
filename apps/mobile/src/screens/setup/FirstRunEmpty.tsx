import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { useSetup } from '../../api/hooks/setup';
import { setupCopy } from '../../copy/setup';
import { useTheme } from '../../theme/ThemeProvider';
import { EmptyState, Icon, type IconName, Row, Text } from '../../ui';

export interface FirstRunAction {
  label: string;
  onPress(): void;
  /** The role may take it (e.g. `can(role, 'masters.manage')`); otherwise it is not shown. */
  allowed: boolean;
}

/** "Continue setup · x of 7" for the owner of a business still being set up; nothing otherwise. */
export function ContinueSetupRow() {
  const router = useRouter();
  const { t } = useTheme();
  const s = useSetup().data;
  if (!s || !s.offered || s.complete) return null;
  const label = setupCopy.continueSetup(s.doneCount);
  return (
    <Row
      accessibilityLabel={label}
      onPress={() => {
        router.push('/');
      }}
    >
      <Icon name="check" size={18} color={t.brt} />
      <Text weight="medium" color="brt" style={styles.fill}>
        {label}
      </Text>
      <Icon name="chevronRight" size={18} color={t.tx3} />
    </Row>
  );
}

/**
 * Screen 54 (TON-62 PR 3a): an empty list says why it is empty and what comes next. The action
 * shows only when the role may take it; the owner of a business in setup also gets a way back to
 * the checklist.
 */
export function FirstRunEmpty({
  icon,
  title,
  body,
  action,
}: {
  icon: IconName;
  title: string;
  body: string;
  action?: FirstRunAction;
}) {
  const { t } = useTheme();
  return (
    <View style={styles.wrap}>
      <EmptyState
        icon={icon}
        title={title}
        body={body}
        actions={action?.allowed ? [{ label: action.label, onPress: action.onPress }] : []}
      />
      <View style={[styles.continue, { borderColor: t.bd }]}>
        <ContinueSetupRow />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  continue: { borderRadius: 14, overflow: 'hidden' },
  fill: { flex: 1, minWidth: 0 },
});
