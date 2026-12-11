import { inviteUserBodySchema, updateUserBodySchema, userSchema } from '@tonnage/shared';
import { and, asc, eq, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { personMemberships } from '../auth/people.ts';
import type { Tokens } from '../auth/tokens.ts';
import type { Tx } from '../db/client.ts';
import { pushDevices, users } from '../db/schema/index.ts';
import { AppError } from '../http/errors.ts';
import { defineRoute } from '../http/route.ts';
import { logActivity } from '../services/activity.ts';
import {
  assertNotLastOwner,
  checkPlants,
  lockActiveOwners,
  lockUser,
  plantIdsByUser,
  plantIdsOf,
  setUserPlants,
} from '../services/users.ts';
import { toUser, userStatus } from '../views/users.ts';

/** `GET|POST /v1/users`, `PATCH /v1/users/:id`, `POST /v1/users/:id/deactivate|reactivate`. */
export function userRoutes({ tokens }: { tokens: Tokens }): FastifyPluginAsync {
  return async (app) => {
    defineRoute(app, 'GET', '/users', {
      action: 'users.manage',
      response: { 200: z.array(userSchema) },
      handler: async ({ tx, user, now }) => {
        const rows = await tx
          .select()
          .from(users)
          .where(eq(users.tenantId, user.tenantId))
          .orderBy(asc(users.createdAt), asc(users.id));
        const plantIds = await plantIdsByUser(
          tx,
          rows.map((r) => r.id),
        );
        return { body: rows.map((r) => toUser(r, plantIds.get(r.id) ?? [], now)) };
      },
    });

    defineRoute(app, 'POST', '/users', {
      action: 'users.manage',
      idempotent: true,
      body: inviteUserBodySchema,
      response: { 200: userSchema, 201: userSchema },
      handler: async ({ tx, user, body, now }) => {
        const plantIds = await checkPlants(tx, user.tenantId, body.role, body.plantIds);
        const at = new Date(now);
        // TON-65 (the mock's rule): with an email, the business already holds that person when a row has
        // the email or a member's account does; without one (phone-era, removed in Task 14) the mobile
        // decides. Neither is unique in the database for every case (memberships may share a mobile, a
        // member's account email lives on the person), so two invites of one address are ordered here:
        // the second waits, then finds the first.
        const lockKey = body.email ? `invite-email:${user.tenantId}:${body.email}` : `invite:${user.tenantId}:${body.mobile}`;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
        const sameAddress = body.email
          ? or(
              sql`lower(${users.email}) = ${body.email}`,
              sql`${users.personId} is not null and exists (select 1 from auth_person(${users.personId}, false) p where lower(p.email) = ${body.email})`,
            )
          : eq(users.mobile, body.mobile);
        const [existing] = await tx
          .select()
          .from(users)
          .where(and(eq(users.tenantId, user.tenantId), sameAddress))
          .orderBy(asc(users.createdAt), asc(users.id))
          .limit(1)
          .for('no key update');
        if (existing) {
          // A declined or expired invitation is sent again; anything else is a person already here.
          const status = userStatus(existing, now);
          if (status !== 'declined' && status !== 'expired') {
            throw new AppError(409, body.email ? 'EMAIL_EXISTS' : 'MOBILE_EXISTS');
          }
          const [again] = await tx
            .update(users)
            .set({
              name: body.name,
              mobile: body.mobile,
              email: body.email ?? existing.email,
              role: body.role,
              invitedAt: at,
              declinedAt: null,
              invitedBy: user.id,
              version: existing.version + 1,
              updatedAt: at,
            })
            .where(eq(users.id, existing.id))
            .returning();
          if (!again) throw new Error('user update returned no row');
          await setUserPlants(tx, user.tenantId, again.id, plantIds, now);
          await logActivity(tx, user, now, { entityType: 'user', entityId: again.id, action: 'user.invited' });
          return { status: 200, body: toUser(again, plantIds, now) };
        }
        const [row] = await tx
          .insert(users)
          .values({
            id: uuidv7(),
            tenantId: user.tenantId,
            name: body.name,
            mobile: body.mobile,
            email: body.email ?? null,
            role: body.role,
            invitedAt: at,
            invitedBy: user.id,
            createdAt: at,
            updatedAt: at,
          })
          .returning();
        if (!row) throw new Error('user insert returned no row');
        await setUserPlants(tx, user.tenantId, row.id, plantIds, now);
        await logActivity(tx, user, now, { entityType: 'user', entityId: row.id, action: 'user.invited' });
        return { status: 201, body: toUser(row, plantIds, now) };
      },
    });

    defineRoute(app, 'PATCH', '/users/:id', {
      action: 'users.manage',
      body: updateUserBodySchema,
      response: { 200: userSchema },
      handler: async ({ tx, user, params, body, now }) => {
        // Owners first, then the target: the one lock order every owner-affecting route uses.
        const owners = await lockActiveOwners(tx, user.tenantId);
        const current = await lockUser(tx, user.tenantId, params.id);
        if (current.version !== body.version) throw new AppError(409, 'STALE');
        const role = body.role ?? current.role;
        const roleChanged = role !== current.role;
        // Owner and city staff hold no plants: switching to them clears plants unless some were sent.
        const noPlants = role === 'owner' || role === 'city_staff';
        const requested = body.plantIds ?? (noPlants ? [] : await plantIdsOf(tx, current.id));
        const plantIds = await checkPlants(tx, user.tenantId, role, requested);
        if (roleChanged && current.role === 'owner') assertNotLastOwner(owners, current.id);
        const [row] = await tx
          .update(users)
          .set({ name: body.name ?? current.name, role, version: current.version + 1, updatedAt: new Date(now) })
          .where(and(eq(users.id, current.id), eq(users.version, body.version)))
          .returning();
        if (!row) throw new AppError(409, 'STALE');
        await setUserPlants(tx, user.tenantId, row.id, plantIds, now);
        await logActivity(tx, user, now, {
          entityType: 'user',
          entityId: row.id,
          action: 'user.updated',
          ...(roleChanged ? { meta: { role } } : {}),
        });
        return { body: toUser(row, plantIds, now) };
      },
    });

    defineRoute(app, 'POST', '/users/:id/deactivate', {
      action: 'users.manage',
      response: { 200: userSchema },
      handler: async ({ tx, user, params, now }) => {
        const owners = await lockActiveOwners(tx, user.tenantId);
        const current = await lockUser(tx, user.tenantId, params.id);
        if (!current.active) return { body: toUser(current, await plantIdsOf(tx, current.id), now) };
        if (current.role === 'owner') assertNotLastOwner(owners, current.id);
        const [row] = await tx
          .update(users)
          .set({ active: false, version: current.version + 1, updatedAt: new Date(now) })
          .where(eq(users.id, current.id))
          .returning();
        if (!row) throw new Error('user update returned no row');
        await revokeForDeactivated(tx, tokens, row, now);
        await logActivity(tx, user, now, { entityType: 'user', entityId: row.id, action: 'user.deactivated' });
        return { body: toUser(row, await plantIdsOf(tx, row.id), now) };
      },
    });

    defineRoute(app, 'POST', '/users/:id/reactivate', {
      action: 'users.manage',
      response: { 200: userSchema },
      handler: async ({ tx, user, params, now }) => {
        await lockActiveOwners(tx, user.tenantId); // same lock order as the other user-admin writes
        const current = await lockUser(tx, user.tenantId, params.id);
        if (current.active) return { body: toUser(current, await plantIdsOf(tx, current.id), now) };
        const [row] = await tx
          .update(users)
          .set({ active: true, version: current.version + 1, updatedAt: new Date(now) })
          .where(eq(users.id, current.id))
          .returning();
        if (!row) throw new Error('user update returned no row');
        await logActivity(tx, user, now, { entityType: 'user', entityId: row.id, action: 'user.reactivated' });
        return { body: toUser(row, await plantIdsOf(tx, row.id), now) };
      },
    });
  };
}

/**
 * Decision D5: deactivating refuses this business only. Its phones stop getting this business's
 * pushes at once; the person's refresh tokens are revoked only when no active business is left
 * (they may still enter another). Lock order: this user row (held), then the person row.
 */
async function revokeForDeactivated(
  tx: Tx,
  tokens: Tokens,
  row: { id: string; personId: string | null },
  now: number,
): Promise<void> {
  await tx.delete(pushDevices).where(eq(pushDevices.userId, row.id));
  if (row.personId === null) return;
  const others = (await personMemberships(tx, row.personId)).filter((m) => m.active);
  if (others.length === 0) await tokens.revokeAllForPerson(tx, row.personId, now);
}
