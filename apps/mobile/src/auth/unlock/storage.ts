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

/** Who is signed in on this phone ({ name, mobile }), for the lock screen's greeting offline. */
export const LOCK_PERSON_KEY = 'tonnage.unlock.person';

const UNLOCK_KEYS = [NEED_KEY, PIN_KEY, PIN_FAILS_KEY, AUTO_LOCK_KEY, BACKGROUNDED_KEY, LOCK_PERSON_KEY] as const;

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

export interface LockPerson {
  name: string | null;
  mobile: string;
}

export async function rememberPerson(p: LockPerson): Promise<void> {
  await SecureStore.setItemAsync(LOCK_PERSON_KEY, JSON.stringify({ name: p.name, mobile: p.mobile }), secureOpts);
}

export async function readPerson(): Promise<LockPerson | null> {
  try {
    const v = JSON.parse((await SecureStore.getItemAsync(LOCK_PERSON_KEY)) ?? 'null') as unknown;
    if (v && typeof v === 'object' && typeof (v as LockPerson).mobile === 'string') {
      const { name, mobile } = v as LockPerson;
      return { name: typeof name === 'string' ? name : null, mobile };
    }
  } catch {
    // a damaged record only loses the greeting
  }
  return null;
}

/** Whether a Tonnage PIN is set on this phone. */
export async function hasPinRecord(): Promise<boolean> {
  return (await SecureStore.getItemAsync(PIN_KEY)) !== null;
}
