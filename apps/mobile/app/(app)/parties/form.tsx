import { useLocalSearchParams } from 'expo-router';
import { RequireAction } from '../../../src/nav/guard';
import { PartyFormScreen } from '../../../src/screens/parties/PartyFormScreen';

const TYPES = ['customer', 'broker', 'transporter'] as const;

/** `?type=broker` adds one; `?id=…` edits that party; `&guide=customers|partners`: the setup guide. */
export default function PartyForm() {
  const { id, type, guide } = useLocalSearchParams<{ id?: string; type?: string; guide?: string }>();
  return (
    <RequireAction action="masters.manage">
      <PartyFormScreen id={id} type={TYPES.find((x) => x === type) ?? 'customer'} guide={guide} />
    </RequireAction>
  );
}
