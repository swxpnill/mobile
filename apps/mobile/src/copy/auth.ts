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
  /** Board E2. */
  create: {
    back: 'Back',
    title: 'Create your account',
    lead: 'For owners and staff. Invited? Use the email your owner added.',
    name: 'Full name',
    email: 'Email',
    emailHint: 'You’ll sign in with this. We’ll send a code to confirm it.',
    mobile: 'Mobile number',
    mobileHint: 'For calls and WhatsApp from your team — not used to sign in.',
    password: 'Password',
    confirm: 'Confirm password',
    match: 'Passwords match',
    noMatch: 'Passwords don’t match',
    submit: 'Create account',
    haveAccount: 'Already have an account?',
    signIn: 'Sign in',
    nameMissing: 'Enter your name',
    emailInvalid: 'Enter an email like name@company.com',
    /** RATE_LIMITED: minutes from Retry-After, rounded up. */
    tooMany: (minutes: number | undefined) =>
      minutes === undefined
        ? 'Too many tries. Try again later.'
        : `Too many tries. Try again in ${minutes} min.`,
  },
  /** Board E3. */
  verify: {
    back: 'Back',
    title: 'Check your email',
    lead: 'Enter the 6-digit code we sent to',
    expiresIn: (mmss: string) => `Code expires in ${mmss}. Pasting the code fills all boxes.`,
    expired: 'This code has expired. Send a new one.',
    openEmail: 'Open email app',
    notGot: 'Didn’t get it?',
    spam: 'Check Spam or Promotions.',
    resendIn: (mmss: string) => `You can ask for a new code in ${mmss}.`,
    resend: 'Send a new code',
    resent: 'New code sent. Check your email.',
    wrongEmail: 'Wrong email?',
    change: 'Change it',
    submit: 'Verify & continue',
    codeInvalid: 'That code is not right. Try again.',
    codeExpired: 'That code has expired. Send a new one.',
    codeLocked: 'Too many wrong codes. Send a new one.',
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
