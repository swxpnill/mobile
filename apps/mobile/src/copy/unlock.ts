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
} as const;

/** "+91 ••••• ••012" from "+919100000012": only the last three digits show. */
export function maskedMobile(mobile: string | null): string | null {
  const d = (mobile ?? '').replace(/\D/g, '');
  if (d.length < 10) return null;
  return `+91 ••••• ••${d.slice(-3)}`;
}
