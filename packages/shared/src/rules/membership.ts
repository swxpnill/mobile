import type { UserStatus } from '../schemas/users.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** An invitation can be accepted for this long after it was sent (or last re-sent). */
export const INVITATION_TTL_MS = 7 * DAY_MS;

/** A person can own at most this many active businesses (422 `TENANT_LIMIT` past it). */
export const MAX_OWNED_TENANTS = 5;

/** A new business's trial: `trial_ends_at` = creation + 60 days (stored, not enforced yet). */
export const TRIAL_MS = 60 * DAY_MS;

/** OTP sends allowed, per rolling window; past them request-code answers 429 `RATE_LIMITED`. */
export const OTP_SEND_LIMITS = { perNumberHour: 5, perNumberDay: 10, perDeviceDay: 10 } as const;

/** A repeat "create business" with the same name from the same person within this window returns the first. */
export const TENANT_CREATE_DEDUPE_MS = 10 * 60 * 1000;

export interface MembershipFacts {
  active: boolean;
  joinedAt: string | null;
  declinedAt: string | null;
  invitedAt: string;
}

/** A membership's status as the Users screen and the API show it. Pure: derived, never stored. */
export function membershipStatus(m: MembershipFacts, now: number): UserStatus {
  if (!m.active) return 'inactive';
  if (m.joinedAt !== null) return 'active';
  if (m.declinedAt !== null) return 'declined';
  return now - Date.parse(m.invitedAt) >= INVITATION_TTL_MS ? 'expired' : 'invited';
}

/** When a pending invitation stops being acceptable. */
export function invitationExpiresAt(invitedAt: string): string {
  return new Date(Date.parse(invitedAt) + INVITATION_TTL_MS).toISOString();
}

/** Up to two upper-case letters for an avatar: first letters of the first two words, or of one word. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0] ?? '';
  const letters = words.length >= 2 ? first[0]! + words[1]![0]! : first.slice(0, 2);
  return letters.toUpperCase();
}
