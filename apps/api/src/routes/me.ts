import { meSchema, personSchema, updatePersonBodySchema, updatePreferencesBodySchema } from '@tonnage/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { users } from '../db/schema/index.ts';
import { defineRoute } from '../http/route.ts';
import { toMe } from '../views/users.ts';

/** `GET /v1/me`, `PATCH /v1/me/preferences`, `PATCH /v1/me/person`. */
export const meRoutes: FastifyPluginAsync = async (app) => {
  defineRoute(app, 'GET', '/me', {
    action: 'self.view',
    response: { 200: meSchema },
    handler: async ({ user }) => ({ body: toMe(user) }),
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

  // The person's own mobile (a profile field for Call and WhatsApp), copied to all their memberships.
  // Typed, so never proven: the person is marked mobile_unproven (phone OTP and phone-era invitations skip them).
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
