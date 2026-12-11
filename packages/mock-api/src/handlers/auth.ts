import { can, refreshBodySchema, signOutBodySchema } from '@tonnage/shared';
import { dropDevice } from '../notifications.ts';
import { fromIso, toIso } from '../clock.ts';
import { ApiError, unauthenticated } from '../errors.ts';
import { route, type RouteDef } from '../router.ts';
import { memberships } from '../people.ts';
import { REFRESH_GRACE_MS, issueTokens, pruneTokens, revokeDevice, touchDevice } from '../sessions.ts';

export const authRoutes: RouteDef[] = [
  route('POST', '/v1/auth/refresh', {
    public: true,
    body: refreshBodySchema,
    async handler({ body, state, now }) {
      const rec = state.refreshTokens[body.refreshToken];
      if (!rec || rec.deviceId !== body.deviceId) throw unauthenticated();
      if (!state.people.some((p) => p.id === rec.personId)) throw unauthenticated();
      if (rec.rotatedAt !== null) {
        const successor = rec.successor;
        const successorLive =
          successor !== null && state.refreshTokens[successor.refreshToken]?.revokedAt === null;
        if (now - fromIso(rec.rotatedAt) < REFRESH_GRACE_MS && successorLive) {
          return { body: successor }; // identical retry within the grace window
        }
        revokeDevice(state, rec.personId, rec.deviceId, now); // reuse after grace: treat this phone as stolen
        throw unauthenticated();
      }
      if (rec.revokedAt !== null || now >= fromIso(rec.expiresAt)) throw unauthenticated();

      const membership = body.tenantId
        ? (memberships(state, rec.personId).find((u) => u.tenantId === body.tenantId) ?? null)
        : null;
      // A sync-only token (a locked phone's sync) is for people who capture weights in that business.
      if (body.scope === 'sync' && !(membership && can(membership.role, 'weighment.capture'))) {
        throw new ApiError(403, 'FORBIDDEN');
      }
      touchDevice(state, rec.personId, rec.deviceId, null, now, false);
      const pair = issueTokens(state, rec.personId, rec.deviceId, membership, now, body.scope);
      rec.rotatedAt = toIso(now);
      rec.successor = pair;
      pruneTokens(state, now);
      return { body: pair };
    },
  }),

  route('POST', '/v1/auth/sign-out', {
    public: true,
    body: signOutBodySchema,
    async handler({ body, state, now }) {
      const rec = state.refreshTokens[body.refreshToken];
      if (rec && rec.revokedAt === null) {
        rec.revokedAt = toIso(now);
        for (const u of state.users) if (u.personId === rec.personId) dropDevice(state, u.id, rec.deviceId);
        // Signed out on that phone: it leaves Signed-in phones (its other tokens are already dead or rotate).
        revokeDevice(state, rec.personId, rec.deviceId, now);
      }
      return { status: 204 };
    },
  }),
];
