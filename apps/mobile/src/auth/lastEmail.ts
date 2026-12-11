import * as SecureStore from 'expo-secure-store';

/** The email last signed in with on this phone, to prefill Sign in. An email is personal data: keychain, not AsyncStorage. */
export const LAST_EMAIL_KEY = 'tonnage.auth.lastEmail';

const normalise = (email: string) => email.trim().toLowerCase();

export async function getLastEmail(): Promise<string | null> {
  try {
    const stored = await SecureStore.getItemAsync(LAST_EMAIL_KEY);
    return stored ? normalise(stored) : null;
  } catch {
    // A keychain that cannot be read only costs the prefill.
    return null;
  }
}

export async function setLastEmail(email: string): Promise<void> {
  const value = normalise(email);
  if (!value) return;
  try {
    await SecureStore.setItemAsync(LAST_EMAIL_KEY, value);
  } catch {
    // Best effort: signing in never fails because the prefill could not be saved.
  }
}
