import { checkGstin } from '@tonnage/shared';

/**
 * The live GSTIN line under a GSTIN field (offline: shape, state code and check digit; no GST
 * portal). A wrong check digit warns but never blocks. `example` is the empty-field hint.
 */
export function gstinHint(typed: string, example: string): string {
  const compact = typed.replace(/\s/g, '');
  if (compact === '') return example;
  if (compact.length !== 15) return `${compact.length} of 15 characters`;
  const check = checkGstin(typed);
  if (!check.ok) return check.reason === 'state' ? 'Unknown state code' : 'Not a GSTIN shape';
  return check.checksumOk ? `Valid · ${check.state}` : `${check.state} · check digit doesn’t match — double-check`;
}
