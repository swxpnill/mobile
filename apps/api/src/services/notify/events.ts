import { type PaymentMode, subOrderNumber } from '@tonnage/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import {
  companies,
  orderLines,
  orders,
  parties,
  plants,
  subOrders,
  truckPlanLines,
  trucks,
  weighmentRejections,
} from '../../db/schema/index.ts';
import { type DataOf, deliver, type NotifyCtx, queueSync } from './deliver.ts';

/**
 * The mock's `notify*` functions, one per business event (B4 Ruling 5), with the same payloads.
 * They run inside the write's transaction and only write rows; nothing is sent here.
 */

type OrderRow = typeof orders.$inferSelect;

async function partyNameOf(tx: Tx, order: Pick<OrderRow, 'customerId' | 'brokerId'>): Promise<string> {
  const partyId = order.customerId ?? order.brokerId;
  const [party] = partyId ? await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, partyId)) : [];
  return party?.name ?? 'Customer not added yet';
}

async function plantsOfCompanies(tx: Tx, tenantId: string, companyIds: readonly string[]): Promise<{ id: string; companyId: string }[]> {
  if (companyIds.length === 0) return [];
  return tx
    .select({ id: plants.id, companyId: plants.companyId })
    .from(plants)
    .where(and(eq(plants.tenantId, tenantId), inArray(plants.companyId, [...companyIds])));
}

/** The mock's `notifyOrderCreated`: the owner and the plant heads in scope, each with their part only. */
export async function notifyOrderCreated(tx: Tx, c: NotifyCtx, actorName: string, orderId: string): Promise<void> {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId));
  if (!order) return;
  const subs = await tx.select().from(subOrders).where(eq(subOrders.orderId, orderId)).orderBy(subOrders.suffix);
  const lines = subs.length
    ? await tx
        .select({ subOrderId: orderLines.subOrderId, orderedKg: orderLines.orderedKg })
        .from(orderLines)
        .where(
          inArray(
            orderLines.subOrderId,
            subs.map((s) => s.id),
          ),
        )
    : [];
  const companyIds = [...new Set(subs.map((s) => s.companyId))];
  const companyRows = companyIds.length
    ? await tx.select({ id: companies.id, code: companies.code }).from(companies).where(inArray(companies.id, companyIds))
    : [];
  const codeOf = new Map(companyRows.map((r) => [r.id, r.code]));
  const plantRows = await plantsOfCompanies(tx, c.tenantId, companyIds);
  const partyName = await partyNameOf(tx, order);
  const companyOfPlant = new Map(plantRows.map((p) => [p.id, p.companyId]));

  await deliver(tx, c, {
    orderId,
    event: { kind: 'order.created', actorId: c.actorId, plantIds: plantRows.map((p) => p.id) },
    dataFor(u) {
      const seen = u.plantIds.length === 0 ? 'all' : new Set(u.plantIds.map((p) => companyOfPlant.get(p)));
      const mine = subs.filter((s) => seen === 'all' || seen.has(s.companyId));
      if (mine.length === 0) return null;
      const subIds = new Set(mine.map((s) => s.id));
      return {
        orderId,
        orderNumber: order.number,
        actorName,
        partyName,
        orderedKg: lines.filter((l) => subIds.has(l.subOrderId)).reduce((sum, l) => sum + l.orderedKg, 0),
        companyCodes: mine.map((s) => codeOf.get(s.companyId) ?? '?'),
      };
    },
  });
}

