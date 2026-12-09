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
  /** The sign-in email (lower case); null for a phone-era person. */
  email: string | null;
}

/** A person found by email at sign-in: also whether the email is proven, and the password hash. */
export interface EmailPersonRow extends PersonRow {
  email: string;
  verified: boolean;
  passwordHash: string | null;
}

type Runner = Db | Tx;

/** The person for a number, created on first use (one per number, even when two arrive at once). */
export async function ensurePerson(db: Runner, id: string, mobile: string, now: number): Promise<PersonRow> {
  const res = await db.execute<PersonRow & Record<string, unknown>>(
    sql`select id, mobile, name from auth_ensure_person(${id}, ${mobile}, ${new Date(now)})`,
  );
  const row = res.rows[0];
  if (!row) throw new Error('auth_ensure_person returned no row');
  // A seeded person has an email as well as the proven mobile: the session shows it.
  const full = await personById(db, row.id);
  return full ?? { id: row.id, mobile: row.mobile, name: row.name, email: null };
}

/**
 * A person by id, or null. With `lock`, holds the person's row lock for the transaction: the lock
 * that orders every rotation and revoke of their refresh tokens (always before any token row's).
 */
export async function personById(db: Runner, id: string, lock = false): Promise<PersonRow | null> {
  const res = await db.execute<PersonRow & Record<string, unknown>>(
    sql`select id, mobile, name, email from auth_person(${id}, ${lock})`,
  );
  const row = res.rows[0];
  return row ? { id: row.id, mobile: row.mobile, name: row.name, email: row.email } : null;
}

/**
 * The person with this (normalised) email, or null. With `lock`, holds the person's row lock (the
 * same lock as `personById`). The only reader of the password hash besides `personPasswordHash`.
 */
export async function personByEmail(db: Runner, email: string, lock = false): Promise<EmailPersonRow | null> {
  const res = await db.execute<{
    id: string;
    mobile: string;
    name: string | null;
    email: string;
    email_verified_at: Date | null;
    password_hash: string | null;
  }>(sql`select id, mobile, name, email, email_verified_at, password_hash from auth_person_by_email(${email}, ${lock})`);
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    mobile: row.mobile,
    name: row.name,
    email: row.email,
    verified: row.email_verified_at !== null,
    passwordHash: row.password_hash,
  };
}

/** The person's stored password hash, or null when they have none (phone-era, or Google only). */
export async function personPasswordHash(db: Runner, personId: string): Promise<string | null> {
  const res = await db.execute<{ h: string | null }>(sql`select auth_person_password(${personId}) as h`);
  return res.rows[0]?.h ?? null;
}

export async function setPersonName(db: Runner, id: string, name: string, now: number): Promise<void> {
  await db.execute(sql`select auth_set_person_name(${id}, ${name}, ${new Date(now)})`);
}

/**
 * Records that the person used this phone. `name` (from verify) replaces the stored one; `revive`
 * (a fresh OTP sign-in) lists a signed-out phone again, a refresh does not.
 */
export async function touchDevice(
  db: Runner,
  deviceId: string,
  personId: string,
  now: number,
  opts: { name?: string | null; revive?: boolean } = {},
): Promise<void> {
  const name = opts.name ?? null;
  const revive = opts.revive ?? true;
  await db.execute(sql`select auth_touch_device(${deviceId}, ${personId}, ${new Date(now)}, ${name}::text, ${revive})`);
}

/** Whether the phone is (or was) the person's, signed out or not. */
export async function ownsDevice(db: Runner, personId: string, deviceId: string): Promise<boolean> {
  const res = await db.execute<{ owned: boolean }>(sql`select auth_has_device(${personId}, ${deviceId}) as owned`);
  return res.rows[0]?.owned === true;
}

export interface DeviceRow {
  id: string;
  name: string | null;
  createdAt: Date;
  lastSeenAt: Date;
}

/** The person's signed-in phones, newest use first (signed-out ones left out). */
export async function listDevices(db: Runner, personId: string): Promise<DeviceRow[]> {
  const res = await db.execute<{ id: string; name: string | null; created_at: Date; last_seen_at: Date }>(
    sql`select id, name, created_at, last_seen_at from auth_list_devices(${personId})`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    createdAt: new Date(r.created_at),
    lastSeenAt: new Date(r.last_seen_at),
  }));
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

/**
 * Pending invitations to a person at `now` (not joined, not declined, active, under 7 days old): by
 * verified email, or for a phone-era invitation by a proven mobile (`invitation_is_for` in rls.sql).
 */
export async function pendingInvitations(db: Runner, personId: string, now: number): Promise<Invitation[]> {
  const res = await db.execute<InvitationSql>(
    sql`select user_id, tenant_id, tenant_name, role, plant_ids, plant_names, invited_by_name, invited_at
          from person_invitations_for(${personId}, ${new Date(now)})`,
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
  const invitations = (await pendingInvitations(db, person.id, now)).sort((a, b) =>
    b.invitedAt.localeCompare(a.invitedAt),
  );
  // `email` is left out (not null) for a person who has none, as the mock does.
  const shown = { id: person.id, mobile: person.mobile, ...(person.email ? { email: person.email } : {}), name: person.name };
  return { person: shown, tenants, invitations };
}
