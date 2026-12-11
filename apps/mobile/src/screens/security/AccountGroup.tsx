import { formatMobile, normalizeIndianMobile } from '@tonnage/shared';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSessionInfo, useUpdateMyMobile } from '../../api/hooks/session';
import { useConfirmIdentity } from '../../auth/unlock/confirmIdentity';
import { ACCOUNT_COPY } from '../../copy/account';
import { unlockCopy } from '../../copy/unlock';
import { Button, Group, IconTile, MenuRow, Row, SectionLabel, Text, TextField, showToast } from '../../ui';
import { Sheet } from '../../ui/Sheet';
import { messageFor } from '../messages';

const C = ACCOUNT_COPY.account;

/**
 * The person's account (TON-65, spec 5.6), on Security and the supervisor's Profile: the sign-in
 * email (read-only), the mobile (a contact number; Change opens a sheet) and Change password, which
 * asks Confirm it's you first (owner and city staff).
 */
export function AccountGroup() {
  const router = useRouter();
  const person = useSessionInfo().data?.person;
  const confirm = useConfirmIdentity();
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function changePassword() {
    setNotice(null);
    if (!(await confirm(unlockCopy.confirm.changePassword))) {
      setNotice(unlockCopy.confirm.notConfirmed);
      return;
    }
    router.push('/change-password');
  }

  return (
    <>
      <SectionLabel>{C.section}</SectionLabel>
      <Group>
        {person?.email ? (
          <Row>
            <IconTile icon="mail" tone="vi" size={32} />
            <View style={styles.fill}>
              <Text variant="caption" color="tx2">
                {C.email}
              </Text>
              <Text weight="medium">{person.email}</Text>
            </View>
          </Row>
        ) : null}
        <Row>
          <IconTile icon="phone" tone="gr" size={32} />
          <View style={styles.fill}>
            <Text variant="caption" color="tx2">
              {C.mobile}
            </Text>
            <Text weight="medium">{person ? formatMobile(person.mobile) : ' '}</Text>
          </View>
          <Button
            variant="secondary"
            accessibilityLabel={C.changeMobile}
            disabled={!person}
            onPress={() => setEditing(true)}
          >
            {C.change}
          </Button>
        </Row>
        {person?.email ? (
          <MenuRow icon="lock" tone="bl" label={C.changePassword} onPress={() => void changePassword()} />
        ) : null}
      </Group>
      {notice ? (
        <Text color="dgt" accessibilityRole="alert" style={styles.notice}>
          {notice}
        </Text>
      ) : null}
      {person ? (
        <MobileSheet
          visible={editing}
          current={person.mobile}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}

function MobileSheet({ visible, current, onClose }: { visible: boolean; current: string; onClose(): void }) {
  const update = useUpdateMyMobile();
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();
  const value = typed ?? formatMobile(current).replace(/^\+91\s*/, '');

  function close() {
    setTyped(null);
    setError(undefined);
    onClose();
  }

  async function save() {
    const mobile = normalizeIndianMobile(value);
    if (mobile === null) {
      setError(C.invalidMobile);
      return;
    }
    setError(undefined);
    try {
      await update.mutateAsync({ mobile });
      showToast(C.mobileSaved);
      close();
    } catch (e) {
      setError(messageFor(e));
    }
  }

  return (
    <Sheet visible={visible} title={C.mobileTitle} onClose={close} busy={update.isPending}>
      <View style={styles.sheet}>
        <TextField
          label={C.mobile}
          prefix="+91"
          value={value}
          onChangeText={(v) => {
            setTyped(v);
            setError(undefined);
          }}
          error={error}
          hint={C.mobileHint}
          keyboardType="phone-pad"
          textContentType="telephoneNumber"
          autoComplete="tel"
          maxLength={16}
          returnKeyType="done"
          onSubmitEditing={() => void save()}
        />
        <Button onPress={() => void save()} loading={update.isPending}>
          {C.save}
        </Button>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, gap: 2 },
  notice: { paddingHorizontal: 4, marginTop: 6 },
  sheet: { gap: 16 },
});
