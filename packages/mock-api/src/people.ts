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

/** Pending invitations to the number: active, not joined, not declined, not expired. */
export function pendingInvitations(state: MockState, mobile: string, now: number): UserRec[] {
  return state.users.filter(
    (u) => u.mobile === mobile && u.personId === null && membershipStatus(u, now) === 'invited',
  );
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
  const invitations = pendingInvitations(state, person.mobile, now)
    .map((u) => toInvitation(state, u))
    .sort((a, b) => b.invitedAt.localeCompare(a.invitedAt));
  return { person: { id: person.id, mobile: person.mobile, name: person.name }, tenants, invitations };
}
