import { describe, expect, it } from 'vitest';
import { passwordSchema } from '../schemas/auth.ts';
import {
  PASSWORD_PROBLEM_MESSAGES,
  isCommonPassword,
  passwordProblems,
  passwordProblemsIn,
  passwordStrength,
} from './password.ts';

describe('passwordProblems', () => {
  it('refuses short and over-long passwords', () => {
    expect(passwordProblems('short1', {})).toContain('length');
    expect(passwordProblems('a'.repeat(129), {})).toContain('length');
    expect(passwordProblems('a'.repeat(128) + '', {})).not.toContain('length');
  });
  it('refuses common passwords, case-insensitively', () => {
    expect(passwordProblems('password123', {})).toContain('common');
    expect(passwordProblems('PassWord123', {})).toContain('common');
    expect(isCommonPassword('qwerty')).toBe(true);
    expect(isCommonPassword('123456')).toBe(true);
    expect(isCommonPassword('password')).toBe(true);
  });
  it('refuses a password containing the name or email local part', () => {
    expect(passwordProblems('rajesh-steel-9', { name: 'Rajesh Agrawal' })).toContain('personal');
    expect(passwordProblems('xk7-mill-sun', { email: 'xk7@x.in' })).toContain('personal');
    expect(passwordProblems('my-AGRAWAL-pass', { name: 'Rajesh Agrawal' })).toContain('personal');
  });
  it('ignores name parts under 3 letters and absent context', () => {
    expect(passwordProblems('xx-steel-raipur', { name: 'Xx Yy', email: null })).toEqual([]);
    expect(passwordProblems('steel-raipur-26', { name: '', email: '' })).toEqual([]);
    expect(passwordProblems('steel-raipur-26', { name: null, email: undefined })).toEqual([]);
  });
  it('refuses the same password as before', () => {
    expect(passwordProblems('bilet-billet-2026', { oldPassword: 'bilet-billet-2026' })).toContain('same');
    expect(passwordProblems('bilet-billet-2026', { oldPassword: 'Bilet-billet-2026' })).not.toContain('same');
  });
  it('accepts a good password and never trims', () => {
    expect(
      passwordProblems('steel-raipur-26', { name: 'Rajesh Agrawal', email: 'rajesh@agrawalgroup.in' }),
    ).toEqual([]);
    expect(passwordProblems(' spaced pass ', {})).toEqual([]);
    expect(passwordSchema.parse(' spaced pass ')).toBe(' spaced pass ');
    expect(passwordSchema.safeParse('short').success).toBe(false);
  });
});

describe('passwordStrength', () => {
  it('is 0-4 and rises with length and variety', () => {
    expect(passwordStrength('steel-raipur-26')).toBeGreaterThanOrEqual(3);
    expect(passwordStrength('')).toBe(0);
    expect(passwordStrength('abc')).toBe(0);
    expect(passwordStrength('abcdefgh')).toBeLessThan(passwordStrength('Abcdefgh-12345!'));
    expect(passwordStrength('Correct-Horse-Battery-9!')).toBe(4);
  });
});

describe('passwordProblemsIn (a 422 VALIDATION back to rules)', () => {
  const issue = (field: string, message: string) => ({ path: [field], message });

  it('reads the problems the server listed for the field, in rule order, once each', () => {
    const details = [
      issue('newPassword', PASSWORD_PROBLEM_MESSAGES.same),
      issue('newPassword', PASSWORD_PROBLEM_MESSAGES.length),
      issue('email', PASSWORD_PROBLEM_MESSAGES.common),
      issue('newPassword', PASSWORD_PROBLEM_MESSAGES.same),
    ];
    expect(passwordProblemsIn(details, 'newPassword')).toEqual(['length', 'same']);
  });

  it('ignores other messages, other fields and details that are not a list of issues', () => {
    expect(
      passwordProblemsIn(
        [issue('newPassword', 'Too small: expected string to have >=8 characters')],
        'newPassword',
      ),
    ).toEqual([]);
    expect(
      passwordProblemsIn([issue('password', PASSWORD_PROBLEM_MESSAGES.common)], 'newPassword'),
    ).toEqual([]);
    for (const bad of [
      undefined,
      null,
      'x',
      {},
      { path: 'newPassword' },
      [null, 3, { message: 1 }],
    ]) {
      expect(passwordProblemsIn(bad, 'newPassword')).toEqual([]);
    }
  });

  it('has one distinct message per problem', () => {
    const messages = Object.values(PASSWORD_PROBLEM_MESSAGES);
    expect(new Set(messages).size).toBe(4);
  });
});
