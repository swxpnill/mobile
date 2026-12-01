import {
  type NotificationContent,
  type NotificationKind,
  type NotifyEvent,
  type RecipientUser,
  type UnitBasis,
  deepLinkFor,
  notificationSchema,
  recipientsFor,
} from '@tonnage/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { Tx } from '../../db/client.ts';
import { notificationOutbox, notifications, userPlants, users } from '../../db/schema/index.ts';
import type { RouteCtx } from '../../http/route.ts';
import { kickOutbox } from './kick.ts';
import { toNotification } from './views.ts';

export type DataOf<K extends NotificationKind> = Extract<NotificationContent, { kind: K }>['data'];

export type RecipientUserRow = RecipientUser & { name: string; unitBasis: UnitBasis };

/**
 * Who is acting and when. `afterCommit` is null for the worker and the digest, which kick the
 * outbox themselves.
 */
export interface NotifyCtx {
  tenantId: string;
  actorId: string | 'system';
  now: number;
  afterCommit: RouteCtx<unknown, unknown>['afterCommit'] | null;
}

export interface Delivery<K extends NotificationKind> {
  orderId: string | null;
  event: NotifyEvent & { kind: K };
  /** The payload for this person, from what they may see; null = nothing for them. */
  dataFor(user: RecipientUserRow): DataOf<K> | null;
}

/** One kick per transaction, however many rows it wrote. */
const kicked = new WeakSet<Tx>();
const recipientCache = new WeakMap<Tx, Map<string, Promise<RecipientUserRow[]>>>();

/** The tenant's users with role, plants and unit basis; loaded once per transaction. */
export function recipientUsers(tx: Tx, tenantId: string): Promise<RecipientUserRow[]> {
  let byTenant = recipientCache.get(tx);
  if (!byTenant) recipientCache.set(tx, (byTenant = new Map()));
  let hit = byTenant.get(tenantId);
  if (!hit) {
    hit = loadRecipients(tx, tenantId);
    byTenant.set(tenantId, hit);
  }
  return hit;
}

async function loadRecipients(tx: Tx, tenantId: string): Promise<RecipientUserRow[]> {
  const rows = await tx
    .select({
      id: users.id,
      role: users.role,
      active: users.active,
      name: users.name,
      preferences: users.preferences,
    })
    .from(users)
    .where(eq(users.tenantId, tenantId))
    .orderBy(users.createdAt, users.id);
  const plantRows =
    rows.length === 0
      ? []
      : await tx
          .select({ userId: userPlants.userId, plantId: userPlants.plantId })
          .from(userPlants)
          .where(
            and(
              eq(userPlants.tenantId, tenantId),
              inArray(
                userPlants.userId,
                rows.map((r) => r.id),
              ),
            ),
          );
  const plants = new Map<string, string[]>();
  for (const p of plantRows) plants.set(p.userId, [...(plants.get(p.userId) ?? []), p.plantId]);
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    active: r.active,
    name: r.name,
    unitBasis: r.preferences.unitBasis,
    plantIds: (plants.get(r.id) ?? []).sort(),
  }));
}

/** Registers one outbox kick per transaction, after it commits. */
export function kickAfterCommit(tx: Tx, c: NotifyCtx): void {
  if (!c.afterCommit || kicked.has(tx)) return;
  kicked.add(tx);
  c.afterCommit(kickOutbox);
}

interface OutboxInsert {
  userId: string;
  notificationId: string | null;
  orderId: string | null;
  payload: Record<string, unknown>;
}

async function insertOutbox(tx: Tx, c: NotifyCtx, rows: OutboxInsert[]): Promise<void> {
  if (rows.length === 0) return;
  const at = new Date(c.now);
  await tx.insert(notificationOutbox).values(
    rows.map((r) => ({
      id: uuidv7(),
      tenantId: c.tenantId,
      channel: 'push' as const,
      userId: r.userId,
      notificationId: r.notificationId,
      orderId: r.orderId,
      payload: r.payload,
      status: 'pending' as const,
      attempts: 0,
      nextAttemptAt: at,
      createdAt: at,
    })),
  );
  kickAfterCommit(tx, c);
}

const SYNC_PAYLOAD = { type: 'sync', reason: 'tasks' } as const;
const ALERT_PAYLOAD = { type: 'alert' } as const;

/**
 * Writes one row per recipient plus their push-outbox rows, inside the caller's transaction: a write
 * that rolls back takes its notifications with it (F5 Review Focus 1). Nothing is sent here.
 */
export async function deliver<K extends NotificationKind>(tx: Tx, c: NotifyCtx, d: Delivery<K>): Promise<void> {
  const users = await recipientUsers(tx, c.tenantId);
  const byId = new Map(users.map((u) => [u.id, u]));
  const at = new Date(c.now);
  const outbox: OutboxInsert[] = [];
  for (const r of recipientsFor({ ...d.event, actorId: c.actorId }, users)) {
    const user = byId.get(r.userId);
    const data = user ? d.dataFor(user) : null;
    if (!user || !data) continue;
    const content = { kind: d.event.kind, data } as NotificationContent;
    const row = {
      id: uuidv7(),
      tenantId: c.tenantId,
      userId: user.id,
      kind: content.kind,
      data: content.data as Record<string, unknown>,
      deepLink: deepLinkFor(content, user.role),
      orderId: d.orderId,
      readAt: null,
      createdAt: at,
    };
    // A payload that breaks the contract is a bug, not a row.
    notificationSchema.parse(toNotification(row));
    await tx.insert(notifications).values(row);
    // `row`: the list row only, nothing pushed (TON-57 Ruling 21).
    if (r.delivery !== 'row') {
      outbox.push({ userId: user.id, notificationId: row.id, orderId: d.orderId, payload: ALERT_PAYLOAD });
    }
    if (r.delivery === 'row-and-sync') {
      outbox.push({ userId: user.id, notificationId: null, orderId: d.orderId, payload: SYNC_PAYLOAD });
    }
  }
  await insertOutbox(tx, c, outbox);
}

/** A silent "sync now" for the active supervisors of these plants (their tasks changed). */
export async function queueSync(
  tx: Tx,
  c: NotifyCtx,
  plantIds: readonly string[],
  orderId: string | null,
): Promise<void> {
  const plants = new Set(plantIds);
  const rows = (await recipientUsers(tx, c.tenantId))
    .filter((u) => u.active && u.role === 'supervisor' && u.plantIds.some((p) => plants.has(p)))
    .map((u) => ({ userId: u.id, notificationId: null, orderId, payload: SYNC_PAYLOAD as Record<string, unknown> }));
  await insertOutbox(tx, c, rows);
}
