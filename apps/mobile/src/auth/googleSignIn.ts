/**
 * Google sign-in (TON-65 PR 3). Board 47 and E1 draw the button only when this says so; until the
 * Google task wires the native module (real builds only, never Expo Go) it stays off.
 */
export function showGoogleButton(): boolean {
  return false;
}
