import { companySlots } from '@tonnage/shared';
import { useMemo } from 'react';
import { useCompanies } from './companies';

/**
 * Colour slot per company code, for unit tags and Home's pending bar. A company's chosen colour
 * wins; otherwise its index in the code-sorted list (TON-62 PR 3b, `companySlot`).
 */
export function useCompanySlots(enabled = true): (code: string) => number {
  const { data } = useCompanies(enabled);
  return useMemo(() => companySlots(data ?? []), [data]);
}
