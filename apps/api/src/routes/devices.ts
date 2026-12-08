import { deviceListSchema, idSchema, type Device } from '@tonnage/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { listDevices, ownsDevice, personById } from '../auth/people.ts';
import type { Tokens } from '../auth/tokens.ts';
import { AppError } from '../http/errors.ts';
import { defineRoute } from '../http/route.ts';

/**
 * Settings → Security → Signed-in phones (TON-62 PR 2): `GET /v1/devices`, `DELETE /v1/devices/:id`.
 * Person routes: the caller's own phones only; another person's or an unknown id is 404.
 */
export function deviceRoutes({ tokens }: { tokens: Tokens }): FastifyPluginAsync {
  return async (app) => {
    defineRoute(app, 'GET', '/devices', {
      person: true,
      response: { 200: deviceListSchema },
      handler: async ({ db, person }) => {
        const items: Device[] = (await listDevices(db, person.id)).map((d) => ({
          id: d.id,
          name: d.name,
          createdAt: d.createdAt.toISOString(),
          lastSeenAt: d.lastSeenAt.toISOString(),
          current: d.id === person.deviceId,
        }));
        return { body: { items } };
      },
    });

    defineRoute(app, 'DELETE', '/devices/:id', {
      person: true,
      response: { 204: z.null() },
      handler: async ({ db, person, params, now }) => {
        const id = params.id ?? '';
        if (!idSchema.safeParse(id).success) throw new AppError(404, 'NOT_FOUND');
        await db.transaction(async (tx) => {
          // The person lock first (the token lock order), then the phone must be theirs.
          await personById(tx, person.id, true);
          const owned = await ownsDevice(tx, person.id, id);
          if (!owned) throw new AppError(404, 'NOT_FOUND');
          await tokens.revokeDevice(tx, person.id, id, now); // idempotent for a phone already signed out
        });
        return { status: 204 };
      },
    });
  };
}
