import { describe, expect, it } from 'vitest';
import { emailInputSchema, normalizeEmail } from './email.ts';

describe('email', () => {
  it('normalizeEmail trims and lowercases only', () => {
    expect(normalizeEmail(' Rahul.Mehta@ACME.example ')).toBe('rahul.mehta@acme.example');
    expect(normalizeEmail('a.b+x@gmail.com')).toBe('a.b+x@gmail.com');
  });

  it('emailInputSchema normalises and validates', () => {
    expect(emailInputSchema.parse(' R@X.IN ')).toBe('r@x.in');
    expect(emailInputSchema.safeParse('no-at-sign').success).toBe(false);
    expect(emailInputSchema.safeParse(`${'a'.repeat(250)}@x.in`).success).toBe(false);
  });
});
