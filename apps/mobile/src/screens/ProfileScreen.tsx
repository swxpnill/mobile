import { useRouter } from 'expo-router';
import { PermissionRow } from './notifications/PermissionRow';
import { useUnreadCount } from '../api/hooks/notifications';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useUnitBasis } from '../api/hooks/me';
import { useTheme } from '../theme/ThemeProvider';
import { demoToolsEnabled } from '../api/demo';
import { Group, MenuRow, Row, Screen, SectionLabel, SegmentedControl, Text } from '../ui';
import { messageFor } from './messages';
import { ProfileCard } from './ProfileCard';
import { SignOutRow } from './SignOutRow';
import { SwitchBusinessRow } from './account/SwitchBusinessRow';
import { AccountGroup } from './security/AccountGroup';

export const UNIT_OPTIONS = [
  { value: 'mt', label: 'MT / ₹ per MT' },
  { value: 'kg', label: 'kg / ₹ per kg' },
] as const;

/** Supervisor's Profile tab: who and where, the account (email, mobile, password), units, appearance, sign out. */
export function ProfileScreen() {
  const router = useRouter();
  const { basis, setBasis } = useUnitBasis();
  const { prefs, setPrefs } = useTheme();
  const [error, setError] = useState<string | undefined>();

  const { data: unread = 0 } = useUnreadCount();
  return (
    <Screen title="Profile" edges={['top']}>
      <ProfileCard />
      <AccountGroup />

      <SectionLabel>Units</SectionLabel>
      <SegmentedControl
        size="full"
        accessibilityLabel="Units"
        options={UNIT_OPTIONS}
        value={basis}
        onChange={(b) => {
          setError(undefined);
          setBasis(b).catch((e: unknown) => setError(messageFor(e)));
        }}
      />
      {error ? (
        <Text color="dgt" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}

      <SectionLabel>Appearance</SectionLabel>
      <Group>
        <Row>
          <Text weight="medium" style={styles.fill}>
            Theme
          </Text>
          <SegmentedControl
            accessibilityLabel="Theme"
            value={prefs.themeMode}
            onChange={(themeMode) => void setPrefs({ themeMode })}
            options={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
              { value: 'auto', label: 'Auto' },
            ]}
          />
        </Row>
        <Row>
          <Text weight="medium" style={styles.fill}>
            Text size
          </Text>
          <SegmentedControl
            accessibilityLabel="Text size"
            value={prefs.textSize}
            onChange={(textSize) => void setPrefs({ textSize })}
            options={[
              { value: 'normal', label: 'Normal' },
              { value: 'large', label: 'Large' },
            ]}
          />
        </Row>
      </Group>

      <View style={styles.spacer} />
      <Group>
        <MenuRow
          icon="bell"
          tone="bl"
          label="Notifications"
          badge={unread}
          accessibilityLabel={unread ? `Notifications, ${unread} new` : 'Notifications'}
          onPress={() => router.push('/notifications')}
        />
        <PermissionRow />
        <MenuRow icon="info" tone="gr" label="Help & tour" onPress={() => router.push('/help')} />
        {demoToolsEnabled() ? (
          <MenuRow
            icon="grid"
            tone="am"
            label="Demo tools"
            onPress={() => router.push('/demo-tools')}
          />
        ) : null}
        <SwitchBusinessRow />
        <SignOutRow />
      </Group>
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  spacer: { flex: 1 },
});
