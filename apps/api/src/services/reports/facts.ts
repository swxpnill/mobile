import {
  type BookedLineFact,
  type BrokerFact,
  type OpenSubOrderFact,
  type ReportFacts,
  type ReportKind,
  type TruckLineFact,
  billedRate,
  isTerminal,
  lineValue,
  productDisplayName,
  subOrderNumber,
} from '@tonnage/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Tx } from '../../db/client.ts';
import {
  brokerLedger,
  companies,
  orderLines,
  orders,
  parties,
  plants,
  products,
  subOrders,
  truckAllocations,
  truckPlanLines,
  trucks,
} from '../../db/schema/index.ts';
import { graphMath } from '../../views/orderGraph.ts';
import { ledgerRows, loadBrokerLedger } from '../money/ledgerViews.ts';
import { loadOrderGraph } from '../orderGraph.ts';

/**
 * The mock's `report-facts.ts` on Postgres (B4 Ruling 10): one query per fact kind, only the kinds
 * the report reads, fed to the same shared aggregators. Date-keyed facts are narrowed in SQL to the
 * inclusive IST range on the same date the aggregator uses; the aggregator filters again.
 */

export interface ReportRange {
  from: string;
  to: string;
}

/** The kinds that read lifted kg. */
const LIFTED: ReadonlySet<ReportKind> = new Set(['dispatch-register', 'unit-sales', 'customer-wise', 'product-wise', 'loading-variance']);

const istDay = (col: unknown) => sql`((${col}) at time zone 'Asia/Kolkata')::date`;
const inIstRange = (col: unknown, r: ReportRange | null) => (r === null ? undefined : sql`${istDay(col)} between ${r.from}::date and ${r.to}::date`);

const customer = alias(parties, 'customer');
const broker = alias(parties, 'broker');

/** One fact per allocation of every dispatched truck; plan on a line with no net weight rides on the truck's first fact. */
async function truckLines(tx: Tx, range: ReportRange | null): Promise<TruckLineFact[]> {
  const rows = await tx
    .select({
      truckId: trucks.id,
      dispatchedAt: trucks.dispatchedAt,
      companyId: companies.id,
      companyCode: companies.code,
      companyName: companies.name,
      plantId: trucks.plantId,
      plantName: plants.name,
      orderId: orders.id,
      orderNumber: orders.number,
      suffix: subOrders.suffix,
      customerId: orders.customerId,
      customerName: customer.name,
      brokerId: orders.brokerId,
      brokerName: broker.name,
      vehicleNo: trucks.vehicleNo,
      loadingSlipNo: trucks.loadingSlipNo,
      orderLineId: orderLines.id,
      productId: products.id,
      category: products.category,
      grade: products.grade,
      sizeLabel: products.sizeLabel,
      length: orderLines.length,
      netKg: truckAllocations.netKg,
      ratePerMt: orderLines.rate,
      overpricePerMt: orderLines.overpricePerMt,
    })
    .from(trucks)
    .innerJoin(truckAllocations, eq(truckAllocations.truckId, trucks.id))
    .innerJoin(orderLines, eq(orderLines.id, truckAllocations.orderLineId))
    .innerJoin(products, eq(products.id, orderLines.productId))
    .innerJoin(subOrders, eq(subOrders.id, trucks.subOrderId))
    .innerJoin(orders, eq(orders.id, trucks.orderId))
    .innerJoin(companies, eq(companies.id, subOrders.companyId))
    .leftJoin(plants, eq(plants.id, trucks.plantId))
    .leftJoin(customer, eq(customer.id, orders.customerId))
    .leftJoin(broker, eq(broker.id, orders.brokerId))
    .where(and(eq(trucks.state, 'dispatched'), sql`${trucks.dispatchedAt} is not null`, inIstRange(trucks.dispatchedAt, range)))
    .orderBy(asc(trucks.id), asc(truckAllocations.position));
  if (rows.length === 0) return [];

  const truckIds = [...new Set(rows.map((r) => r.truckId))];
  const plan = new Map<string, { orderLineId: string; plannedKg: number }[]>();
  for (let i = 0; i < truckIds.length; i += 1_000) {
    const part = await tx
      .select({ truckId: truckPlanLines.truckId, orderLineId: truckPlanLines.orderLineId, plannedKg: truckPlanLines.plannedKg })
      .from(truckPlanLines)
      .where(inArray(truckPlanLines.truckId, truckIds.slice(i, i + 1_000)));
    for (const p of part) plan.set(p.truckId, [...(plan.get(p.truckId) ?? []), p]);
  }
  const allocatedOf = new Map<string, Set<string>>();
  for (const r of rows) allocatedOf.set(r.truckId, (allocatedOf.get(r.truckId) ?? new Set()).add(r.orderLineId));

  const out: TruckLineFact[] = [];
  let previous: string | null = null;
  for (const r of rows) {
    const first = r.truckId !== previous;
    previous = r.truckId;
    const truckPlan = plan.get(r.truckId) ?? [];
    const allocated = allocatedOf.get(r.truckId)!;
    const orphanPlanKg = truckPlan.filter((p) => !allocated.has(p.orderLineId)).reduce((n, p) => n + p.plannedKg, 0);
    out.push({
      truckId: r.truckId,
      dispatchedAt: r.dispatchedAt!.toISOString(),
      companyId: r.companyId,
      companyCode: r.companyCode,
      companyName: r.companyName,
      plantId: r.plantId,
      plantName: r.plantName ?? '',
      orderId: r.orderId,
      orderNumber: r.orderNumber,
      subOrderNumber: subOrderNumber(r.orderNumber, r.suffix),
      customerId: r.customerId,
      customerName: r.customerId ? r.customerName : null,
      brokerId: r.brokerId,
      brokerName: r.brokerId ? r.brokerName : null,
      vehicleNo: r.vehicleNo,
      loadingSlipNo: r.loadingSlipNo ?? '',
      productId: r.productId,
      productName: productDisplayName(r),
      sizeLabel: r.sizeLabel,
      lengthValue: r.length.value,
      lengthUnit: r.length.unit,
      plannedKg: (truckPlan.find((p) => p.orderLineId === r.orderLineId)?.plannedKg ?? 0) + (first ? orphanPlanKg : 0),
      netKg: r.netKg,
      ratePerMt: r.ratePerMt,
      overpricePerMt: r.overpricePerMt,
    });
  }
  return out;
}

