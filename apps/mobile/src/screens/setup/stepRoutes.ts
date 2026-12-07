import type { SetupStatus, SetupStepKey } from '@tonnage/shared';
import type { Href } from 'expo-router';

/**
 * Where a setup step opens (TON-62 PR 3a: the normal form; PR 3b wraps the same screens in a
 * guide). Null when it cannot start yet: a plant needs a company.
 */
export function stepHref(key: SetupStepKey, _s: SetupStatus, firstCompanyId: string | null): Href | null {
  switch (key) {
    case 'company':
      return '/companies/new';
    case 'plant':
      return firstCompanyId ? { pathname: '/companies/plant', params: { companyId: firstCompanyId } } : null;
    case 'products':
      return '/products/form';
    case 'customers':
      return { pathname: '/parties/form', params: { type: 'customer' } };
    case 'partners':
      return { pathname: '/parties/form', params: { type: 'broker' } };
    case 'team':
      return '/users/invite';
    case 'firstOrder':
      return '/order-form';
  }
}
