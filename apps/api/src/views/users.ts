import { membershipStatus, type Me, type User } from '@tonnage/shared';
import type { users } from '../db/schema/index.ts';
import type { AuthedUser } from '../http/auth-hook.ts';

type UserRow = typeof users.$inferSelect;

/** The membership's status at `now` (shared `membershipStatus`: derived, never stored). */
export function userStatus(
  u: Pick<UserRow, 'active' | 'joinedAt' | 'declinedAt' | 'invitedAt'>,
  now: number,
): User['status'] {
  return membershipStatus(
    {
      active: u.active,
      joinedAt: u.joinedAt?.toISOString() ?? null,
      declinedAt: u.declinedAt?.toISOString() ?? null,
      invitedAt: u.invitedAt.toISOString(),
    },
    now,
  );
}

/** A user row and its plant ids as `userSchema`. */
export function toUser(u: UserRow, plantIds: readonly string[], now: number): User {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    mobile: u.mobile,
    role: u.role,
    plantIds: [...plantIds],
    active: u.active,
    status: userStatus(u, now),
    version: u.version,
  };
}

/** The signed-in person as `meSchema`. */
export function toMe(u: AuthedUser): Me {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    mobile: u.mobile,
    designation: u.designation,
    joinedAt: u.joinedAt?.toISOString() ?? null,
    role: u.role,
    plantIds: [...u.plantIds],
    preferences: { unitBasis: u.preferences.unitBasis },
    tenant: { id: u.tenantId, name: u.tenantName },
  };
}
