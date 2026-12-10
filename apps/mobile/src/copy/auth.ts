import type { PasswordProblem } from '@tonnage/shared';

/**
 * Copy for email sign-in (TON-65 PR 2, canvas E1–E5). Exact strings from the canvas; the screens and
 * building blocks add no wording of their own.
 */
export const AUTH_COPY = {
  password: {
    show: 'Show password',
    hide: 'Hide password',
  },
  /** One line per rule of `passwordProblems`, ticked when the rule holds (canvas E2, E5). */
  rules: {
    length: 'At least 8 characters',
    common: 'Not a common or leaked password',
    personal: 'Doesn’t contain your name or email',
    same: 'Different from your old password',
  } satisfies Record<PasswordProblem, string>,
  /** Read after each rule by a screen reader. */
  ruleMet: 'done',
  ruleNotMet: 'not yet',
  code: {
    /** The code field's name, with how many digits are in. */
    label: (length: number, entered: number) =>
      entered > 0 ? `${length}-digit code, ${entered} entered` : `${length}-digit code`,
  },
} as const;
