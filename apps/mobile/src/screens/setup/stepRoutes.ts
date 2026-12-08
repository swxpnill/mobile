import type { SetupStatus, SetupStepKey } from '@tonnage/shared';
import type { Href } from 'expo-router';

/**
 * Where a setup step opens (TON-62 PR 3a: the normal form). With `guide` (PR 3b) the same screen
 * opens with that step's guide over it (`?guide=<step>`). Null when it cannot start yet: a plant
 * needs a company.
 */
export function stepHref(
  key: SetupStepKey,
  _s: SetupStatus,
  firstCompanyId: string | null,
  opts: { guide?: boolean } = {},
): Href | null {
  const g = opts.guide ? { guide: key } : {};
  const to = (pathname: string, params: Record<string, string> = {}): Href =>
    Object.keys(params).length + Object.keys(g).length === 0 ? (pathname as Href) : ({ pathname, params: { ...params, ...g } } as Href);
  switch (key) {
    case 'company':
      return to('/companies/new');
    case 'plant':
      return firstCompanyId ? to('/companies/plant', { companyId: firstCompanyId }) : null;
    case 'products':
      return to('/products/form');
    case 'customers':
      return to('/parties/form', { type: 'customer' });
    case 'partners':
      return to('/parties/form', { type: 'broker' });
    case 'team':
      return to('/users/invite');
    case 'firstOrder':
      return to('/order-form');
  }
}
