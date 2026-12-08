import { describe, expect, it } from 'vitest';
import { pinProblem } from './pin.ts';

describe('pinProblem', () => {
  it.each([
    ['123', 'length'],
    ['12345', 'length'],
    ['12a4', 'digits'],
    ['0000', 'repeated'],
    ['7777', 'repeated'],
    ['1234', 'sequence'],
    ['4321', 'sequence'],
    ['6789', 'sequence'],
    ['9876', 'sequence'],
    ['0012', 'mobile_suffix'],
  ])('%s → %s', (pin, problem) => expect(pinProblem(pin, '+919100000012')).toBe(problem));

  it('accepts an ordinary PIN', () => expect(pinProblem('2580', '+919100000012')).toBeNull());
  it('does not wrap 9 to 0', () => expect(pinProblem('8901', '+919100000012')).toBeNull());
});
