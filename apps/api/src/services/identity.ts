import {
  DEFAULT_TENANT_SETTINGS,
  MAX_OWNED_TENANTS,
  TENANT_CREATE_DEDUPE_MS,
  TRIAL_MS,
  membershipStatus,
  type CreateTenantResponse,
  type TenantAccess,
} from '@tonnage/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { activeMembership, personById, personMemberships, setPersonName, type PersonRow } from '../auth/people.ts';
import type { Tokens } from '../auth/tokens.ts';
import { withTenant, type Db, type Tx } from '../db/client.ts';
import { tenants, users } from '../db/schema/index.ts';
import { AppError } from '../http/errors.ts';
import type { PersonAuth } from '../http/route.ts';

/**
 * Sign-up, entering a business, invitations (TON-62): the person routes' writes. Each runs in its
 * own transaction; tenant rows are written with that tenant set (RLS).
 */

const notFound = () => new AppError(404, 'NOT_FOUND');

async function tenantAccess(
  tokens: Tokens,
  m: { userId: string; tenantId: string },
  person: PersonAuth,
  now: number,
): Promise<TenantAccess> {
  const access = await tokens.issueTenantAccess(
    { id: m.userId, tenantId: m.tenantId, personId: person.id },
    person.deviceId,
    now,
  );
  return { accessToken: access.token, accessExpiresAt: access.expiresAt, tenantId: m.tenantId };
}

/** Marks the membership used ("Last used" on Choose business), in the caller's transaction. */
async function markEntered(tx: Tx, tenantId: string, userId: string, now: number): Promise<void> {
  await withTenant(tx, tenantId, (ttx) =>
    ttx.update(users).set({ lastSeenAt: new Date(now) }).where(eq(users.id, userId)),
  );
}

/** `POST /v1/session/tenant`: an access token for a business the person has joined and is active in. */
export async function enterTenant(db: Db, tokens: Tokens, person: PersonAuth, tenantId: string, now: number): Promise<TenantAccess> {
  return db.transaction(async (tx) => {
    const m = await activeMembership(tx, person.id, tenantId);
    if (!m) throw notFound();
    await markEntered(tx, m.tenantId, m.userId, now);
    return tenantAccess(tokens, m, person, now);
  });
}

/**
 * `POST /v1/tenants`: a new business with the person as its owner (default settings, nothing else).
 * The person's row lock serialises their creations, so the 10-minute repeat and the owner limit are
 * decided exactly.
 */
export async function createTenant(
  db: Db,
  tokens: Tokens,
  person: PersonAuth,
  body: { personName: string; tenantName: string },
  now: number,
): Promise<{ status: 200 | 201; body: CreateTenantResponse }> {
  return db.transaction(async (tx) => {
    const locked: PersonRow | null = await personById(tx, person.id, true);
    if (!locked) throw new AppError(401, 'UNAUTHENTICATED');
    const owned = (await personMemberships(tx, person.id)).filter((m) => m.active && m.role === 'owner');

    // A retry of the same request (its answer was lost) returns the business it already made.
    if (owned.length > 0) {
      const recent = await tx
        .select({ id: tenants.id, name: tenants.name, createdAt: tenants.createdAt })
        .from(tenants)
        .where(
          and(
            inArray(
              tenants.id,
              owned.map((m) => m.tenantId),
            ),
            eq(tenants.createdByPersonId, person.id),
            eq(tenants.name, body.tenantName),
          ),
        );
      const same = recent.find((t) => now - t.createdAt.getTime() < TENANT_CREATE_DEDUPE_MS);
      const m = same ? owned.find((o) => o.tenantId === same.id) : undefined;
      if (same && m) {
        await markEntered(tx, m.tenantId, m.userId, now);
        const access = await tenantAccess(tokens, m, person, now);
        return { status: 200, body: { ...access, tenant: { id: same.id, name: same.name } } };
      }
    }
    if (owned.length >= MAX_OWNED_TENANTS) throw new AppError(422, 'TENANT_LIMIT');

    const tenantId = uuidv7();
    const userId = uuidv7();
    const at = new Date(now);
    await tx.execute(
      sql`select create_tenant(${tenantId}, ${body.tenantName}, ${JSON.stringify(DEFAULT_TENANT_SETTINGS)}::jsonb,
                               ${person.id}, ${at}, ${new Date(now + TRIAL_MS)})`,
    );
    await withTenant(tx, tenantId, (ttx) =>
      ttx.insert(users).values({
        id: userId,
        tenantId,
        name: body.personName,
        mobile: locked.mobile,
        email: locked.email,
        role: 'owner',
        active: true,
        invitedAt: at,
        lastSeenAt: at,
        personId: person.id,
        joinedAt: at,
        createdAt: at,
        updatedAt: at,
      }),
    );
    if (locked.name === null) await setPersonName(tx, person.id, body.personName, now);
    const access = await tenantAccess(tokens, { userId, tenantId }, person, now);
    return { status: 201, body: { ...access, tenant: { id: tenantId, name: body.tenantName } } };
  });
}

