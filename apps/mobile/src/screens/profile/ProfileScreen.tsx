import { formatMobile, istDateParts } from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useCompanies, usePlants } from '../../api/hooks/companies';
import { useMe } from '../../api/hooks/me';
import { PROFILE_COPY } from '../../copy/profile';
import { dateLabel } from '../../format/time';
import { ROLE_LABEL, scopeLine } from '../../nav/roles';
import { useTheme } from '../../theme/ThemeProvider';
import { Badge, DetailRow, Group, Header, Icon, initials, Screen, SectionLabel, Text } from '../../ui';
import { Sheet } from '../../ui/Sheet';
import { EditFieldSheet, mobileForEdit, type ProfileField } from './EditFieldSheet';

type Open = ProfileField | 'email' | 'photo' | null;

/** Profile (canvas 52): who you are, the details you can change, and the ones your owner manages. */
export function ProfileScreen() {
  const router = useRouter();
  const { t } = useTheme();
  const { data: me } = useMe();
  const { data: companies } = useCompanies();
  const { data: plants } = usePlants();
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);

  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  if (!me) return <Screen title={PROFILE_COPY.title} header={<Header onBack={back} />}>{null}</Screen>;

  const scope = scopeLine(me.role, me.plantIds, companies, plants);
  const chip = [ROLE_LABEL[me.role], scope].filter(Boolean).join(' · ');
  const since = me.joinedAt
    ? (() => {
        const d = istDateParts(Date.parse(me.joinedAt));
        return dateLabel(`${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`, { year: true });
      })()
    : '—';
  const initial: Record<ProfileField, string> = {
    name: me.name,
    mobile: mobileForEdit(me.mobile),
    designation: me.designation ?? '',
  };

  return (
    <Screen title={PROFILE_COPY.title} header={<Header onBack={back} />}>
      <View style={styles.hero}>
        <View>
          <View style={[styles.avatar, { backgroundColor: t.brs }]}>
            <Text weight="semibold" color="brt" style={styles.initials}>
              {initials(me.name)}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Change profile photo"
            hitSlop={8}
            onPress={() => setOpen('photo')}
            style={[styles.badge, { backgroundColor: t.card, borderColor: t.bd2 }]}
          >
            <Icon name="pencil" size={14} color={t.tx2} />
          </Pressable>
        </View>
        <Text weight="semibold" style={styles.name}>
          {me.name}
        </Text>
        <Badge kind="br">{chip}</Badge>
      </View>

      <SectionLabel>{PROFILE_COPY.personal}</SectionLabel>
      <Group>
        <DetailRow label={PROFILE_COPY.name} value={me.name} onPress={() => setOpen('name')} />
        <DetailRow
          label={PROFILE_COPY.email}
          value={me.email}
          accessibilityLabel={`${PROFILE_COPY.email}, ${me.email}, ${PROFILE_COPY.verified.toLowerCase()}`}
          onPress={() => setOpen('email')}
          trailing={<Badge kind="ok">{PROFILE_COPY.verified}</Badge>}
        />
        <DetailRow label={PROFILE_COPY.mobile} value={formatMobile(me.mobile)} onPress={() => setOpen('mobile')} />
        <DetailRow
          label={PROFILE_COPY.designation}
          value={me.designation ?? PROFILE_COPY.add}
          onPress={() => setOpen('designation')}
        />
      </Group>

      <SectionLabel>{PROFILE_COPY.work}</SectionLabel>
      <Group>
        <DetailRow label={PROFILE_COPY.business} value={me.tenant.name} />
        <DetailRow label={PROFILE_COPY.role} value={ROLE_LABEL[me.role]} />
        <DetailRow label={PROFILE_COPY.plants} value={scope || '—'} />
        <DetailRow label={PROFILE_COPY.memberSince} value={since} />
      </Group>
      <Text variant="caption" color="tx3">
        {PROFILE_COPY.workNote}
      </Text>

      {open === 'name' || open === 'mobile' || open === 'designation' ? (
        <EditFieldSheet field={open} initial={initial[open]} onClose={close} />
      ) : null}
      <Sheet visible={open === 'email'} title={PROFILE_COPY.email} onClose={close}>
        <Text color="tx2">{PROFILE_COPY.emailNote}</Text>
      </Sheet>
      <Sheet visible={open === 'photo'} title={`${PROFILE_COPY.photo} · ${PROFILE_COPY.comingSoon}`} onClose={close}>
        <Text color="tx2">{PROFILE_COPY.photoNote}</Text>
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: 10 },
  avatar: { width: 72, height: 72, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  initials: { fontSize: 26 },
  name: { fontSize: 20 },
  badge: {
    position: 'absolute',
    right: -6,
    bottom: -6,
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
