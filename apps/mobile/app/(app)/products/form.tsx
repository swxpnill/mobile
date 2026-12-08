import { useLocalSearchParams } from 'expo-router';
import { RequireAction } from '../../../src/nav/guard';
import { ProductFormScreen } from '../../../src/screens/products/ProductFormScreen';

/** No params adds a product; `?id=…` edits it; `?guide=products`: the setup guide. */
export default function ProductForm() {
  const { id, guide } = useLocalSearchParams<{ id?: string; guide?: string }>();
  return (
    <RequireAction action="masters.manage">
      <ProductFormScreen id={id} guide={guide} />
    </RequireAction>
  );
}
