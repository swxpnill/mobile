import { type LockNeed } from '@tonnage/shared';
import * as SecureStore from 'expo-secure-store';

/** `'1'` while a session is stored: a cold start knows to lock without reading the refresh token. */
export const SESSION_PRESENT_KEY = 'tonnage.session.present';
/** The strictest lock rule over the person's memberships, cached for offline and cold starts. */
export const NEED_KEY = 'tonnage.unlock.need';
/** The Tonnage PIN record (hash, salt, iterations); never the PIN. */
export const PIN_KEY = 'tonnage.unlock.pin';
/** Wrong Tonnage PINs in a row; survives restarts. */
export const PIN_FAILS_KEY = 'tonnage.unlock.pinFails';
export const AUTO_LOCK_KEY = 'tonnage.unlock.autoLockMs';
/** When the app last went to the background (ms), so a killed app still counts the time. */
export const BACKGROUNDED_KEY = 'tonnage.unlock.backgroundedAt';

const UNLOCK_KEYS = [NEED_KEY, PIN_KEY, PIN_FAILS_KEY, AUTO_LOCK_KEY, BACKGROUNDED_KEY] as const;

/** Keychain options for every unlock key (iOS honours them; a no-op on Android). */
export const secureOpts: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** The cached rule; unknown → the strict one (fail closed). */
export async function readNeed(): Promise<LockNeed> {
  const v = await SecureStore.getItemAsync(NEED_KEY);
  return v === 'phone_or_pin' ? 'phone_or_pin' : 'phone_lock_required';
}

export async function writeNeed(need: LockNeed): Promise<void> {
  await SecureStore.setItemAsync(NEED_KEY, need, secureOpts);
}

/** Every unlock key, on any sign-out. */
export async function forgetUnlock(): Promise<void> {
  for (const k of UNLOCK_KEYS) await SecureStore.deleteItemAsync(k);
}
