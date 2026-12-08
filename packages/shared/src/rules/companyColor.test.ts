import { describe, expect, it } from 'vitest';
import { companySlot, companySlots } from './companyColor.ts';

const cs = [
  { code: 'GSL', colorSlot: null },
  { code: 'ALP', colorSlot: null },
  { code: 'BSP', colorSlot: 3 },
  { code: 'CMP', colorSlot: null },
  { code: 'DXP', colorSlot: null },
];

describe('companySlot', () => {
  it('automatic = index in code-sorted list', () => {
    expect(companySlot('ALP', cs)).toBe(0);
    expect(companySlot('CMP', cs)).toBe(2);
  });
  it('wraps after four', () => expect(companySlot('GSL', cs)).toBe(0)); // index 4
  it('a stored slot wins', () => expect(companySlot('BSP', cs)).toBe(3));
  it('a stored slot 0 wins over the automatic index', () =>
    expect(companySlot('CMP', [{ code: 'ALP', colorSlot: null }, { code: 'CMP', colorSlot: 0 }])).toBe(0));
  it('unknown code falls back to slot 0', () => expect(companySlot('ZZZ', cs)).toBe(0));
  it('an empty list falls back to slot 0', () => expect(companySlot('ALP', [])).toBe(0));
  it('companySlots gives the same answers', () =>
    expect(['ALP', 'BSP', 'CMP', 'ZZZ'].map(companySlots(cs))).toEqual([0, 3, 2, 0]));
});
