import { PIN_LENGTH } from './policy.ts';

export type PinProblem = 'length' | 'digits' | 'repeated' | 'sequence' | 'mobile_suffix';

/** Why a new Tonnage PIN is refused, or null. `mobile` in `+91XXXXXXXXXX` form. */
export function pinProblem(pin: string, mobile: string): PinProblem | null {
  if (pin.length !== PIN_LENGTH) return 'length';
  if (!/^\d+$/.test(pin)) return 'digits';
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return 'repeated';
  const step = d[1]! - d[0]!;
  if ((step === 1 || step === -1) && d.every((x, i) => i === 0 || x - d[i - 1]! === step)) return 'sequence';
  if (mobile.replace(/\D/g, '').endsWith(pin)) return 'mobile_suffix';
  return null;
}