/** The mock's `truckContext` plus the names its payloads read. */
async function truckContext(tx: Tx, truckId: string) {
  const [truck] = await tx.select().from(trucks).where(eq(trucks.id, truckId));
  if (!truck) throw new Error(`no truck ${truckId}`);
  const [order] = await tx.select().from(orders).where(eq(orders.id, truck.orderId));
  const [sub] = await tx.select().from(subOrders).where(eq(subOrders.id, truck.subOrderId));
  if (!order || !sub) throw new Error(`truck ${truck.id} has no order`);
  const [plant] = await tx.select({ name: plants.name }).from(plants).where(eq(plants.id, truck.plantId));
  const plan = await tx.select({ plannedKg: truckPlanLines.plannedKg }).from(truckPlanLines).where(eq(truckPlanLines.truckId, truck.id));
  return {
    truck,
    order,
    sub,
    partyName: await partyNameOf(tx, order),
    plantName: plant?.name ?? '?',
    plannedKg: plan.reduce((sum, p) => sum + p.plannedKg, 0),
  };
}

export async function notifyTruckAssigned(tx: Tx, c: NotifyCtx, truckId: string): Promise<void> {
  const x = await truckContext(tx, truckId);
  const data: DataOf<'truck.assigned'> = {
    truckId: x.truck.id,
    orderId: x.order.id,
    vehicleNo: x.truck.vehicleNo,
    plannedKg: x.plannedKg,
    partyName: x.partyName,
    plantName: x.plantName,
  };
  await deliver(tx, c, {
    orderId: x.order.id,
    event: { kind: 'truck.assigned', actorId: c.actorId, plantIds: [x.truck.plantId] },
    dataFor: () => data,
  });
}

/** A truck was edited or cancelled: its plant's supervisors pull again. */
export async function notifyTruckChanged(tx: Tx, c: NotifyCtx, truckId: string): Promise<void> {
  const [truck] = await tx.select({ plantId: trucks.plantId, orderId: trucks.orderId }).from(trucks).where(eq(trucks.id, truckId));
  if (truck) await queueSync(tx, c, [truck.plantId], truck.orderId);
}

/** TON-57 Ruling 21: plant head alerted; owner and city staff a quiet row. `arrivedAt` is business time. */
export async function notifyArrived(tx: Tx, c: NotifyCtx, truckId: string): Promise<void> {
  const x = await truckContext(tx, truckId);
  if (!x.truck.atGateAt) throw new Error(`truck ${truckId} has not arrived`);
  const data: DataOf<'truck.arrived'> = {
    truckId: x.truck.id,
    orderId: x.order.id,
    vehicleNo: x.truck.vehicleNo,
    plannedKg: x.plannedKg,
    partyName: x.partyName,
    plantName: x.plantName,
    arrivedAt: x.truck.atGateAt.toISOString(),
  };
  await deliver(tx, c, {
    orderId: x.order.id,
    event: { kind: 'truck.arrived', actorId: c.actorId, plantIds: [x.truck.plantId] },
    dataFor: () => data,
  });
}

/** TON-57: the weights are saved at the plant; the approvers (owner, city staff) are asked. */
export async function notifyWeighed(tx: Tx, c: NotifyCtx, truckId: string, netKg: number): Promise<void> {
  const x = await truckContext(tx, truckId);
  const data: DataOf<'truck.weighed'> = {
    truckId: x.truck.id,
    orderId: x.order.id,
    vehicleNo: x.truck.vehicleNo,
    netKg,
    partyName: x.partyName,
    plantName: x.plantName,
  };
  await deliver(tx, c, {
    orderId: x.order.id,
    event: { kind: 'truck.weighed', actorId: c.actorId, plantIds: [x.truck.plantId] },
    dataFor: () => data,
  });
}

export async function notifyDispatched(tx: Tx, c: NotifyCtx, truckId: string, netKg: number): Promise<void> {
  const x = await truckContext(tx, truckId);
  const [company] = await tx.select({ name: companies.name }).from(companies).where(eq(companies.id, x.sub.companyId));
  const data: DataOf<'truck.dispatched'> = {
    truckId: x.truck.id,
    orderId: x.order.id,
    vehicleNo: x.truck.vehicleNo,
    netKg,
    partyName: x.partyName,
    companyName: company?.name ?? '?',
  };
  await deliver(tx, c, {
    orderId: x.order.id,
    event: { kind: 'truck.dispatched', actorId: c.actorId, plantIds: [x.truck.plantId] },
    dataFor: () => data,
  });
}

