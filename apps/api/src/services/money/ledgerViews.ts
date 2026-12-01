import {
  type BrokerLedger,
  type LedgerEntry,
  type LedgerRow,
  brokerDue,
  formatLength,
  istDateOf,
  monthOf,
  monthTotals,
  productDisplayName,
  subOrderNumber,
  unpaidKg,
} from '@tonnage/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../../db/client.ts';
import {
  brokerLedger,
  orderLines,
  orders,
  products,
  subOrders,
  trucks,
  users,
} from '../../db/schema/index.ts';

/**
 * The mock's `ledger-views.ts` on Postgres (B4 Ruling 11). A broker's rows are loaded once, in the
 * order they were written (the mock's array order), each with its truck's `dispatched_at`; the pure
 * functions below read only that list, as the mock reads its store.
 */

type LedgerRowDb = typeof brokerLedger.$inferSelect;

/** A `broker_ledger` row with ISO times, plus its truck's dispatch time (the IST day of an earning). */
export type LedgerRec = Omit<LedgerRowDb, 'createdAt'> & {
  createdAt: string;
  truckDispatchedAt: string | null;
};

/** One broker's rows, oldest written first. */
export async function loadBrokerLedger(tx: Tx, brokerId: string): Promise<LedgerRec[]> {
  const rows = await tx
    .select({ rec: brokerLedger, dispatchedAt: trucks.dispatchedAt })
    .from(brokerLedger)
    .leftJoin(trucks, eq(trucks.id, brokerLedger.truckId))
    .where(eq(brokerLedger.brokerId, brokerId))
    .orderBy(asc(brokerLedger.createdAt), asc(brokerLedger.id));
  return rows.map(({ rec, dispatchedAt }) => ({
    ...rec,
    createdAt: rec.createdAt.toISOString(),
    truckDispatchedAt: dispatchedAt ? dispatchedAt.toISOString() : null,
  }));
}

const sumKg = (rec: LedgerRec): number => rec.breakdown.reduce((n, b) => n + b.netKg, 0);

/** The IST day of the truck's dispatch, when the row is an earning of a dispatched truck. */
function truckDayOf(rec: LedgerRec): string | undefined {
  if (rec.kind !== 'earning' || rec.truckId === null) return undefined;
  return rec.truckDispatchedAt ? istDateOf(rec.truckDispatchedAt) : undefined;
}

/**
 * The IST day a row counts on (F4 Ruling 4): a truck's first earning on its dispatch day, a
 * correction's rows on the day they were written, a payment on its `paidOn`.
 */
export function entryDateOf(all: readonly LedgerRec[], rec: LedgerRec): string {
  if (rec.kind === 'payment' && rec.paidOn !== null) return rec.paidOn;
  const truckDay = truckDayOf(rec);
  if (truckDay !== undefined) {
    const first = all.find((r) => r.kind === 'earning' && r.truckId === rec.truckId);
    if (first?.id === rec.id) return truckDay;
  }
  return istDateOf(rec.createdAt);
}

function toRow(all: readonly LedgerRec[], rec: LedgerRec): LedgerRow {
  const truckDay = truckDayOf(rec);
  return {
    id: rec.id,
    kind: rec.kind,
    amountRupees: rec.amountRupees,
    netKg: sumKg(rec),
    entryDate: entryDateOf(all, rec),
    // FIFO places every earning of a truck, a replacement included, on its dispatch day.
    ...(truckDay === undefined ? {} : { fifoDate: truckDay }),
    createdAt: rec.createdAt,
    reversesId: rec.reversesId,
  };
}

/** Every row of one broker as the pure ledger rules see it. */
export function ledgerRows(all: readonly LedgerRec[]): LedgerRow[] {
  return all.map((r) => toRow(all, r));
}

/** The ledger header: due, kg dispatched and not yet paid, and this IST month's earned and paid. */
export function brokerSummary(all: readonly LedgerRec[], today: string): BrokerLedger['summary'] {
  const rows = ledgerRows(all);
  const month = monthOf(today);
  const { earnedRupees, paidRupees } = monthTotals(rows, month);
  return {
    dueRupees: brokerDue(rows),
    unpaidKg: unpaidKg(rows),
    month,
    earnedThisMonthRupees: earnedRupees,
    paidThisMonthRupees: paidRupees,
  };
}