/** Every non-terminal sub-order with its totals, from the order graphs and the shared order math. */
async function openSubOrders(tx: Tx): Promise<OpenSubOrderFact[]> {
  const ids = (await tx.select({ id: orders.id }).from(orders).orderBy(asc(orders.id))).map((r) => r.id);
  if (ids.length === 0) return [];
  const graphs = await loadOrderGraph(tx, ids);
  const codes = new Map((await tx.select({ id: companies.id, code: companies.code }).from(companies)).map((c) => [c.id, c.code]));
  const customerIds = [...new Set([...graphs.values()].map((g) => g.order.customerId).filter((x): x is string => x !== null))];
  const names = new Map(
    customerIds.length ? (await tx.select({ id: parties.id, name: parties.name }).from(parties).where(inArray(parties.id, customerIds))).map((p) => [p.id, p.name]) : [],
  );
  const out: OpenSubOrderFact[] = [];
  for (const id of ids) {
    const g = graphs.get(id);
    if (!g) continue;
    const math = graphMath(g);
    for (const s of g.subOrders) {
      if (isTerminal(math.subOrderStatus(s))) continue;
      const totals = math.subOrderTotals(s);
      out.push({
        subOrderId: s.sub.id,
        orderId: g.order.id,
        subOrderNumber: subOrderNumber(g.order.number, s.sub.suffix),
        companyId: s.sub.companyId,
        companyCode: codes.get(s.sub.companyId) ?? '',
        customerId: g.order.customerId,
        customerName: g.order.customerId ? (names.get(g.order.customerId) ?? null) : null,
        createdAt: g.order.createdAt.toISOString(),
        orderedKg: totals.orderedKg,
        dispatchedKg: totals.dispatchedKg,
        pendingKg: totals.pendingKg,
      });
    }
  }
  return out;
}

/** One fact per line of every order booked in the range; a cancelled sub-order books nothing. */
async function bookedLines(tx: Tx, range: ReportRange | null): Promise<BookedLineFact[]> {
  const rows = await tx
    .select({
      orderId: orders.id,
      createdAt: orders.createdAt,
      companyId: subOrders.companyId,
      customerId: orders.customerId,
      customerName: customer.name,
      orderedKg: orderLines.orderedKg,
      rate: orderLines.rate,
      overpricePerMt: orderLines.overpricePerMt,
    })
    .from(orderLines)
    .innerJoin(subOrders, eq(subOrders.id, orderLines.subOrderId))
    .innerJoin(orders, eq(orders.id, subOrders.orderId))
    .leftJoin(customer, eq(customer.id, orders.customerId))
    .where(and(sql`${subOrders.closeKind} is distinct from 'cancel'`, inIstRange(orders.createdAt, range)))
    .orderBy(asc(orderLines.id));
  return rows.map((r) => ({
    orderId: r.orderId,
    createdAt: r.createdAt.toISOString(),
    companyId: r.companyId,
    customerId: r.customerId,
    customerName: r.customerId ? r.customerName : null,
    orderedKg: r.orderedKg,
    valueRupees: lineValue(r.orderedKg, billedRate(r.rate, r.overpricePerMt)),
  }));
}

/** Brokers with at least one ledger row, each with its whole ledger (due spans all time). */
async function brokers(tx: Tx): Promise<BrokerFact[]> {
  const withRows = await tx
    .selectDistinct({ id: parties.id, name: parties.name })
    .from(parties)
    .innerJoin(brokerLedger, eq(brokerLedger.brokerId, parties.id))
    .where(eq(parties.type, 'broker'))
    .orderBy(asc(parties.id));
  const out: BrokerFact[] = [];
  for (const b of withRows) {
    const all = await loadBrokerLedger(tx, b.id);
    const rows = ledgerRows(all);
    out.push({
      brokerId: b.id,
      brokerName: b.name,
      rows: rows.map((r, i) => ({ ...r, earningLines: all[i]!.breakdown.map((x) => ({ ...x })) })),
    });
  }
  return out;
}

/** Only the facts `kind` reads; the rest stay empty. `range` null loads every date. */
export async function loadReportFacts(tx: Tx, kind: ReportKind, range: ReportRange | null): Promise<ReportFacts> {
  return {
    truckLines: LIFTED.has(kind) ? await truckLines(tx, range) : [],
    openSubOrders: kind === 'pending-orders' ? await openSubOrders(tx) : [],
    bookedLines: kind === 'customer-wise' ? await bookedLines(tx, range) : [],
    brokers: kind === 'broker-wise' ? await brokers(tx) : [],
  };
}
