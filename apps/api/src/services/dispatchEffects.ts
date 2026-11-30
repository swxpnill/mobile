import type { Tx } from '../db/client.ts';
import type { NotifyCtx } from './notify/deliver.ts';
import {
  notifyArrived,
  notifyDispatched,
  notifyOverTolerance,
  notifyRejection,
  notifyTruckAssigned,
  notifyTruckChanged,
  notifyWeighed,
} from './notify/events.ts';
import { whatsAppDispatched, whatsAppIfOrderClosed } from './notify/whatsapp.ts';
import type { OrderWriteCtx } from './orderEdit.ts';

/**
 * Side effects of dispatch writes (B3 Ruling 6, filled in by B4 Task 3): notification rows and push
 * outbox entries, as the mock's `notify*` calls make them. Each runs inside the write's transaction,
 * after it, so a write that rolls back takes them with it.
 */

/** Who acts, and the request's `afterCommit` (absent outside a request: nothing to kick). */
export const notifyCtx = (c: Pick<OrderWriteCtx, 'user' | 'now' | 'afterCommit'>): NotifyCtx => ({
  tenantId: c.user.tenantId,
  actorId: c.user.id,
  now: c.now,
  afterCommit: c.afterCommit ?? null,
});

/** The mock's `notifyTruckAssigned`: the plant's supervisors (and a silent sync push). */
export async function afterTruckAssigned(tx: Tx, c: OrderWriteCtx, truckId: string): Promise<void> {
  await notifyTruckAssigned(tx, notifyCtx(c), truckId);
}

/** The mock's `notifyTruckChanged`: a silent sync push to the plant's phones. */
export async function afterTruckChanged(tx: Tx, c: OrderWriteCtx, truckId: string): Promise<void> {
  await notifyTruckChanged(tx, notifyCtx(c), truckId);
}

/** The mock's `notifyArrived`: plant head alerted; owner and city staff a row only. */
export async function afterArrived(tx: Tx, c: OrderWriteCtx, truckId: string): Promise<void> {
  await notifyArrived(tx, notifyCtx(c), truckId);
}

/** The mock's `notifyWeighed`: owner and city staff asked to approve. */
export async function afterWeighed(tx: Tx, c: OrderWriteCtx, truckId: string, netKg: number): Promise<void> {
  await notifyWeighed(tx, notifyCtx(c), truckId, netKg);
}

/** The mock's `notifyDispatched`: everyone concerned except the approver. */
export async function afterDispatched(tx: Tx, c: OrderWriteCtx, truckId: string, netKg: number): Promise<void> {
  await notifyDispatched(tx, notifyCtx(c), truckId, netKg);
  await whatsAppDispatched(tx, notifyCtx(c), truckId, netKg);
}

/** After a dispatch and its tolerance close: the customer and broker are told if the order is now closed. */
export async function afterDispatchSettled(tx: Tx, c: OrderWriteCtx, orderId: string): Promise<void> {
  await whatsAppIfOrderClosed(tx, notifyCtx(c), orderId);
}

/** The mock's `notifyOverTolerance`: a sub-order loaded beyond the tolerance. */
export async function afterOverTolerance(tx: Tx, c: OrderWriteCtx, subOrderId: string, overKg: number): Promise<void> {
  await notifyOverTolerance(tx, notifyCtx(c), subOrderId, overKg);
}

/** The mock's `notifyRejection`: owner told of a weight in Needs attention. */
export async function afterRejection(tx: Tx, c: OrderWriteCtx, rejectionId: string): Promise<void> {
  await notifyRejection(tx, notifyCtx(c), rejectionId);
}
