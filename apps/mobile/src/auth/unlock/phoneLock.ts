import type { PhoneSecurity } from '@tonnage/shared';
import * as LocalAuthentication from 'expo-local-authentication';
import { unlockCopy } from '../../copy/unlock';

/** What the phone itself can check, from Android's enrolled security level. */
export async function phoneSecurity(): Promise<PhoneSecurity> {
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    if (level === LocalAuthentication.SecurityLevel.NONE) return 'none';
    if (level === LocalAuthentication.SecurityLevel.SECRET) return 'secret';
    return 'biometric';
  } catch {
    return 'none';
  }
}

export type PhoneAuthResult = 'ok' | 'cancelled' | 'lockout' | 'unavailable' | 'failed';

/**
 * Android's own check: face or fingerprint, falling back to the phone's PIN, pattern or password
 * (`disableDeviceFallback: false`). Never throws.
 */
export async function authenticateWithPhone(prompt: string): Promise<PhoneAuthResult> {
  try {
    const r = await LocalAuthentication.authenticateAsync({
      promptMessage: prompt,
      cancelLabel: unlockCopy.cancelLabel,
      disableDeviceFallback: false,
    });
    if (r.success) return 'ok';
    switch (r.error) {
      case 'user_cancel':
      case 'system_cancel':
      case 'app_cancel':
        return 'cancelled';
      case 'lockout':
        return 'lockout';
      case 'not_enrolled':
      case 'passcode_not_set':
      case 'not_available':
        return 'unavailable';
      default:
        return 'failed';
    }
  } catch {
    return 'failed';
  }
}
