import { randomBytes } from 'node:crypto';
import { can, type TokenPair } from '@tonnage/shared';
import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { errors as joseErrors, jwtVerify, SignJWT } from 'jose';
import { v7 as uuidv7 } from 'uuid';
import { withTenant, type Db, type Tx } from '../db/client.ts';
import { pushDevices, refreshTokens, users } from '../db/schema/index.ts';
import { AppError } from '../http/errors.ts';
import { createSuccessorBox, hashesEqual, sha256Hex } from './crypto.ts';
import { activeMembership, markDeviceRevoked, personById, personMemberships, touchDevice } from './people.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Same values as the mock (`mock-api/src/sessions.ts`). Every window is half-open. */
export const ACCESS_TTL_MS = 15 * MINUTE;
/** Rolling: each rotation issues a token that lasts this long from then. */
export const REFRESH_TTL_MS = 60 * DAY;
export const REFRESH_GRACE_MS = 30_000;

/**
 * A tenant token (`sub` = the membership's user id, `tid`, `pid`, `did`) works on business routes; a
 * person token (`sub` = `pid`, `did`, no `tid`) only on person routes (sign-up, choosing a business).
 */
export type AccessClaims =
  | {
      kind: 'tenant';
      userId: string;
      tenantId: string;
      personId: string;
      deviceId: string;
      /** `sync` (claim `scp`): accepted only on routes marked `sync` (TON-62 PR 2). */
      scope: 'full' | 'sync';
    }
  | { kind: 'person'; personId: string; deviceId: string };

/** A joined membership a tenant token is issued for. */
export interface TokenUser {
  id: string;
  tenantId: string;
  personId: string;
}

export interface AccessToken {
  token: string;
  expiresAt: string;
}

export interface Tokens {
  issuePersonAccess(personId: string, deviceId: string, now: number): Promise<AccessToken>;
  issueTenantAccess(user: TokenUser, deviceId: string, now: number, scope?: 'sync'): Promise<AccessToken>;
  /** The claims of a valid HS256 access token at `now`, or null for anything else. */
  verifyAccess(token: string, now: number): Promise<AccessClaims | null>;
  /**
   * Stores a new refresh token (hashed) for the person on the phone and issues an access token: for
   * `tenant` when given (the caller has checked the membership), else a person token.
   */
  issuePair(
    tx: Tx,
    personId: string,
    deviceId: string,
    tenant: TokenUser | null,
    now: number,
    scope?: 'sync',
  ): Promise<TokenPair>;
  /**
   * Rotates a refresh token. The new pair is a tenant pair when `tenantId` names a business the
   * person has joined and is active in; otherwise a person pair (`tenantId: null`). A retry within
   * the grace window gets the identical pair; reuse after it revokes that phone's tokens (committed)
   * and is refused. Throws 401 UNAUTHENTICATED.
   */
  rotateRefresh(
    db: Db,
    token: string,
    deviceId: string,
    tenantId: string | undefined,
    now: number,
    scope?: 'sync',
  ): Promise<TokenPair>;
  /**
   * Revokes the person's refresh tokens on one phone and stops its pushes in every business. Takes
   * the person's row lock (before any token row's, the lock order).
   */
  revokeDevice(tx: Tx, personId: string, deviceId: string, now: number): Promise<void>;
  /**
   * Revokes every live refresh token of the person and drops any sealed successor, and stops their
   * pushes in every business. Takes the person's row lock first: a rotation in flight holds it, so
   * none can slip a new token past this.
   */
  revokeAllForPerson(tx: Tx, personId: string, now: number): Promise<void>;
  /**
   * Signs out every phone of the person except `keepDeviceId` (reset and change password): their
   * refresh tokens revoked, the phones marked signed out, their pushes stopped. Takes the person's row
   * lock first. Returns how many phones had a live session.
   */
  revokeOtherDevices(tx: Tx, personId: string, keepDeviceId: string, now: number): Promise<number>;
  /** Revokes this refresh token and stops pushes to its phone; an unknown token is a no-op. */
  signOut(db: Db, token: string, now: number): Promise<void>;
}

const refused = () => new AppError(401, 'UNAUTHENTICATED');
const newRefreshToken = () => `rt_${randomBytes(32).toString('base64url')}`;

/** Deletes push registrations of the person's memberships (every business), optionally one phone only. */
async function dropPushDevices(tx: Tx, personId: string, deviceId: string | null): Promise<void> {
  for (const m of await personMemberships(tx, personId)) {
    await withTenant(tx, m.tenantId, (ttx) =>
      ttx
        .delete(pushDevices)
        .where(
          deviceId === null
            ? eq(pushDevices.userId, m.userId)
            : and(eq(pushDevices.userId, m.userId), eq(pushDevices.deviceId, deviceId)),
        ),
    );
  }
}

