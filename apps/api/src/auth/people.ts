import {
  invitationExpiresAt,
  type Invitation,
  type Membership,
  type Role,
  type Session,
} from '@tonnage/shared';
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';

/**
 * People and their businesses across tenants (TON-62). `people` and `person_devices` are closed to
 * the runtime role; everything here goes through the security-definer functions in `rls.sql`.
 */

export interface PersonRow {
  id: string;
  mobile: string;
  name: string | null;
}

type Runner = Db | Tx;

/** The person for a number, created on first use (one per number, even when two arrive at once). */
export async function ensurePerson(db: Runner, id: string, mobile: string, now: number): Promise<PersonRow> {
  const res = await db.execute<PersonRow & Record<string, unknown>>(
    sql`select id, mobile, name from auth_ensure_person(${id}, ${mobile}, ${new Date(now)})`,
  );
  const row = res.rows[0];
  if (!row) throw new Error('auth_ensure_person returned no row');
  return { id: row.id, mobile: row.mobile, name: row.name };
}

/**
 * A person by id, or null. With `lock`, holds the person's row lock for the transaction: the lock
 * that orders every rotation and revoke of their refresh tokens (always before any token row's).
 */
export async function personById(db: Runner, id: string, lock = false): Promise<PersonRow | null> {
  const res = await db.execute<PersonRow & Record<string, unknown>>(
    sql`select id, mobile, name from auth_person(${id}, ${lock})`,
  );
  const row = res.rows[0];
  return row ? { id: row.id, mobile: row.mobile, name: row.name } : null;
}

export async function setPersonName(db: Runner, id: string, name: string, now: number): Promise<void> {
  await db.execute(sql`select auth_set_person_name(${id}, ${name}, ${new Date(now)})`);
}

/** Records the phone the person signed in on (seen again: no longer revoked). */
export async function touchDevice(db: Runner, deviceId: string, personId: string, now: number): Promise<void> {
  await db.execute(sql`select auth_touch_device(${deviceId}, ${personId}, ${new Date(now)})`);
}

export async function markDeviceRevoked(db: Runner, personId: string, deviceId: string, now: number): Promise<void> {
  await db.execute(sql`select auth_revoke_device(${personId}, ${deviceId}, ${new Date(now)})`);
}

export interface MembershipRow {
  tenantId: string;
  tenantName: string;
  userId: string;
  role: Role;
  plantIds: string[];
  lastSeenAt: Date | null;
  active: boolean;
  joinedAt: Date;
}

interface MembershipSql extends Record<string, unknown> {
  tenant_id: string;
  tenant_name: string;
  user_id: string;
  role: Role;
  plant_ids: string[];
  last_seen_at: Date | null;
  active: boolean;
  joined_at: Date;
}

/** Every business the person has joined, active or not (callers filter on `active`). */
export async function personMemberships(db: Runner, personId: string): Promise<MembershipRow[]> {
  const res = await db.execute<MembershipSql>(
    sql`select tenant_id, tenant_name, user_id, role, plant_ids, last_seen_at, active, joined_at
          from person_memberships(${personId})`,
  );
  return res.rows.map((r) => ({
    tenantId: r.tenant_id,
    tenantName: r.tenant_name,
    userId: r.user_id,
    role: r.role,
    plantIds: r.plant_ids,
    lastSeenAt: r.last_seen_at === null ? null : new Date(r.last_seen_at),
    active: r.active,
    joinedAt: new Date(r.joined_at),
  }));
}

/** The person's joined, active membership in `tenantId`, or null. */
export async function activeMembership(db: Runner, personId: string, tenantId: string): Promise<MembershipRow | null> {
  return (await personMemberships(db, personId)).find((m) => m.active && m.tenantId === tenantId) ?? null;
}

interface InvitationSql extends Record<string, unknown> {
  user_id: string;
  tenant_id: string;
  tenant_name: string;
  role: Role;
  plant_ids: string[];
  plant_names: string[];
  invited_by_name: string | null;
  invited_at: Date;
}

/** Pending invitations to a number at `now` (not joined, not declined, active, under 7 days old). */
export async function pendingInvitations(db: Runner, mobile: string, now: number): Promise<Invitation[]> {
  const res = await db.execute<InvitationSql>(
    sql`select user_id, tenant_id, tenant_name, role, plant_ids, plant_names, invited_by_name, invited_at
          from person_invitations(${mobile}, ${new Date(now)})`,
  );
  return res.rows.map((r) => {
    const invitedAt = new Date(r.invited_at).toISOString();
    return {
      id: r.user_id,
      tenantId: r.tenant_id,
      tenantName: r.tenant_name,
      role: r.role,
      plantIds: r.plant_ids,
      plantNames: r.plant_names,
      invitedByName: r.invited_by_name,
      invitedAt,
      expiresAt: invitationExpiresAt(invitedAt),
    };
  });
}

/** `GET /v1/session`: businesses by last use (most recent first, never used last), then by name. */
export async function loadSession(db: Runner, person: PersonRow, now: number): Promise<Session> {
  const tenants: Membership[] = (await personMemberships(db, person.id))
    .filter((m) => m.active)
    .map((m) => ({
      tenantId: m.tenantId,
      tenantName: m.tenantName,
      userId: m.userId,
      role: m.role,
      plantIds: m.plantIds,
      lastUsedAt: m.lastSeenAt?.toISOString() ?? null,
    }))
    .sort(
      (a, b) =>
        (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.tenantName.localeCompare(b.tenantName),
    );
  const invitations = (await pendingInvitations(db, person.mobile, now)).sort((a, b) =>
    b.invitedAt.localeCompare(a.invitedAt),
  );
  return { person: { id: person.id, mobile: person.mobile, name: person.name }, tenants, invitations };
}