/** The mock's `toLedgerEntry` for these rows, with the names they show loaded once. `all` is the broker's whole ledger. */
export async function toLedgerEntries(
  tx: Tx,
  page: readonly LedgerRec[],
  all: readonly LedgerRec[],
): Promise<LedgerEntry[]> {
  const truckIds = [...new Set(page.map((r) => r.truckId).filter((x): x is string => x !== null))];
  const truckRows = truckIds.length
    ? await tx
        .select({
          id: trucks.id,
          vehicleNo: trucks.vehicleNo,
          orderId: trucks.orderId,
          subOrderId: trucks.subOrderId,
        })
        .from(trucks)
        .where(inArray(trucks.id, truckIds))
    : [];
  const orderIds = [...new Set(truckRows.map((t) => t.orderId))];
  const subIds = [...new Set(truckRows.map((t) => t.subOrderId))];
  const lineIds = [...new Set(page.flatMap((r) => r.breakdown.map((b) => b.orderLineId)))];
  // One query at a time: they share the transaction's client.
  const orderRows = await (orderIds.length
    ? tx
        .select({ id: orders.id, number: orders.number })
        .from(orders)
        .where(inArray(orders.id, orderIds))
    : []);
  const subRows = await (subIds.length
    ? tx
        .select({ id: subOrders.id, suffix: subOrders.suffix })
        .from(subOrders)
        .where(inArray(subOrders.id, subIds))
    : []);
  const lineRows = await (lineIds.length
    ? tx
        .select({
          id: orderLines.id,
          length: orderLines.length,
          category: products.category,
          grade: products.grade,
          sizeLabel: products.sizeLabel,
        })
        .from(orderLines)
        .innerJoin(products, eq(products.id, orderLines.productId))
        .where(inArray(orderLines.id, lineIds))
    : []);
  const userRows = await (page.length
    ? tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, [...new Set(page.map((r) => r.createdBy))]))
    : []);
  const truckOf = new Map(truckRows.map((t) => [t.id, t]));
  const orderOf = new Map(orderRows.map((o) => [o.id, o]));
  const subOf = new Map(subRows.map((s) => [s.id, s]));
  const lineOf = new Map(lineRows.map((l) => [l.id, l]));
  const nameOf = new Map(userRows.map((u) => [u.id, u.name]));
  const lineName = (orderLineId: string): string => {
    const l = lineOf.get(orderLineId);
    return l ? `${productDisplayName(l)} · ${formatLength(l.length)}` : '';
  };

  return page.map((rec): LedgerEntry => {
    const truck = rec.truckId === null ? undefined : truckOf.get(rec.truckId);
    const order = truck ? orderOf.get(truck.orderId) : undefined;
    const sub = truck ? subOf.get(truck.subOrderId) : undefined;
    const isPayment =
      rec.kind === 'payment' && rec.mode !== null && rec.paidRupees !== null && rec.paidOn !== null;
    return {
      id: rec.id,
      kind: rec.kind,
      amountRupees: rec.amountRupees,
      entryDate: entryDateOf(all, rec),
      createdAt: rec.createdAt,
      createdBy: { id: rec.createdBy, name: nameOf.get(rec.createdBy) ?? '' },
      truck:
        truck && order && sub
          ? {
              truckId: truck.id,
              vehicleNo: truck.vehicleNo,
              orderId: order.id,
              orderNumber: order.number,
              subOrderNumber: subOrderNumber(order.number, sub.suffix),
              netKg: sumKg(rec),
            }
          : null,
      earningLines: rec.breakdown.map((b) => ({
        productName: lineName(b.orderLineId),
        netKg: b.netKg,
        commissionPerMt: b.commissionPerMt,
        overpricePerMt: b.overpricePerMt,
      })),
      payment: isPayment
        ? {
            mode: rec.mode!,
            utr: rec.utr,
            paidRupees: rec.paidRupees!,
            tdsRupees: rec.tdsRupees ?? 0,
            paidOn: rec.paidOn!,
          }
        : null,
      reversesId: rec.reversesId,
      reversedById: all.find((r) => r.reversesId === rec.id)?.id ?? null,
      note: rec.note,
    };
  });
}
