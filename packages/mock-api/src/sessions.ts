import type { TenantAccess, TokenPair } from '@tonnage/shared';
import { v7 } from 'uuid';
import { DAY, MINUTE, fromIso, toIso } from './clock.ts';
import type { MockState, PersonRec, UserRec } from './store.ts';

export const ACCESS_TTL_MS = 15 * MINUTE;
export const REFRESH_TTL_MS = 60 * DAY;
export const REFRESH_GRACE_MS = 30 * 1000;

const opaque = (prefix: string) => `${prefix}_${v7().replace(/-/g, '')}${v7().replace(/-/g, '')}`;

/** An active membership the person has joined: the only kind a tenant token is issued for. */
export function isJoinedActive(u: UserRec): boolean {
  return u.active && u.joinedAt !== null && u.personId !== null;
}

function issueAccess(
  state: MockState,
  personId: string,
  user: UserRec | null,
  deviceId: string,
  now: number,
  scope?: 'sync',
) {
  const accessToken = opaque('at');
  const accessExpiresAt = toIso(now + ACCESS_TTL_MS);
  state.accessTokens[accessToken] = {
    personId,
    userId: user?.id ?? null,
    deviceId,
    expiresAt: accessExpiresAt,
    ...(scope ? { scope } : {}),
  };
  return { accessToken, accessExpiresAt };
}

/**
 * Records that the person used this phone: creates it, or updates when it was last seen (and its
 * name when one is given). `revive` (a fresh OTP sign-in) lists a signed-out phone again.
 */
export function touchDevice(
  state: MockState,
  personId: string,
  deviceId: string,
  name: string | null,
  now: number,
  revive: boolean,
): void {
  const at = toIso(now);
  const found = state.personDevices.find((d) => d.id === deviceId && d.personId === personId);
  if (!found) {
    state.personDevices.push({ id: deviceId, personId, name, createdAt: at, lastSeenAt: at, revokedAt: null });
    return;
  }
  found.lastSeenAt = at;
  if (name !== null) found.name = name;
  if (revive) found.revokedAt = null;
}

/** The access-token scope of a live token (`full` when unscoped), or null for no valid token. */
export function accessScope(state: MockState, authorization: string | undefined, now: number): 'full' | 'sync' | null {
  const rec = liveAccess(state, authorization, now);
  return rec ? (rec.scope ?? 'full') : null;
}

/** An access token into `user`'s business; marks the membership used. */
export function issueTenantAccess(state: MockState, user: UserRec, deviceId: string, now: number): TenantAccess {
  if (!user.personId) throw new Error('issueTenantAccess: membership has no person');
  user.lastSeenAt = toIso(now);
  return { ...issueAccess(state, user.personId, user, deviceId, now), tenantId: user.tenantId };
}

/** A fresh refresh token for the person on `deviceId`, with a person or (given `user`) tenant access token. */
export function issueTokens(
  state: MockState,
  personId: string,
  deviceId: string,
  user: UserRec | null,
  now: number,
  scope?: 'sync',
): TokenPair {
  const refreshToken = opaque('rt');
  state.refreshTokens[refreshToken] = {
    personId,
    deviceId,
    expiresAt: toIso(now + REFRESH_TTL_MS),
    revokedAt: null,
    rotatedAt: null,
    successor: null,
  };
  if (user && scope) {
    const access = issueAccess(state, personId, user, deviceId, now, scope);
    return { ...access, refreshToken, tenantId: user.tenantId, scope };
  }
  if (user) {
    const access = issueTenantAccess(state, user, deviceId, now);
    return { accessToken: access.accessToken, accessExpiresAt: access.accessExpiresAt, refreshToken, tenantId: user.tenantId };
  }
  return { ...issueAccess(state, personId, null, deviceId, now), refreshToken, tenantId: null };
}

function liveAccess(state: MockState, authorization: string | undefined, now: number) {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? '')?.[1];
  if (!token) return null;
  const rec = state.accessTokens[token];
  if (!rec) return null;
  if (now >= fromIso(rec.expiresAt)) {
    delete state.accessTokens[token];
    return null;
  }
  return rec;
}

/** A tenant token's membership when it is still active and joined, or null (person tokens too). */
export function authenticate(state: MockState, authorization: string | undefined, now: number): UserRec | null {
  const rec = liveAccess(state, authorization, now);
  if (!rec?.userId) return null;
  const user = state.users.find((u) => u.id === rec.userId);
  return user && isJoinedActive(user) ? user : null;
}

export interface PersonAuth {
  person: PersonRec;
  deviceId: string;
}

/** The person behind a person or tenant token, or null. */
export function authenticatePerson(state: MockState, authorization: string | undefined, now: number): PersonAuth | null {
  const rec = liveAccess(state, authorization, now);
  if (!rec) return null;
  const person = state.people.find((p) => p.id === rec.personId);
  return person ? { person, deviceId: rec.deviceId } : null;
}

/** Revokes every refresh token of the person on one phone (reuse detection, sign out of a phone). */
export function revokeDevice(state: MockState, personId: string, deviceId: string, now: number): void {
  const at = toIso(now);
  for (const d of state.personDevices) {
    if (d.personId === personId && d.id === deviceId && d.revokedAt === null) d.revokedAt = at;
  }
  for (const rec of Object.values(state.refreshTokens)) {
    if (rec.personId === personId && rec.deviceId === deviceId && rec.revokedAt === null) rec.revokedAt = at;
  }
}

/**
 * Revokes every refresh token of the person, on every phone. Access tokens stay valid until expiry,
 * but every request re-checks that the membership is still active.
 */
export function revokeAllForPerson(state: MockState, personId: string, now: number): void {
  const at = toIso(now);
  for (const rec of Object.values(state.refreshTokens)) {
    if (rec.personId === personId && rec.revokedAt === null) rec.revokedAt = at;
  }
}

/** Removes expired access tokens, long-dead refresh tokens and day-old OTP sends. */
export function pruneTokens(state: MockState, now: number): void {
  for (const [k, rec] of Object.entries(state.accessTokens)) {
    if (now >= fromIso(rec.expiresAt)) delete state.accessTokens[k];
  }
  for (const [k, rec] of Object.entries(state.refreshTokens)) {
    if (now >= fromIso(rec.expiresAt)) delete state.refreshTokens[k];
  }
  state.otpSends = state.otpSends.filter((s) => now - fromIso(s.at) < DAY);
}

/** A tenant pair for a joined membership (demo sign-in and in-process tests). */
export function issueTokensForUser(state: MockState, userId: string, deviceId: string, now: number): TokenPair {
  const user = state.users.find((u) => u.id === userId);
  if (!user || !isJoinedActive(user) || !user.personId) throw new Error(`issueTokensForUser: ${userId} is not a joined, active member`);
  return issueTokens(state, user.personId, deviceId, user, now);
}