interface InvitationRow extends Record<string, unknown> {
  tenant_id: string;
  mobile: string;
  person_id: string | null;
  active: boolean;
  joined_at: Date | null;
  declined_at: Date | null;
  invited_at: Date;
}

/** The invitation `id` if it is to this person (verified email, or a proven mobile) and still open; 404 otherwise, 422 if expired. */
async function openInvitation(tx: Tx, person: PersonAuth, id: string, now: number): Promise<InvitationRow> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw notFound();
  const res = await tx.execute<InvitationRow>(
    sql`select tenant_id, mobile, person_id, active, joined_at, declined_at, invited_at from invitation_by_id(${id})`,
  );
  const row = res.rows[0];
  if (!row || row.person_id !== null) throw notFound();
  const isFor = await tx.execute<{ ok: boolean } & Record<string, unknown>>(
    sql`select invitation_is_for(${id}, ${person.id}) as ok`,
  );
  if (!isFor.rows[0]?.ok) throw notFound();
  const iso = (d: Date | null) => (d === null ? null : new Date(d).toISOString());
  const status = membershipStatus(
    {
      active: row.active,
      joinedAt: iso(row.joined_at),
      declinedAt: iso(row.declined_at),
      invitedAt: new Date(row.invited_at).toISOString(),
    },
    now,
  );
  if (status === 'expired') throw new AppError(422, 'INVITATION_EXPIRED');
  if (status !== 'invited') throw notFound();
  return row;
}

/** `POST /v1/invitations/:id/accept`: joins the business; the answer is a token for it. */
export async function acceptInvitation(db: Db, tokens: Tokens, person: PersonAuth, id: string, now: number): Promise<TenantAccess> {
  return db.transaction(async (tx) => {
    // The person's row lock first (the lock order of creating a business and of every token rotation):
    // a profile change in flight commits before this reads the contact number, or waits for this join
    // and then copies its number to this membership too. Either way the membership ends on the latest.
    const locked: PersonRow | null = await personById(tx, person.id, true);
    if (!locked) throw new AppError(401, 'UNAUTHENTICATED');
    const inv = await openInvitation(tx, person, id, now);
    const at = new Date(now);
    const [joined] = await withTenant(tx, inv.tenant_id, (ttx) =>
      ttx
        .update(users)
        .set({
          personId: person.id,
          mobile: locked.mobile, // spec 5.1: the contact number comes from the person's profile
          joinedAt: at,
          lastSeenAt: at,
          version: sql`${users.version} + 1`,
          updatedAt: at,
        })
        // Another accept that committed first wins; this one then finds nothing to join.
        .where(and(eq(users.id, id), isNull(users.personId), isNull(users.joinedAt), isNull(users.declinedAt)))
        .returning({ id: users.id, name: users.name }),
    );
    if (!joined) throw notFound();
    if (locked.name === null) await setPersonName(tx, person.id, joined.name, now);
    return tenantAccess(tokens, { userId: joined.id, tenantId: inv.tenant_id }, person, now);
  });
}

/** `POST /v1/invitations/:id/decline`: the invitation is dropped (the business may send it again). */
export async function declineInvitation(db: Db, person: PersonAuth, id: string, now: number): Promise<void> {
  await db.transaction(async (tx) => {
    const inv = await openInvitation(tx, person, id, now);
    const at = new Date(now);
    await withTenant(tx, inv.tenant_id, (ttx) =>
      ttx
        .update(users)
        .set({ declinedAt: at, version: sql`${users.version} + 1`, updatedAt: at })
        .where(and(eq(users.id, id), isNull(users.personId), isNull(users.declinedAt))),
    );
  });
}
