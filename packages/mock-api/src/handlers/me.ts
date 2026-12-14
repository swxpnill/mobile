import { updateMeBodySchema, updatePersonBodySchema, updatePreferencesBodySchema } from '@tonnage/shared';
import { toIso } from '../clock.ts';
import { ApiError } from '../errors.ts';
import { route, type RouteDef } from '../router.ts';
import { authed, logActivity, toMe } from '../views.ts';
import type { HandlerCtx } from '../router.ts';

const personOf = (ctx: HandlerCtx<unknown, unknown>) =>
  ctx.state.people.find((p) => p.id === ctx.user?.personId);

export const meRoutes: RouteDef[] = [
  route('GET', '/v1/me', {
    action: 'self.view',
    async handler(ctx) {
      const a = authed(ctx);
      return { body: toMe(a.user, a.tenant, personOf(ctx)) };
    },
  }),

  // Name and mobile are the person's and follow them into every business; designation is theirs alone.
  route('PATCH', '/v1/me', {
    action: 'self.view',
    transactional: true,
    body: updateMeBodySchema,
    async handler(ctx) {
      const a = authed(ctx);
      const body = ctx.body;
      const at = toIso(ctx.now);
      const person = personOf(ctx);
      const touch = (u: typeof a.user) => {
        if (body.name !== undefined) u.name = body.name;
        if (body.mobile !== undefined) u.mobile = body.mobile;
        u.version += 1;
        u.updatedAt = at;
      };
      if (body.name !== undefined || body.mobile !== undefined) {
        if (person) {
          for (const u of ctx.state.users) if (u.personId === person.id) touch(u);
        } else touch(a.user);
      }
      if (person) {
        if (body.name !== undefined) person.name = body.name;
        if (body.mobile !== undefined) person.mobile = body.mobile;
        if (body.designation !== undefined) person.designation = body.designation;
      }
      logActivity(ctx.state, a, ctx.now, {
        entityType: 'user',
        entityId: a.user.id,
        action: 'user.profile_updated',
        meta: { fields: Object.keys(body).sort() },
      });
      return { body: toMe(a.user, a.tenant, person) };
    },
  }),

  route('PATCH', '/v1/me/preferences', {
    action: 'self.view',
    body: updatePreferencesBodySchema,
    async handler(ctx) {
      const a = authed(ctx);
      a.user.preferences = { ...a.user.preferences, unitBasis: ctx.body.unitBasis };
      a.user.updatedAt = toIso(ctx.now);
      return { body: toMe(a.user, a.tenant, personOf(ctx)) };
    },
  }),

  // The person's own mobile (a profile field for Call and WhatsApp); copied to their memberships.
  route('PATCH', '/v1/me/person', {
    person: true,
    body: updatePersonBodySchema,
    async handler(ctx) {
      if (!ctx.person) throw new ApiError(401, 'UNAUTHENTICATED');
      const { person } = ctx.person;
      const at = toIso(ctx.now);
      person.mobile = ctx.body.mobile;
      for (const u of ctx.state.users) {
        if (u.personId === person.id) {
          u.mobile = ctx.body.mobile;
          u.version += 1;
          u.updatedAt = at;
        }
      }
      return { body: { id: person.id, mobile: person.mobile, email: person.email, name: person.name } };
    },
  }),
];
