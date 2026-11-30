import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import { companies, orderLines, orders, parties, plants, subOrders } from '../../db/schema/index.ts';
import { deliver, type NotifyCtx } from './deliver.ts';

/**
 * The mock's `notify*` functions, one per business event (B4 Ruling 5). They run inside the write's
 * transaction and only write rows; nothing is sent here.
 */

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
  const plantRows = companyIds.length
    ? await tx
        .select({ id: plants.id, companyId: plants.companyId })
        .from(plants)
        .where(and(eq(plants.tenantId, c.tenantId), inArray(plants.companyId, companyIds)))
    : [];
  const partyId = order.customerId ?? order.brokerId;
  const [party] = partyId ? await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, partyId)) : [];
  const partyName = party?.name ?? 'Customer not added yet';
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