export function createTokens(secret: string): Tokens {
  const key = new TextEncoder().encode(secret);
  const box = createSuccessorBox(secret);

  async function sign(claims: Record<string, string>, subject: string, now: number): Promise<AccessToken> {
    // JWT times are whole seconds. Rounding the issue time down means the token never outlives the
    // expiry the app is told, and the window stays exactly 15 min, half-open.
    const iat = Math.floor(now / 1000);
    const exp = iat + ACCESS_TTL_MS / 1000;
    const token = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(subject)
      .setIssuedAt(iat)
      .setExpirationTime(exp)
      .sign(key);
    return { token, expiresAt: new Date(exp * 1000).toISOString() };
  }

  const issuePersonAccess: Tokens['issuePersonAccess'] = (personId, deviceId, now) =>
    sign({ pid: personId, did: deviceId }, personId, now);

  const issueTenantAccess: Tokens['issueTenantAccess'] = (user, deviceId, now, scope) =>
    sign({ tid: user.tenantId, pid: user.personId, did: deviceId, ...(scope ? { scp: scope } : {}) }, user.id, now);

  const verifyAccess: Tokens['verifyAccess'] = async (token, now) => {
    try {
      const { payload } = await jwtVerify(token, key, {
        algorithms: ['HS256'],
        currentDate: new Date(now),
        requiredClaims: ['sub', 'iat', 'exp'],
      });
      const { sub, tid, pid, did, scp } = payload;
      if (typeof sub !== 'string' || typeof pid !== 'string' || typeof did !== 'string') return null;
      if (tid === undefined) return sub === pid && scp === undefined ? { kind: 'person', personId: pid, deviceId: did } : null;
      if (typeof tid !== 'string') return null;
      if (scp !== undefined && scp !== 'sync') return null;
      return { kind: 'tenant', userId: sub, tenantId: tid, personId: pid, deviceId: did, scope: scp === 'sync' ? 'sync' : 'full' };
    } catch (error) {
      if (error instanceof joseErrors.JOSEError) return null; // expired, forged, malformed
      throw error;
    }
  };

  const issuePair: Tokens['issuePair'] = async (tx, personId, deviceId, tenant, now, scope) => {
    const access = tenant
      ? await issueTenantAccess(tenant, deviceId, now, scope)
      : await issuePersonAccess(personId, deviceId, now);
    const refreshToken = newRefreshToken();
    const at = new Date(now);
    await tx.insert(refreshTokens).values({
      id: uuidv7(),
      personId,
      deviceId,
      tokenHash: sha256Hex(refreshToken),
      expiresAt: new Date(now + REFRESH_TTL_MS),
      createdAt: at,
      updatedAt: at,
    });
    return {
      accessToken: access.token,
      refreshToken,
      accessExpiresAt: access.expiresAt,
      tenantId: tenant?.tenantId ?? null,
      ...(tenant && scope ? { scope } : {}),
    };
  };

  /** Revokes live tokens (and sealed successors) matching `where`. The caller holds the person lock. */
  async function revokeTokens(tx: Tx, personId: string, deviceId: string | null, now: number) {
    const at = new Date(now);
    await tx
      .update(refreshTokens)
      .set({
        revokedAt: sql`coalesce(${refreshTokens.revokedAt}, ${at})`,
        successorEnc: null,
        updatedAt: at,
      })
      .where(
        and(
          eq(refreshTokens.personId, personId),
          deviceId === null ? undefined : eq(refreshTokens.deviceId, deviceId),
          or(isNull(refreshTokens.revokedAt), isNotNull(refreshTokens.successorEnc)),
        ),
      );
  }

  const revokeDevice: Tokens['revokeDevice'] = async (tx, personId, deviceId, now) => {
    await personById(tx, personId, true);
    await revokeTokens(tx, personId, deviceId, now);
    await markDeviceRevoked(tx, personId, deviceId, now);
    await dropPushDevices(tx, personId, deviceId);
  };

  const revokeAllForPerson: Tokens['revokeAllForPerson'] = async (tx, personId, now) => {
    await personById(tx, personId, true);
    await revokeTokens(tx, personId, null, now);
    // Their phones stop receiving pushes at once (F5 Ruling 7).
    await dropPushDevices(tx, personId, null);
  };

  const revokeOtherDevices: Tokens['revokeOtherDevices'] = async (tx, personId, keepDeviceId, now) => {
    await personById(tx, personId, true);
    const res = await tx.execute<{ device_id: string }>(
      sql`select device_id from auth_revoke_other_devices(${personId}, ${keepDeviceId}, ${new Date(now)})`,
    );
    // Sealed successors of the other phones' rotated tokens go too, so no grace retry revives one.
    await tx
      .update(refreshTokens)
      .set({ successorEnc: null, updatedAt: new Date(now) })
      .where(
        and(
          eq(refreshTokens.personId, personId),
          sql`${refreshTokens.deviceId} is distinct from ${keepDeviceId}`,
          isNotNull(refreshTokens.successorEnc),
        ),
      );
    for (const r of res.rows) await dropPushDevices(tx, personId, r.device_id);
    return res.rows.length;
  };

  const rotateRefresh: Tokens['rotateRefresh'] = async (db, token, deviceId, tenantId, now, scope) => {
    const hash = sha256Hex(token);
    // Unlocked: a token row's person never changes, and the row is re-read under lock below.
    const [owner] = await db
      .select({ personId: refreshTokens.personId })
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, hash));
    if (!owner) throw refused();

    // A refusal returns (so its writes commit) and is thrown only after the commit (Ruling 5).
    const outcome = await db.transaction(async (tx): Promise<{ pair: TokenPair; userId: string | null } | 'forbidden' | null> => {
      // Lock order: the person row, then the token row (never the reverse, or two calls deadlock).
      // The person lock serialises every rotation and revoke of this person's tokens, so a revoke
      // can never miss a successor another phone is inserting at that moment.
      const person = await personById(tx, owner.personId, true);
      if (!person) return null;

      // The token row lock serialises concurrent refreshes of one token: the second waits, then sees
      // the rotation and takes the grace path (Review Focus 1).
      const [rec] = await tx
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, hash))
        .for('update');
      if (!rec || !hashesEqual(rec.tokenHash, hash) || rec.deviceId !== deviceId) return null;
      if (now >= rec.expiresAt.getTime()) return null;

      if (rec.rotatedAt !== null) {
        if (now - rec.rotatedAt.getTime() < REFRESH_GRACE_MS && rec.successorEnc !== null) {
          const successor = box.openSuccessor(rec.successorEnc);
          const [live] = await tx
            .select({ id: refreshTokens.id })
            .from(refreshTokens)
            .where(
              and(
                eq(refreshTokens.tokenHash, sha256Hex(successor.refreshToken)),
                isNull(refreshTokens.revokedAt),
              ),
            );
          if (live) return { pair: successor, userId: null }; // an identical retry within the grace window
        }
        // Reuse after the grace window: treat this phone as stolen (its tokens only).
        await revokeDevice(tx, rec.personId, rec.deviceId, now);
        return null;
      }
      if (rec.revokedAt !== null) return null;

      // Read without a user lock: a deactivation committing meanwhile is caught on the next request
      // (every request re-checks the membership) and its revoke-all waits for the person lock.
      const membership = tenantId === undefined ? null : await activeMembership(tx, rec.personId, tenantId);
      // A sync-only token (a locked phone's sync) is for people who capture weights in that business.
      // Refused before rotating, so the phone keeps its token.
      if (scope === 'sync' && !(membership && can(membership.role, 'weighment.capture'))) return 'forbidden';
      const tenant = membership ? { id: membership.userId, tenantId: membership.tenantId, personId: rec.personId } : null;
      await touchDevice(tx, deviceId, rec.personId, now, { revive: false });
      const next = await issuePair(tx, rec.personId, deviceId, tenant, now, scope);
      await tx
        .update(refreshTokens)
        .set({ rotatedAt: new Date(now), successorEnc: box.sealSuccessor(next), updatedAt: new Date(now) })
        .where(eq(refreshTokens.id, rec.id));
      return { pair: next, userId: tenant?.id ?? null };
    });
    if (outcome === null) throw refused();
    if (outcome === 'forbidden') throw new AppError(403, 'FORBIDDEN');
    if (outcome.userId !== null && outcome.pair.tenantId !== null) {
      await markUsed(db, outcome.pair.tenantId, outcome.userId, now);
    }
    return outcome.pair;
  };

  const signOut: Tokens['signOut'] = async (db, token, now) => {
    const hash = sha256Hex(token);
    await db.transaction(async (tx) => {
      const [rec] = await tx
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, hash))
        .for('update');
      if (!rec || !hashesEqual(rec.tokenHash, hash) || rec.revokedAt !== null) return;
      const at = new Date(now);
      await tx
        .update(refreshTokens)
        .set({ revokedAt: at, successorEnc: null, updatedAt: at })
        .where(eq(refreshTokens.id, rec.id));
      // This phone's notification devices in the person's businesses, so nothing more is pushed to it.
      await dropPushDevices(tx, rec.personId, rec.deviceId);
      // Signed out on that phone: it leaves Signed-in phones.
      await markDeviceRevoked(tx, rec.personId, rec.deviceId, now);
    });
  };

  return {
    issuePersonAccess,
    issueTenantAccess,
    verifyAccess,
    issuePair,
    rotateRefresh,
    revokeDevice,
    revokeAllForPerson,
    revokeOtherDevices,
    signOut,
  };
}

/**
 * "Last used" for Choose business: the membership was entered. Its own transaction after the token
 * commit, so it never holds a user row lock inside a rotation (deactivate locks users, then the
 * person: the reverse order would deadlock). Best effort: a lost update only reorders the list.
 */
export async function markUsed(db: Db, tenantId: string, userId: string, now: number): Promise<void> {
  try {
    await withTenant(db, tenantId, (tx) =>
      tx.update(users).set({ lastSeenAt: new Date(now) }).where(and(eq(users.id, userId), eq(users.active, true))),
    );
  } catch {
    // Not worth failing a sign-in over: the order of businesses is cosmetic.
  }
}
