import type { Role } from '../roles.ts';

/** What the phone itself can check: nothing, a PIN/pattern/password, or face/fingerprint (+ PIN). */
export type PhoneSecurity = 'none' | 'secret' | 'biometric';

/**
 * Owner and city staff see prices and payments: their phone must have a screen lock. Plant roles
 * may use a Tonnage PIN instead. Judged over every active membership, since the lock guards the
 * phone before any business is chosen.
 */
export type LockNeed = 'phone_lock_required' | 'phone_or_pin';

export type UnlockMethod =
  | { kind: 'phone' }
  | { kind: 'tonnage_pin' }
  | { kind: 'set_tonnage_pin' }
  | { kind: 'set_phone_lock' };

export const PIN_LENGTH = 4;
export const PIN_MAX_TRIES = 5;
export const AUTO_LOCK_CHOICES_MS = [0, 60_000, 300_000, 900_000] as const;
export type AutoLockMs = (typeof AUTO_LOCK_CHOICES_MS)[number];
export const DEFAULT_AUTO_LOCK_MS: AutoLockMs = 300_000;
/** A Confirm it's you success covers further risky actions for this long. */
export const CONFIRM_VALID_MS = 120_000;

const MONEY_ROLES: ReadonlySet<Role> = new Set<Role>(['owner', 'city_staff']);

export function lockNeed(roles: readonly Role[]): LockNeed {
  return roles.some((r) => MONEY_ROLES.has(r)) ? 'phone_lock_required' : 'phone_or_pin';
}

/** The phone's own lock always wins; without one, a money role must set it, a plant role uses a PIN. */
export function unlockMethod(input: { security: PhoneSecurity; need: LockNeed; hasTonnagePin: boolean }): UnlockMethod {
  if (input.security !== 'none') return { kind: 'phone' };
  if (input.need === 'phone_lock_required') return { kind: 'set_phone_lock' };
  return input.hasTonnagePin ? { kind: 'tonnage_pin' } : { kind: 'set_tonnage_pin' };
}
