import {
  DEFAULT_TENANT_SETTINGS,
  MAX_OWNED_TENANTS,
  TENANT_CREATE_DEDUPE_MS,
  createTenantBodySchema,
  membershipStatus,
  tenantSessionBodySchema,
} from '@tonnage/shared';
import { fromIso, toIso } from '../clock.ts';
import { ApiError, notFound, unauthenticated } from '../errors.ts';
import { invitationIsFor, memberships, sessionOf } from '../people.ts';
import { type HandlerCtx, route, type RouteDef } from '../router.ts';
import { type PersonAuth, issueTenantAccess } from '../sessions.ts';
import type { UserRec } from '../store.ts';
import { assertNotLastOwner, authed, logActivity, newId } from '../views.ts';

function personOf(ctx: HandlerCtx<unknown, unknown>): PersonAuth {
  if (!ctx.person) throw unauthenticated();
  return ctx.person;
}

/** The invitation `id` if it is to this person (their verified email; phone-era rows by mobile) and still open; 404 otherwise. */
function invitationFor(ctx: HandlerCtx<unknown, unknown>, p: PersonAuth): UserRec {
  const u = ctx.state.users.find((x) => x.id === ctx.params.id && invitationIsFor(x, p.person));
  const status = u ? membershipStatus(u, ctx.now) : null;
  if (!u || (status !== 'invited' && status !== 'expired')) throw notFound();
  if (status === 'expired') throw new ApiError(422, 'INVITATION_EXPIRED');
  return u;
}

export const sessionRoutes: RouteDef[] = [
  route('GET', '/v1/session', {
    person: true,
    async handler(ctx) {
      return { body: sessionOf(ctx.state, personOf(ctx).person, ctx.now) };
    },
  }),

  route('POST', '/v1/session/tenant', {
    person: true,
    body: tenantSessionBodySchema,
    async handler(ctx) {
      const p = personOf(ctx);
      const m = memberships(ctx.state, p.person.id).find((u) => u.tenantId === ctx.body.tenantId);
      if (!m) throw notFound();
      return { body: issueTenantAccess(ctx.state, m, p.deviceId, ctx.now) };
    },
  }),

  route('POST', '/v1/tenants', {
    person: true,
    transactional: true,
    body: createTenantBodySchema,
    async handler(ctx) {
      const p = personOf(ctx);
      const { state, now, body } = ctx;
      const mine = memberships(state, p.person.id);
      // A retry of the same request (lost answer) returns the business it already made.
      const recent = mine.find((u) => {
        const t = state.tenants.find((x) => x.id === u.tenantId);
        return (
          u.role === 'owner' &&
          t?.createdByPersonId === p.person.id &&
          t.name === body.tenantName &&
          now - fromIso(t.createdAt) < TENANT_CREATE_DEDUPE_MS
        );
      });
      if (recent) {
        const access = issueTenantAccess(state, recent, p.deviceId, now);
        return { status: 200, body: { ...access, tenant: { id: recent.tenantId, name: body.tenantName } } };
      }
      if (mine.filter((u) => u.role === 'owner').length >= MAX_OWNED_TENANTS) {
        throw new ApiError(422, 'TENANT_LIMIT');
      }
      const at = toIso(now);
      const tenantId = newId();
      state.tenants.push({
        id: tenantId,
        name: body.tenantName,
        settings: { ...DEFAULT_TENANT_SETTINGS },
        createdAt: at,
        createdByPersonId: p.person.id,
      });
      const owner: UserRec = {
        id: newId(),
        tenantId,
        name: body.personName,
        mobile: p.person.mobile,
        email: p.person.email,
        role: 'owner',
        plantIds: [],
        active: true,
        version: 1,
        preferences: { unitBasis: 'mt' },
        invitedAt: at,
        lastSeenAt: at,
        personId: p.person.id,
        joinedAt: at,
        declinedAt: null,
        invitedBy: null,
        createdAt: at,
        updatedAt: at,
      };
      state.users.push(owner);
      p.person.name ??= body.personName;
      const access = issueTenantAccess(state, owner, p.deviceId, now);
      return { status: 201, body: { ...access, tenant: { id: tenantId, name: body.tenantName } } };
    },
  }),

  route('POST', '/v1/invitations/:id/accept', {
    person: true,
    transactional: true,
    async handler(ctx) {
      const p = personOf(ctx);
      const u = invitationFor(ctx, p);
      const at = toIso(ctx.now);
      u.personId = p.person.id;
      u.mobile = p.person.mobile; // the contact number comes from the person's profile
      u.joinedAt = at;
      u.version += 1;
      u.updatedAt = at;
      p.person.name ??= u.name;
      return { body: issueTenantAccess(ctx.state, u, p.deviceId, ctx.now) };
    },
  }),

  route('POST', '/v1/invitations/:id/decline', {
    person: true,
    transactional: true,
    async handler(ctx) {
      const u = invitationFor(ctx, personOf(ctx));
      const at = toIso(ctx.now);
      u.declinedAt = at;
      u.version += 1;
      u.updatedAt = at;
      return { status: 204 };
    },
  }),

  route('POST', '/v1/me/leave', {
    action: 'me.leave',
    transactional: true,
    async handler(ctx) {
      const a = authed(ctx);
      assertNotLastOwner(ctx.state, a.user);
      a.user.active = false;
      a.user.version += 1;
      a.user.updatedAt = toIso(ctx.now);
      logActivity(ctx.state, a, ctx.now, { entityType: 'user', entityId: a.user.id, action: 'user.left' });
      return { status: 204 };
    },
  }),
];
