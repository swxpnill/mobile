import type { Company } from '../schemas/org.ts';

type SlotCompany = Pick<Company, 'code' | 'colorSlot'>;

/** Number of company colour slots (unit tags, Home's pending bar). */
export const COMPANY_COLOR_SLOTS = 4;

/**
 * Builds a lookup from company code to its colour slot. A stored `colorSlot` wins; otherwise the
 * slot is the company's index in the code-sorted list, mod 4 (the rule before colours could be
 * chosen). An unknown code (a company not in the list yet) gets slot 0.
 */
export function companySlots(companies: ReadonlyArray<SlotCompany>): (code: string) => number {
  const sorted = [...companies].sort((a, b) => a.code.localeCompare(b.code));
  const slots = new Map<string, number>();
  sorted.forEach((c, i) => slots.set(c.code, c.colorSlot ?? i % COMPANY_COLOR_SLOTS));
  return (code) => slots.get(code) ?? 0;
}

/** The colour slot of one company; see `companySlots`. */
export function companySlot(code: string, companies: ReadonlyArray<SlotCompany>): number {
  return companySlots(companies)(code);
}
