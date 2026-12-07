/** TON-62 PR 2: lock screen, Set a screen lock, Tonnage PIN, Confirm it's you, Security. */
export const unlockCopy = {
  prompt: 'Unlock Tonnage',
  cancelLabel: 'Use code instead',
  welcome: (first: string | null) => (first ? `Welcome back, ${first}` : 'Welcome back'),
  lead: 'Use your face, fingerprint or phone PIN to continue.',
  unlock: 'Unlock',
  signInWithCode: 'Sign in with code',
  lockout: "Too many tries. Use your phone's PIN, or wait and try again.",
  failed: 'Not recognised. Try again, or sign in with a code.',
  setLockTitle: 'Set a screen lock to use Tonnage',
  setLockBody: 'You can see prices and payments, so this phone needs a screen lock.',
  setLockHint: 'Set a PIN, pattern or password in your phone settings, then come back.',
  openSettings: 'Open phone settings',
  signOut: 'Sign out',
  lockRemoved: 'Your phone no longer has a screen lock. Sign in again with a code.',
  pinEnter: 'Enter your Tonnage PIN',
  pinSetTitle: 'Set a 4-digit PIN',
  pinSetLead: "You'll use it to open Tonnage on this phone.",
  pinAgain: 'Enter it again',
  pinMismatch: "The PINs don't match. Start again.",
  pinProblems: {
    length: 'Use 4 digits',
    digits: 'Use digits only',
    repeated: 'Avoid the same digit four times',
    sequence: 'Avoid 1234-style runs',
    mobile_suffix: 'Avoid the end of your mobile number',
  },
  triesLeft: (n: number) => (n === 1 ? '1 try left' : `${n} tries left`),
  forgotPin: 'Forgot PIN?',
  forgotTitle: 'Forgot your PIN?',
  forgotBody: 'Sign in again with a code sent to your number, then set a new PIN. Your businesses stay as they are.',
  forgotGo: 'Sign in with a code',
  cancel: 'Cancel',
  wiped: 'Too many wrong PINs. Sign in again with a code.',
  digitEntered: (i: number) => `PIN digit ${i} of 4 entered`,
  deleteDigit: 'Delete digit',
  checking: 'Checking…',
  confirm: {
    deleteOrder: "Confirm it's you to delete this order",
    reversePayment: "Confirm it's you to reverse this payment",
    deactivate: (first: string) => `Confirm it's you to deactivate ${first}`,
    signOutPhone: "Confirm it's you to sign out that phone",
    notConfirmed: 'Not confirmed. Nothing was changed.',
  },
} as const;

/** "+91 ••••• ••012" from "+919100000012": only the last three digits show. */
export function maskedMobile(mobile: string | null): string | null {
  const d = (mobile ?? '').replace(/\D/g, '');
  if (d.length < 10) return null;
  return `+91 ••••• ••${d.slice(-3)}`;
}
