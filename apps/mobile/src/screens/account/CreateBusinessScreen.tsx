import { createTenantResponseSchema, displayNameSchema, formatMobile } from '@tonnage/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ApiError, api } from '../../api/client';
import { SESSION_KEY, useSessionInfo } from '../../api/hooks/session';
import { useSession } from '../../auth/session';
import { ACCOUNT_COPY } from '../../copy/account';
import { useTheme } from '../../theme/ThemeProvider';
import { Avatar, Button, Header, Screen, Text, TextField } from '../../ui';
import { messageFor } from '../messages';
import { BusinessLogo } from './BusinessRow';
import { landIn } from './enter';

const C = ACCOUNT_COPY.create;

/**
 * Canvas 49: the account card and the business group's name, and the person owns a new business
 * (default settings, nothing else). "Your name" is asked only of an account without one.
 */
export function CreateBusinessScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const { t } = useTheme();
  const info = useSessionInfo();
  const [personName, setPersonName] = useState<string | undefined>();
  const [tenantName, setTenantName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [touched, setTouched] = useState({ person: false, tenant: false });

  const account = info.data?.person;
  const askName = !!account && !displayNameSchema.safeParse(account.name ?? '').success;
  const person = personName ?? account?.name ?? '';
  const personOk = displayNameSchema.safeParse(person).success;
  const tenantOk = displayNameSchema.safeParse(tenantName).success;
  const shownName = tenantName.trim();

  async function create() {
    if (!personOk || !tenantOk || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const made = await api('/v1/tenants', {
        method: 'POST',
        body: { personName: person.trim(), tenantName: tenantName.trim() },
        schema: createTenantResponseSchema,
      });
      await useSession.getState().enterTenant(made);
      void qc.invalidateQueries({ queryKey: SESSION_KEY });
      landIn(router, 'owner');
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'TENANT_LIMIT' ? C.tenantLimit : messageFor(e));
      setBusy(false);
    }
  }

  return (
    <Screen
      keyboard
      contentStyle={styles.content}
      header={<Header onBack={() => (router.canGoBack() ? router.back() : router.replace('/new-here'))} />}
      footer={
        <View style={styles.footer}>
          <Button onPress={() => void create()} disabled={!account || !personOk || !tenantOk} loading={busy}>
            {C.button}
          </Button>
          <Text variant="caption" style={styles.note}>
            {C.note}
          </Text>
        </View>
      }
    >
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2">{C.lead}</Text>
      </View>
      {account ? (
        <View style={[styles.account, { backgroundColor: t.card, borderColor: t.bd }]}>
          <Avatar name={account.name ?? account.email ?? ''} tone="br" size={36} />
          <View style={styles.fill}>
            {account.name ? <Text weight="semibold">{account.name}</Text> : null}
            <Text variant="caption" style={styles.accountLine}>
              {account.email
                ? C.accountLine(account.email, formatMobile(account.mobile))
                : formatMobile(account.mobile)}
            </Text>
          </View>
        </View>
      ) : null}
      {askName ? (
        <TextField
          label={C.yourName}
          value={person}
          onChangeText={setPersonName}
          onBlur={() => setTouched((x) => ({ ...x, person: true }))}
          autoComplete="name"
          textContentType="name"
          maxLength={60}
          error={touched.person && !personOk ? C.nameRule : undefined}
        />
      ) : null}
      <TextField
        label={C.businessName}
        value={tenantName}
        onChangeText={setTenantName}
        onBlur={() => setTouched((x) => ({ ...x, tenant: true }))}
        maxLength={60}
        hint={C.businessHint}
        error={touched.tenant && !tenantOk ? C.nameRule : undefined}
      />
      {shownName ? (
        <View style={[styles.preview, { backgroundColor: t.brs }]}>
          <BusinessLogo name={shownName} role="owner" />
          <View style={styles.fill}>
            <Text weight="semibold">{shownName}</Text>
            <Text variant="caption" color="tx2">
              {C.preview[0]}
              <Text variant="caption" weight="semibold" color="brt">
                {C.preview[1]}
              </Text>
              {C.preview[2]}
            </Text>
          </View>
        </View>
      ) : null}
      {error ? (
        <Text color="dgt" accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {error}
        </Text>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingTop: 8, gap: 24 },
  intro: { gap: 8 },
  preview: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 16 },
  fill: { flex: 1 },
  footer: { paddingHorizontal: 20, paddingBottom: 16, paddingTop: 8, gap: 12 },
  note: { textAlign: 'center' },
  account: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1 },
  accountLine: { fontSize: 13, lineHeight: 18 },
});
