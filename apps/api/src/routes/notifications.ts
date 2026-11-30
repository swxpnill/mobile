import {
  notificationListQuerySchema,
  notificationPageSchema,
  notificationSchema,
  pushTokenBodySchema,
  unreadCountSchema,
} from '@tonnage/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { defineRoute } from '../http/route.ts';
import { registerDevice, removeDevice } from '../services/notify/devices.ts';
import { listNotifications, markAllRead, markRead, unreadCount } from '../services/notify/read.ts';

const deviceBody = z.strictObject({ deviceId: z.string() });

/** Every person sees and changes only their own notifications (`self.view`, F5 Ruling 5). */
export async function notificationRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, 'GET', '/notifications', {
    action: 'self.view',
    query: notificationListQuerySchema,
    response: { 200: notificationPageSchema },
    async handler({ tx, user, now, query }) {
      return { body: await listNotifications(tx, user.id, now, query.cursor) };
    },
  });

  defineRoute(app, 'GET', '/notifications/unread-count', {
    action: 'self.view',
    response: { 200: unreadCountSchema },
    async handler({ tx, user, now }) {
      return { body: { count: await unreadCount(tx, user.id, now) } };
    },
  });

  defineRoute(app, 'POST', '/notifications/read-all', {
    action: 'self.view',
    response: { 200: unreadCountSchema },
    async handler({ tx, user, now }) {
      await markAllRead(tx, user.id, now);
      return { body: { count: 0 } };
    },
  });

  defineRoute(app, 'POST', '/notifications/push-token', {
    action: 'self.view',
    body: pushTokenBodySchema,
    response: { 200: deviceBody },
    async handler({ tx, user, now, body }) {
      await registerDevice(tx, { tenantId: user.tenantId, userId: user.id, now }, body.deviceId, body.token);
      return { body: { deviceId: body.deviceId } };
    },
  });

  defineRoute(app, 'DELETE', '/notifications/push-token/:deviceId', {
    action: 'self.view',
    response: { 200: deviceBody },
    async handler({ tx, user, params }) {
      const deviceId = params.deviceId ?? '';
      await removeDevice(tx, user.tenantId, user.id, deviceId);
      return { body: { deviceId } };
    },
  });

  defineRoute(app, 'POST', '/notifications/:id/read', {
    action: 'self.view',
    response: { 200: notificationSchema },
    async handler({ tx, user, now, params }) {
      return { body: await markRead(tx, user.id, now, params.id) };
    },
  });
}
