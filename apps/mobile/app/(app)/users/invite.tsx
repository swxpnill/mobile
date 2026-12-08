import { useLocalSearchParams } from 'expo-router';
import { RequireAction } from '../../../src/nav/guard';
import { InviteScreen } from '../../../src/screens/admin/InviteScreen';

/** `?guide=team`: the setup guide over the form. */
export default function Invite() {
  const { guide } = useLocalSearchParams<{ guide?: string }>();
  return (
    <RequireAction action="users.manage">
      <InviteScreen guide={guide} />
    </RequireAction>
  );
}
