import { createTenantResponseSchema, displayNameSchema } from '@tonnage/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ApiError, api } from '../../api/client';
import { SESSION_KEY, useSessionInfo } from '../../api/hooks/session';
import { useSession } from '../../auth/session';
import { ACCOUNT_COPY } from '../../copy/account';
import { useTheme } from '../../theme/ThemeProvider';
import { Button, Header, Screen, Text, TextField } from '../../ui';
import { messageFor } from '../messages';
import { BusinessLogo } from './BusinessRow';
import { landIn } from './enter';

const C = ACCOUNT_COPY.create;

/** Canvas 49: two names and the person owns a new business (default settings, nothing else). */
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

  const person = personName ?? info.data?.person.name ?? '';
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
          <Button onPress={() => void create()} disabled={!personOk || !tenantOk} loading={busy}>
            {C.button}
          </Button>
        </View>
      }
    >
      <View style={styles.intro}>
        <Text variant="title" accessibilityRole="header">
          {C.title}
        </Text>
        <Text color="tx2">{C.lead}</Text>
      </View>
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
              {C.preview}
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
  footer: { paddingHorizontal: 20, paddingBottom: 16, paddingTop: 8 },
});
