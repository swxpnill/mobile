import { type Invitation, tenantAccessSchema } from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ApiError, api } from '../../api/client';
import { useSessionInfo } from '../../api/hooks/session';
import { useSession } from '../../auth/session';
import { ACCOUNT_COPY, accountName, invitationLine, roleLine } from '../../copy/account';
import { ROLE_SHORT } from '../../nav/roles';
import { useTheme } from '../../theme/ThemeProvider';
import { MIN_TOUCH } from '../../theme/tokens';
import { Badge, type BadgeKind, Button, Icon, Screen, Text } from '../../ui';
import { LoadingScreen } from '../Loading';
import { messageFor } from '../messages';
import { BusinessLogo } from './BusinessRow';
import { landIn, routeOnward } from './enter';

const C = ACCOUNT_COPY.invitations;
const ROLE_BADGE: Record<Invitation['role'], BadgeKind> = {
  owner: 'br',
  city_staff: 'te',
  plant_head: 'wn',
  supervisor: 'wn',
};

/** Canvas 50: invitations to this account's email; Join enters the business, Decline drops the card. */
export function InvitationsScreen() {
  const router = useRouter();
  const { t } = useTheme();
  const info = useSessionInfo();
  const [busy, setBusy] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const now = Date.now();

  async function join(inv: Invitation) {
    setBusy(inv.id);
    setError(undefined);
    try {
      const access = await api(`/v1/invitations/${inv.id}/accept`, { method: 'POST', schema: tenantAccessSchema });
      await useSession.getState().enterTenant(access);
      landIn(router, inv.role);
    } catch (e) {
      setError(failure(e));
      setBusy(undefined);
      void info.refetch();
    }
  }

  async function decline(inv: Invitation) {
    setBusy(inv.id);
    setError(undefined);
    try {
      await api(`/v1/invitations/${inv.id}/decline`, { method: 'POST' });
      const r = await info.refetch();
      if (r.data && r.data.invitations.length === 0) await routeOnward(router, r.data);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(undefined);
    }
  }

  if (!info.data) return <LoadingScreen />;
  const invitations = info.data.invitations;

  return (
    <Screen contentStyle={styles.content}>
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2">
          {C.lead[0]}
          <Text weight="semibold">{accountName(info.data.person)}</Text>
          {C.lead[1]}
        </Text>
      </View>
      {invitations.map((inv) => (
        <View key={inv.id} style={[styles.card, { backgroundColor: t.card, borderColor: t.bd }]}>
          <View style={styles.head}>
            <BusinessLogo name={inv.tenantName} role={inv.role} size={48} />
            <View style={styles.fill}>
              <Text variant="heading" weight="semibold">
                {inv.tenantName}
              </Text>
              <Text variant="caption" style={styles.sub}>
                {invitationLine(inv, now)}
              </Text>
            </View>
          </View>
          <View style={styles.badges}>
            <Badge kind={ROLE_BADGE[inv.role]}>{ROLE_SHORT[inv.role]}</Badge>
            {inv.plantNames.map((p) => (
              <Badge key={p} kind="nu">
                {p}
              </Badge>
            ))}
          </View>
          <Text color="tx2" style={styles.sub}>
            {roleLine(inv.role, inv.plantNames)}
          </Text>
          <View style={styles.actions}>
            <Button
              variant="secondary"
              style={styles.fill}
              onPress={() => void decline(inv)}
              disabled={busy !== undefined}
              accessibilityLabel={`${C.decline} ${inv.tenantName}`}
            >
              {C.decline}
            </Button>
            <Button
              style={styles.fill}
              onPress={() => void join(inv)}
              disabled={busy !== undefined && busy !== inv.id}
              loading={busy === inv.id}
              accessibilityLabel={`${C.join} ${inv.tenantName}`}
            >
              {C.join}
            </Button>
          </View>
        </View>
      ))}
      {error ? (
        <Text color="dgt" accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {error}
        </Text>
      ) : null}
      <View style={styles.or}>
        <View style={[styles.line, { backgroundColor: t.bd2 }]} />
        <Text variant="caption">{C.or}</Text>
        <View style={[styles.line, { backgroundColor: t.bd2 }]} />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={C.createOwn}
        onPress={() => router.push('/create-business')}
        style={styles.create}
      >
        <Icon name="plus" size={18} color={t.brt} />
        <Text weight="semibold" color="brt">
          {C.createOwn}
        </Text>
      </Pressable>
    </Screen>
  );
}

function failure(e: unknown): string {
  if (e instanceof ApiError && e.code === 'INVITATION_EXPIRED') return C.expired;
  if (e instanceof ApiError && e.status === 404) return C.gone;
  return messageFor(e);
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingTop: 24, gap: 20 },
  intro: { gap: 8 },
  card: { gap: 14, padding: 18, borderRadius: 20, borderWidth: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  fill: { flex: 1, minWidth: 0 },
  sub: { fontSize: 13, lineHeight: 19 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  actions: { flexDirection: 'row', gap: 10 },
  or: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  line: { flex: 1, height: 1 },
  create: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: Math.max(48, MIN_TOUCH) },
});
