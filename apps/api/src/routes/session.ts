import {
  createTenantBodySchema,
  createTenantResponseSchema,
  sessionSchema,
  tenantAccessSchema,
  tenantSessionBodySchema,
} from '@tonnage/shared';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { loadSession } from '../auth/people.ts';
import type { Tokens } from '../auth/tokens.ts';
import { pushDevices, users } from '../db/schema/index.ts';
import { defineRoute } from '../http/route.ts';
import { logActivity } from '../services/activity.ts';
import { acceptInvitation, createTenant, declineInvitation, enterTenant } from '../services/identity.ts';
import { assertNotLastOwner, lockActiveOwners, lockUser } from '../services/users.ts';

/**
 * TON-62 person routes (`GET /v1/session`, `POST /v1/session/tenant`, `POST /v1/tenants`,
 * `POST /v1/invitations/:id/accept|decline`) and `POST /v1/me/leave` (a business route).
 */
export function sessionRoutes({ tokens }: { tokens: Tokens }): FastifyPluginAsync {
  return async (app) => {
    defineRoute(app, 'GET', '/session', {
      person: true,
      response: { 200: sessionSchema },
      handler: async ({ db, person, now }) => ({ body: await loadSession(db, person, now) }),
    });

    defineRoute(app, 'POST', '/session/tenant', {
      person: true,
      body: tenantSessionBodySchema,
      response: { 200: tenantAccessSchema },
      handler: async ({ db, person, body, now }) => ({
        body: await enterTenant(db, tokens, person, body.tenantId, now),
      }),
    });

    defineRoute(app, 'POST', '/tenants', {
      person: true,
      body: createTenantBodySchema,
      response: { 200: createTenantResponseSchema, 201: createTenantResponseSchema },
      handler: async ({ db, person, body, now }) => await createTenant(db, tokens, person, body, now),
    });

    defineRoute(app, 'POST', '/invitations/:id/accept', {
      person: true,
      response: { 200: tenantAccessSchema },
      handler: async ({ db, person, params, now }) => ({
        body: await acceptInvitation(db, tokens, person, params.id ?? '', now),
      }),
    });

    defineRoute(app, 'POST', '/invitations/:id/decline', {
      person: true,
      response: { 204: z.null() },
      handler: async ({ db, person, params, now }) => {
        await declineInvitation(db, person, params.id ?? '', now);
        return { status: 204 };
      },
    });

    defineRoute(app, 'POST', '/me/leave', {
      action: 'me.leave',
      response: { 204: z.null() },
      handler: async ({ tx, user, now }) => {
        // Owners first, then this user: the lock order every owner-affecting route uses.
        const owners = await lockActiveOwners(tx, user.tenantId);
        const current = await lockUser(tx, user.tenantId, user.id);
        if (current.role === 'owner') assertNotLastOwner(owners, current.id);
        await tx
          .update(users)
          .set({ active: false, version: current.version + 1, updatedAt: new Date(now) })
          .where(eq(users.id, current.id));
        // This business stops pushing to their phones; their other businesses are untouched (D5).
        await tx.delete(pushDevices).where(eq(pushDevices.userId, current.id));
        await logActivity(tx, user, now, { entityType: 'user', entityId: current.id, action: 'user.left' });
        return { status: 204 };
      },
    });
  };
}
