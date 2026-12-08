import { useLocalSearchParams } from 'expo-router';
import { RequireAction } from '../../../src/nav/guard';
import { CompanyFormScreen } from '../../../src/screens/admin/CompanyFormScreen';

/** `/companies/new` adds a company; `/companies/<id>` edits one. `?guide=company`: the setup guide (new only). */
export default function Company() {
  const { id, guide } = useLocalSearchParams<{ id: string; guide?: string }>();
  return (
    <RequireAction action="companies.manage">
      <CompanyFormScreen id={String(id)} guide={guide} />
    </RequireAction>
  );
}
