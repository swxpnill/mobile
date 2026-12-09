import {
  type Invitation,
  type Membership,
  type Session,
  invitationExpiresAt,
  membershipStatus,
} from '@tonnage/shared';
import { isJoinedActive } from './sessions.ts';
import type { MockState, PersonRec, UserRec } from './store.ts';

/** The person's joined, active memberships. */
export function memberships(state: MockState, personId: string): UserRec[] {
  return state.users.filter((u) => u.personId === personId && isJoinedActive(u));
}

/**
 * Whether the invitation row is addressed to the person. TON-65 hybrid: an invitation with an email
 * is for the person whose VERIFIED email equals it; one without (phone-era, removed in TON-65
 * Task 14) still matches by mobile.
 */
export function invitationIsFor(u: UserRec, person: PersonRec): boolean {
  if (u.personId !== null) return false;
  if (u.email) return person.emailVerifiedAt !== null && person.email === u.email;
  return u.mobile === person.mobile && !person.mobileUnproven; // an unproven mobile is never identity
}

/** Pending invitations to the person: active, not joined, not declined, not expired. */
export function pendingInvitations(state: MockState, person: PersonRec, now: number): UserRec[] {
  return state.users.filter((u) => invitationIsFor(u, person) && membershipStatus(u, now) === 'invited');
}

const tenantName = (state: MockState, id: string) => state.tenants.find((t) => t.id === id)?.name ?? '';

function toMembership(state: MockState, u: UserRec): Membership {
  return {
    tenantId: u.tenantId,
    tenantName: tenantName(state, u.tenantId),
    userId: u.id,
    role: u.role,
    plantIds: [...u.plantIds],
    lastUsedAt: u.lastSeenAt,
  };
}

function toInvitation(state: MockState, u: UserRec): Invitation {
  return {
    id: u.id,
    tenantId: u.tenantId,
    tenantName: tenantName(state, u.tenantId),
    role: u.role,
    plantIds: [...u.plantIds],
    plantNames: u.plantIds.map((id) => state.plants.find((p) => p.id === id)?.name ?? ''),
    invitedByName: state.users.find((x) => x.id === u.invitedBy)?.name ?? null,
    invitedAt: u.invitedAt,
    expiresAt: invitationExpiresAt(u.invitedAt),
  };
}

/** `GET /v1/session`: businesses by last use (most recent first, never used last), then name. */
export function sessionOf(state: MockState, person: PersonRec, now: number): Session {
  const tenants = memberships(state, person.id)
    .map((u) => toMembership(state, u))
    .sort(
      (a, b) =>
        (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.tenantName.localeCompare(b.tenantName),
    );
  const invitations = pendingInvitations(state, person, now)
    .map((u) => toInvitation(state, u))
    .sort((a, b) => b.invitedAt.localeCompare(a.invitedAt));
  return { person: { id: person.id, mobile: person.mobile, ...(person.email ? { email: person.email } : {}), name: person.name }, tenants, invitations };
}
