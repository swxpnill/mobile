import { inviteUserBodySchema, membershipStatus, plantRule, updateUserBodySchema, type Role } from '@tonnage/shared';
import { toIso } from '../clock.ts';
import { ApiError, notFound, stale } from '../errors.ts';
import { route, type RouteDef } from '../router.ts';
import { memberships } from '../people.ts';
import { revokeAllForPerson } from '../sessions.ts';
import type { MockState, UserRec } from '../store.ts';
import { assertNotLastOwner, authed, logActivity, newId, toUser, type Authed } from '../views.ts';

/** Validates plant count for the role (422 PLANT_RULE) and that every plant is in the tenant (404). */
function checkPlants(
  state: MockState,
  tenantId: string,
  role: Role,
  plantIds: readonly string[],
): string[] {
  const unique = [...new Set(plantIds)];
  const rule = plantRule(role);
  if (unique.length < rule.min || unique.length > rule.max) {
    throw new ApiError(422, 'PLANT_RULE', {
      role,
      min: rule.min,
      max: rule.max === Infinity ? null : rule.max,
    });
  }
  for (const id of unique) {
    if (!state.plants.some((p) => p.id === id && p.tenantId === tenantId)) throw notFound();
  }
  return unique;
}

function findUser(state: MockState, a: Authed, id: string | undefined): UserRec {
  const u = state.users.find((x) => x.id === id && x.tenantId === a.user.tenantId);
  if (!u) throw notFound();
  return u;
}


export const userRoutes: RouteDef[] = [
  route('GET', '/v1/users', {
    action: 'users.manage',
    async handler(ctx) {
      const a = authed(ctx);
      return { body: ctx.state.users.filter((u) => u.tenantId === a.user.tenantId).map((u) => toUser(u, ctx.now)) };
    },
  }),

  route('POST', '/v1/users', {
    action: 'users.manage',
    idempotent: true,
    body: inviteUserBodySchema,
    async handler(ctx) {
      const a = authed(ctx);
      const { body, state, now } = ctx;
      const plantIds = checkPlants(state, a.user.tenantId, body.role, body.plantIds);
      const at = toIso(now);
      // TON-65: with an email, the business already holds that person when a row has it (or the member's account does);
      // without one (phone-era, removed in TON-65 Task 14) the mobile decides, as before.
      const sameEmail = (u: UserRec) =>
        u.email === body.email ||
        (u.personId !== null && state.people.find((p) => p.id === u.personId)?.email === body.email);
      const existing = state.users.find(
        (u) => u.tenantId === a.user.tenantId && (body.email ? sameEmail(u) : u.mobile === body.mobile),
      );
      if (existing) {
        // A declined or expired invitation is sent again; anything else is a person already here.
        const status = membershipStatus(existing, now);
        if (status !== 'declined' && status !== 'expired') {
          throw new ApiError(409, body.email ? 'EMAIL_EXISTS' : 'MOBILE_EXISTS');
        }
        Object.assign(existing, {
          name: body.name,
          mobile: body.mobile,
          email: body.email ?? existing.email,
          role: body.role,
          plantIds,
          invitedAt: at,
          declinedAt: null,
          invitedBy: a.user.id,
          version: existing.version + 1,
          updatedAt: at,
        });
        logActivity(state, a, now, { entityType: 'user', entityId: existing.id, action: 'user.invited' });
        return { status: 200, body: toUser(existing, now) };
      }
      const rec: UserRec = {
        id: newId(),
        tenantId: a.user.tenantId,
        name: body.name,
        mobile: body.mobile,
        email: body.email ?? null,
        role: body.role,
        plantIds,
        active: true,
        version: 1,
        preferences: { unitBasis: 'mt' },
        invitedAt: at,
        lastSeenAt: null,
        personId: null,
        joinedAt: null,
        declinedAt: null,
        invitedBy: a.user.id,
        createdAt: at,
        updatedAt: at,
      };
      state.users.push(rec);
      logActivity(state, a, now, { entityType: 'user', entityId: rec.id, action: 'user.invited' });
      return { status: 201, body: toUser(rec, now) };
    },
  }),

  route('PATCH', '/v1/users/:id', {
    action: 'users.manage',
    body: updateUserBodySchema,
    async handler(ctx) {
      const a = authed(ctx);
      const { body, state, now } = ctx;
      const u = findUser(state, a, ctx.params.id);
      if (body.version !== u.version) throw stale();
      const role = body.role ?? u.role;
      const roleChanged = role !== u.role;
      // owner/city_staff hold no plants: switching to them clears plants unless some were sent.
      const requested = body.plantIds ?? (plantRule(role).max === 0 ? [] : u.plantIds);
      const plantIds = checkPlants(state, a.user.tenantId, role, requested);
      if (roleChanged && u.role === 'owner') assertNotLastOwner(state, u);

      if (body.name !== undefined) u.name = body.name;
      u.role = role;
      u.plantIds = plantIds;
      u.version += 1;
      u.updatedAt = toIso(now);
      logActivity(state, a, now, {
        entityType: 'user',
        entityId: u.id,
        action: 'user.updated',
        ...(roleChanged ? { meta: { role } } : {}),
      });
      return { body: toUser(u, now) };
    },
  }),

  route('POST', '/v1/users/:id/deactivate', {
    action: 'users.manage',
    async handler(ctx) {
      const a = authed(ctx);
      const { state, now } = ctx;
      const u = findUser(state, a, ctx.params.id);
      if (u.active) {
        assertNotLastOwner(state, u);
        u.active = false;
        u.version += 1;
        u.updatedAt = toIso(now);
        // Suspension is per business (D5): the phone is signed out only when nothing else is left.
        if (u.personId && memberships(state, u.personId).length === 0) revokeAllForPerson(state, u.personId, now);
        logActivity(state, a, now, {
          entityType: 'user',
          entityId: u.id,
          action: 'user.deactivated',
        });
      }
      return { body: toUser(u, now) };
    },
  }),

  route('POST', '/v1/users/:id/reactivate', {
    action: 'users.manage',
    async handler(ctx) {
      const a = authed(ctx);
      const { state, now } = ctx;
      const u = findUser(state, a, ctx.params.id);
      if (!u.active) {
        u.active = true;
        u.version += 1;
        u.updatedAt = toIso(now);
        logActivity(state, a, now, {
          entityType: 'user',
          entityId: u.id,
          action: 'user.reactivated',
        });
      }
      return { body: toUser(u, now) };
    },
  }),
];
