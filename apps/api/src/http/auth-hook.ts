import type { Role, UnitBasis } from '@tonnage/shared';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { AccessClaims, Tokens } from '../auth/tokens.ts';
import type { Tx } from '../db/client.ts';
import { tenants, userPlants, users } from '../db/schema/index.ts';

/** The signed-in person, loaded inside the request's transaction. */
export interface AuthedUser {
  id: string;
  tenantId: string;
  tenantName: string;
  role: Role;
  plantIds: string[];
  name: string;
  mobile: string;
  personId: string | null;
  email: string;
  designation: string | null;
  joinedAt: Date | null;
  preferences: { unitBasis: UnitBasis };
}

const BEARER = /^Bearer\s+(\S+)$/i;

/** The claims of the request's bearer token, or null when there is none or it is not valid at `now`. */
export async function bearerClaims(
  tokens: Tokens,
  authorization: string | undefined,
  now: number,
): Promise<AccessClaims | null> {
  const token = BEARER.exec(authorization ?? '')?.[1];
  if (!token) return null;
  return tokens.verifyAccess(token, now);
}

/** The claims of a tenant token. */
export type TenantClaims = Extract<AccessClaims, { kind: 'tenant' }>;

/**
 * The token's membership, or null when it is missing, inactive, not joined or not this person's.
 * Runs in the tenant's transaction (RLS); no row lock, so reads never queue behind a write to it.
 */
export function loadAuthedUser(tx: Tx, claims: TenantClaims): Promise<AuthedUser | null> {
  return loadUser(tx, claims.tenantId, claims.userId, claims.personId);
}

/**
 * An active membership by id (with `personId`, also joined and that person's), or null. For a
 * request use `loadAuthedUser`; internal callers (the digest) have no token.
 */
export async function loadUser(
  tx: Tx,
  tenantId: string,
  userId: string,
  personId?: string,
): Promise<AuthedUser | null> {
  const [row] = await tx
    .select({
      id: users.id,
      tenantId: users.tenantId,
      tenantName: tenants.name,
      role: users.role,
      active: users.active,
      name: users.name,
      mobile: users.mobile,
      email: users.email,
      personId: users.personId,
      joinedAt: users.joinedAt,
      preferences: users.preferences,
    })
    .from(users)
    .innerJoin(tenants, eq(tenants.id, users.tenantId))
    .where(
      and(
        eq(users.id, userId),
        eq(users.tenantId, tenantId),
        personId === undefined ? undefined : eq(users.personId, personId),
        personId === undefined ? undefined : isNotNull(users.joinedAt),
      ),
    );
  if (!row?.active) return null;
  const plants = await tx
    .select({ plantId: userPlants.plantId })
    .from(userPlants)
    .where(eq(userPlants.userId, row.id))
    .orderBy(asc(userPlants.plantId));
  let email = row.email ?? '';
  let designation: string | null = null;
  if (row.personId) {
    const found = await tx.execute<{ email: string; designation: string | null }>(
      sql`select email, designation from auth_person_profile(${row.personId})`,
    );
    const p = found.rows[0];
    if (p) {
      email = p.email;
      designation = p.designation;
    }
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    tenantName: row.tenantName,
    role: row.role,
    plantIds: plants.map((p) => p.plantId),
    name: row.name,
    mobile: row.mobile,
    personId: row.personId,
    email,
    designation,
    joinedAt: row.joinedAt,
    preferences: { unitBasis: row.preferences.unitBasis },
  };
}
