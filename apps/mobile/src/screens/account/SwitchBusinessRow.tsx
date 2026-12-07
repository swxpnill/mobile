import { useRouter } from 'expo-router';
import { useMe } from '../../api/hooks/me';
import { ACCOUNT_COPY } from '../../copy/account';
import { MenuRow } from '../../ui';

/**
 * Profile (supervisors) and More: Switch business, with the business you are in. Always shown:
 * with one business it still leads to "Create a new business" (TON-62).
 */
export function SwitchBusinessRow() {
  const router = useRouter();
  const { data: me } = useMe();
  const name = me?.tenant.name;
  return (
    <MenuRow
      icon="building"
      tone="te"
      label={ACCOUNT_COPY.switchRow}
      value={name}
      accessibilityLabel={name ? `${ACCOUNT_COPY.switchRow}, now in ${name}` : ACCOUNT_COPY.switchRow}
      onPress={() => router.push('/switch-business')}
    />
  );
}
