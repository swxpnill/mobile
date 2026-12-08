import { useLocalSearchParams } from 'expo-router';
import { RequireAction } from '../../../src/nav/guard';
import { PlantFormScreen } from '../../../src/screens/admin/PlantFormScreen';

/** `/companies/plant?companyId=…` adds a plant; with `&id=…` edits one; `&guide=plant`: the setup guide. */
export default function PlantRoute() {
  const { companyId, id, guide } = useLocalSearchParams<{ companyId: string; id?: string; guide?: string }>();
  return (
    <RequireAction action="companies.manage">
      <PlantFormScreen companyId={String(companyId)} id={id ? String(id) : undefined} guide={guide} />
    </RequireAction>
  );
}
