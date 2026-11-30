import { and, eq, ne, sum } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { notificationOutbox, notifications, orderLines, syncEvents, truckTombstones, trucks } from '../db/schema/index.ts';
import type { AuthedUser } from '../http/auth-hook.ts';
import type { RouteCtx } from '../http/route.ts';
import { notifyCtx } from './dispatchEffects.ts';
import { queueSync } from './notify/deliver.ts';
import { notifyOrderCreated, notifyShortClosed } from './notify/events.ts';
import { whatsAppIfOrderClosed, whatsAppOrderCreated } from './notify/whatsapp.ts';
import { bumpChangeClock } from './changeClock.ts';
import { anyId } from './orderGraph.ts';

/**
 * Side effects of order writes (B2 Ruling 3; sync in B3, notifications in B4). Each hook runs inside
 * the request's transaction, after the write, so what it adds commits or rolls back with it.
 */
export interface OrderEffectCtx {
  user: AuthedUser;
  now: number;
  /** The request's `afterCommit`, so the outbox is kicked once the write has committed. */
  afterCommit?: RouteCtx<unknown, unknown>['afterCommit'];
}

/**
 * After an order is booked. B4 (notifications): the mock's `notifyOrderCreated` (rows and push
 * outbox for the people who are told).
 */
export async function afterOrderCreated(tx: Tx, ctx: OrderEffectCtx, orderId: string): Promise<void> {
  await notifyOrderCreated(tx, notifyCtx(ctx), ctx.user.name, orderId);
  await whatsAppOrderCreated(tx, notifyCtx(ctx), orderId);
}

/**
 * After a sub-order is short closed (Task 6 calls it). B3 (sync): the trucks it cancelled take the
 * change-clock time, so the plant's next pull lists them in `removed` (B3 Ruling 3). B4: the sync
 * push to the plant's phones and the short-close notification.
 */
export async function afterShortClose(
  tx: Tx,
  ctx: OrderEffectCtx,
  e: { orderId: string; subOrderId: string; cancelledTruckIds: readonly string[] },
): Promise<void> {
  let cancelledPlantIds: string[] = [];
  if (e.cancelledTruckIds.length > 0) {
    const at = new Date(await bumpChangeClock(tx, ctx.user.tenantId, ctx.now));
    const rows = await tx.update(trucks).set({ updatedAt: at }).where(anyId(trucks.id, e.cancelledTruckIds)).returning({ plantId: trucks.plantId });
    cancelledPlantIds = [...new Set(rows.map((r) => r.plantId))];
  }
  // The mock's closedKg: every line's closed kg after the close (a cancel too).
  const [closed] = await tx.select({ kg: sum(orderLines.closedKg).mapWith(Number) }).from(orderLines).where(eq(orderLines.subOrderId, e.subOrderId));
  await notifyShortClosed(tx, notifyCtx(ctx), e.subOrderId, closed?.kg ?? 0, cancelledPlantIds);
  await whatsAppIfOrderClosed(tx, notifyCtx(ctx), e.orderId);
}

/**
 * After an order is hard deleted (Task 6 calls it; the trucks' ledger earnings and reversals went
 * with the trucks, B3 Ruling 5). B3 (sync): truck tombstones with `reason: 'deleted'` at the
 * change-clock time, so phones drop the tasks and settle their outbox rows, and the trucks' sync
 * event claims. B4: the order's notifications.
 */
export async function afterOrderDeleted(
  tx: Tx,
  ctx: OrderEffectCtx,
  e: { orderId: string; trucks: readonly { id: string; plantId: string }[] },
): Promise<void> {
  // Ruling 7: the order's notifications (their alert pushes cascade) and its other unsent pushes.
  await tx.delete(notifications).where(eq(notifications.orderId, e.orderId));
  await tx.delete(notificationOutbox).where(and(eq(notificationOutbox.orderId, e.orderId), ne(notificationOutbox.status, 'sent')));
  if (e.trucks.length === 0) return;
  const removedAt = new Date(await bumpChangeClock(tx, ctx.user.tenantId, ctx.now));
  await tx
    .insert(truckTombstones)
    .values(e.trucks.map((t) => ({ tenantId: ctx.user.tenantId, truckId: t.id, plantId: t.plantId, reason: 'deleted' as const, removedAt })))
    .onConflictDoNothing();
  await forgetSyncEvents(tx, e.trucks);
  // The mock's sync push to the plants that lost trucks; no order to point at any more.
  await queueSync(tx, notifyCtx(ctx), [...new Set(e.trucks.map((t) => t.plantId))], null);
}

/** The trucks' sync event claims (no foreign key: the rows outlive nothing they point at). */
async function forgetSyncEvents(tx: Tx, gone: readonly { id: string }[]): Promise<void> {
  await tx.delete(syncEvents).where(
    anyId(
      syncEvents.truckId,
      gone.map((t) => t.id),
    ),
  );
}

/**
 * After an edit or a move quantity removed a sub-order together with the trucks on it (only trucks
 * that carry nothing: cancelled, or planned at 0). Phones already had them in `removed` when they
 * were cancelled, as on the mock, so no tombstone; their sync event claims go with them.
 */
export async function afterTrucksRemoved(
  tx: Tx,
  ctx: OrderEffectCtx,
  e: { orderId: string; trucks: readonly { id: string; plantId: string }[] },
): Promise<void> {
  void ctx;
  if (e.trucks.length > 0) await forgetSyncEvents(tx, e.trucks);
}
