import { meSchema, personSchema, updateMeBodySchema, updatePersonBodySchema, updatePreferencesBodySchema } from '@tonnage/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { users } from '../db/schema/index.ts';
import { defineRoute } from '../http/route.ts';
import { logActivity } from '../services/activity.ts';
import { toMe } from '../views/users.ts';

/** `GET /v1/me`, `PATCH /v1/me/preferences`, `PATCH /v1/me/person`. */
export const meRoutes: FastifyPluginAsync = async (app) => {
  defineRoute(app, 'GET', '/me', {
    action: 'self.view',
    response: { 200: meSchema },
    handler: async ({ user }) => ({ body: toMe(user) }),
  });

  // Name and mobile are the person's and follow them into every business; designation is theirs alone.
  defineRoute(app, 'PATCH', '/me', {
    action: 'self.view',
    body: updateMeBodySchema,
    response: { 200: meSchema },
    handler: async ({ tx, user, body, now }) => {
      const at = new Date(now);
      const nextName = body.name ?? user.name;
      const nextMobile = body.mobile ?? user.mobile;
      let designation = user.designation;
      if (user.personId) {
        const setDesignation = body.designation !== undefined;
        await tx.execute(
          sql`select auth_set_person_profile(${user.personId}, ${body.name ?? null}, ${body.mobile ?? null}, ${body.designation ?? null}, ${setDesignation}, ${at})`,
        );
        if (setDesignation) designation = body.designation ?? null;
      } else if (body.name !== undefined || body.mobile !== undefined) {
        await tx
          .update(users)
          .set({ name: nextName, mobile: nextMobile, version: sql`${users.version} + 1`, updatedAt: at })
          .where(eq(users.id, user.id));
      }
      await logActivity(tx, user, now, {
        entityType: 'user',
        entityId: user.id,
        action: 'user.profile_updated',
        meta: { fields: Object.keys(body).sort() },
      });
      return { body: toMe({ ...user, name: nextName, mobile: nextMobile, designation }) };
    },
  });

  defineRoute(app, 'PATCH', '/me/preferences', {
    action: 'self.view',
    body: updatePreferencesBodySchema,
    response: { 200: meSchema },
    handler: async ({ tx, user, body, now }) => {
      const preferences = { ...user.preferences, unitBasis: body.unitBasis };
      await tx.update(users).set({ preferences, updatedAt: new Date(now) }).where(eq(users.id, user.id));
      return { body: toMe({ ...user, preferences }) };
    },
  });

  // The person's own mobile (a profile field for Call and WhatsApp, never identity), copied to all
  // their memberships.
  defineRoute(app, 'PATCH', '/me/person', {
    person: true,
    body: updatePersonBodySchema,
    response: { 200: personSchema },
    handler: async ({ db, person, body, now }) => {
      await db.execute(sql`select auth_set_person_mobile(${person.id}, ${body.mobile}, ${new Date(now)})`);
      return { body: { id: person.id, mobile: body.mobile, email: person.email, name: person.name } };
    },
  });
};
