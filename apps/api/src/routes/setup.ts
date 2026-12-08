import { setupSkipBodySchema, setupStatusSchema } from '@tonnage/shared';
import type { FastifyPluginAsync } from 'fastify';
import { defineRoute } from '../http/route.ts';
import { logActivity } from '../services/activity.ts';
import { loadSetupStatus, updateSetupStored } from '../services/setup.ts';

/**
 * TON-62 PR 3a: the owner's setup guide. `GET /v1/setup` plus skip, unskip, dismiss and show,
 * each answering the new status.
 */
export const setupRoutes: FastifyPluginAsync = async (app) => {
  defineRoute(app, 'GET', '/setup', {
    action: 'settings.manage',
    response: { 200: setupStatusSchema },
    handler: async ({ tx, user, now }) => ({
      body: await loadSetupStatus(tx, user.tenantId, user.id, now),
    }),
  });

  defineRoute(app, 'POST', '/setup/skip', {
    action: 'settings.manage',
    idempotent: true,
    body: setupSkipBodySchema,
    response: { 200: setupStatusSchema },
    handler: async ({ tx, user, body, now }) => {
      const changed = await updateSetupStored(tx, user.tenantId, now, (cur) =>
        cur.skipped.includes(body.step)
          ? null
          : { dismissedAt: cur.dismissedAt, skipped: [...cur.skipped, body.step] },
      );
      if (changed) {
        await logActivity(tx, user, now, {
          entityType: 'tenant',
          entityId: user.tenantId,
          action: 'setup.step_skipped',
          meta: { step: body.step },
        });
      }
      return { body: await loadSetupStatus(tx, user.tenantId, user.id, now) };
    },
  });

  defineRoute(app, 'POST', '/setup/unskip', {
    action: 'settings.manage',
    idempotent: true,
    body: setupSkipBodySchema,
    response: { 200: setupStatusSchema },
    handler: async ({ tx, user, body, now }) => {
      const changed = await updateSetupStored(tx, user.tenantId, now, (cur) =>
        cur.skipped.includes(body.step)
          ? { dismissedAt: cur.dismissedAt, skipped: cur.skipped.filter((s) => s !== body.step) }
          : null,
      );
      if (changed) {
        await logActivity(tx, user, now, {
          entityType: 'tenant',
          entityId: user.tenantId,
          action: 'setup.step_unskipped',
          meta: { step: body.step },
        });
      }
      return { body: await loadSetupStatus(tx, user.tenantId, user.id, now) };
    },
  });

  defineRoute(app, 'POST', '/setup/dismiss', {
    action: 'settings.manage',
    idempotent: true,
    response: { 200: setupStatusSchema },
    handler: async ({ tx, user, now }) => {
      const changed = await updateSetupStored(tx, user.tenantId, now, (cur) =>
        cur.dismissedAt === null ? { dismissedAt: new Date(now), skipped: cur.skipped } : null,
      );
      if (changed)
        await logActivity(tx, user, now, {
          entityType: 'tenant',
          entityId: user.tenantId,
          action: 'setup.dismissed',
        });
      return { body: await loadSetupStatus(tx, user.tenantId, user.id, now) };
    },
  });

  defineRoute(app, 'POST', '/setup/show', {
    action: 'settings.manage',
    idempotent: true,
    response: { 200: setupStatusSchema },
    handler: async ({ tx, user, now }) => {
      const changed = await updateSetupStored(tx, user.tenantId, now, (cur) =>
        cur.dismissedAt !== null ? { dismissedAt: null, skipped: cur.skipped } : null,
      );
      if (changed)
        await logActivity(tx, user, now, {
          entityType: 'tenant',
          entityId: user.tenantId,
          action: 'setup.shown',
        });
      return { body: await loadSetupStatus(tx, user.tenantId, user.id, now) };
    },
  });
};
