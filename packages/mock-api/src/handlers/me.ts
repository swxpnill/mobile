import { updatePersonBodySchema, updatePreferencesBodySchema } from '@tonnage/shared';
import { toIso } from '../clock.ts';
import { ApiError } from '../errors.ts';
import { route, type RouteDef } from '../router.ts';
import { authed, toMe } from '../views.ts';

export const meRoutes: RouteDef[] = [
  route('GET', '/v1/me', {
    action: 'self.view',
    async handler(ctx) {
      const a = authed(ctx);
      return { body: toMe(a.user, a.tenant) };
    },
  }),

  route('PATCH', '/v1/me/preferences', {
    action: 'self.view',
    body: updatePreferencesBodySchema,
    async handler(ctx) {
      const a = authed(ctx);
      a.user.preferences = { ...a.user.preferences, unitBasis: ctx.body.unitBasis };
      a.user.updatedAt = toIso(ctx.now);
      return { body: toMe(a.user, a.tenant) };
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
      person.mobileUnproven = true;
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