async function subContext(tx: Tx, subOrderId: string) {
  const [sub] = await tx.select().from(subOrders).where(eq(subOrders.id, subOrderId));
  const [order] = sub ? await tx.select().from(orders).where(eq(orders.id, sub.orderId)) : [];
  return sub && order ? { sub, order } : null;
}

export async function notifyOverTolerance(tx: Tx, c: NotifyCtx, subOrderId: string, overKg: number): Promise<void> {
  const x = await subContext(tx, subOrderId);
  if (!x) return;
  const data: DataOf<'order.over_tolerance'> = {
    orderId: x.order.id,
    subOrderId: x.sub.id,
    subOrderNumber: subOrderNumber(x.order.number, x.sub.suffix),
    partyName: await partyNameOf(tx, x.order),
    overKg,
  };
  await deliver(tx, c, {
    orderId: x.order.id,
    event: {
      kind: 'order.over_tolerance',
      actorId: c.actorId,
      plantIds: (await plantsOfCompanies(tx, c.tenantId, [x.sub.companyId])).map((p) => p.id),
      orderCreatorId: x.order.createdBy,
    },
    dataFor: () => data,
  });
}

/** Short close (or cancel) of a sub-order; the plants whose trucks it cancelled pull again. */
export async function notifyShortClosed(
  tx: Tx,
  c: NotifyCtx,
  subOrderId: string,
  closedKg: number,
  cancelledTruckPlantIds: readonly string[],
): Promise<void> {
  const x = await subContext(tx, subOrderId);
  if (!x) return;
  const data: DataOf<'order.short_closed'> = {
    orderId: x.order.id,
    subOrderNumber: subOrderNumber(x.order.number, x.sub.suffix),
    partyName: await partyNameOf(tx, x.order),
    closedKg,
  };
  await deliver(tx, c, {
    orderId: x.order.id,
    event: {
      kind: 'order.short_closed',
      actorId: c.actorId,
      plantIds: (await plantsOfCompanies(tx, c.tenantId, [x.sub.companyId])).map((p) => p.id),
      orderCreatorId: x.order.createdBy,
    },
    dataFor: () => data,
  });
  if (cancelledTruckPlantIds.length > 0) await queueSync(tx, c, cancelledTruckPlantIds, x.order.id);
}

export async function notifyRejection(tx: Tx, c: NotifyCtx, rejectionId: string): Promise<void> {
  const [r] = await tx
    .select({ code: weighmentRejections.code, truckId: weighmentRejections.truckId })
    .from(weighmentRejections)
    .where(eq(weighmentRejections.id, rejectionId));
  if (!r) throw new Error(`no rejection ${rejectionId}`);
  const [truck] = await tx
    .select({ vehicleNo: trucks.vehicleNo, plantId: trucks.plantId, orderId: trucks.orderId })
    .from(trucks)
    .where(eq(trucks.id, r.truckId));
  if (!truck) throw new Error(`rejection ${rejectionId} has no truck`);
  const data: DataOf<'rejection.created'> = { rejectionId, vehicleNo: truck.vehicleNo, code: r.code };
  await deliver(tx, c, {
    orderId: truck.orderId,
    event: { kind: 'rejection.created', actorId: c.actorId, plantIds: [truck.plantId] },
    dataFor: () => data,
  });
}

/** A broker payment: the money roles are told (never the payer). */
export async function notifyPayment(
  tx: Tx,
  c: NotifyCtx,
  actorName: string,
  p: { brokerId: string; brokerName: string; paidRupees: number; dueRupees: number; mode: PaymentMode },
): Promise<void> {
  const data: DataOf<'broker.payment_recorded'> = { ...p, actorName };
  await deliver(tx, c, {
    orderId: null,
    event: { kind: 'broker.payment_recorded', actorId: c.actorId, plantIds: [] },
    dataFor: () => data,
  });
}
