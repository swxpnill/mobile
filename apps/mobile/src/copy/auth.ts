import type { PasswordProblem } from '@tonnage/shared';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Copy for email sign-in (TON-65 PR 2, canvas 47, E1–E5). Exact strings from the canvas; the screens and
 * building blocks add no wording of their own.
 */
export const AUTH_COPY = {
  /** Board 47: the signed-out entry. */
  getStarted: {
    title: 'Sign in or create your business',
    lead: 'Sign in with your email, or create an account in a minute.',
    create: 'Create an account',
    signIn: 'Sign in',
    /** Bold lead, then the rest of the line. */
    points: [
      ['Owners', 'create their business in under a minute.'],
      ['Staff', 'are invited by email — create your account with that same email.'],
      ['Work for two groups?', 'One account, switch any time.'],
    ] as const,
  },
  /** Board E1. */
  signIn: {
    title: 'Sign in',
    lead: 'Welcome back. Use the email you signed up with.',
    email: 'Email',
    password: 'Password',
    forgot: 'Forgot password?',
    submit: 'Sign in',
    or: 'or',
    newHere: 'New to Tonnage?',
    create: 'Create an account',
    demo: 'Sign in as a sample person',
    /** INVALID_CREDENTIALS: the bold line, then the tries left when the server said. */
    wrong: 'Email or password is incorrect.',
    triesLeft: (n: number) => `${plural(n, 'try', 'tries')} left before a 15-minute pause.`,
    /** LOGIN_LOCKED: minutes from Retry-After, rounded up. */
    locked: 'Too many tries.',
    lockedFor: (minutes: number | undefined) =>
      minutes === undefined
        ? 'Try again later, or reset your password.'
        : `Try again in ${minutes} min, or reset your password.`,
  },
  google: 'Continue with Google',
  terms: 'By continuing you agree to the Terms and Privacy Policy.',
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
