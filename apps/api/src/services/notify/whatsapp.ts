import { normalizeIndianMobile, orderStatus, type PaymentMode } from '@tonnage/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { Tx } from '../../db/client.ts';
import { contactNumbers, notificationOutbox, orderLines, orders, partyContacts, subOrders, trucks } from '../../db/schema/index.ts';
import type { WhatsAppMessage, WhatsAppTemplate } from '../../notify/notifier.ts';
import { graphMath } from '../../views/orderGraph.ts';
import { loadOrderGraph } from '../orderGraph.ts';
import { kickAfterCommit, type NotifyCtx } from './deliver.ts';

/**
 * WhatsApp events (B4 Ruling 9), log-only until a provider is chosen (spec §13 open item 11). The
 * templates live here because that item will change them. No rate or ₹ ever goes to a customer;
 * only the broker's own payment carries rupees, and only to the broker.
 */

/** The parties' WhatsApp-tagged numbers that are real Indian mobiles, in contact order, once each. */
async function whatsAppNumbers(tx: Tx, partyIds: readonly string[]): Promise<string[]> {
  if (partyIds.length === 0) return [];
  const rows = await tx
    .select({ number: contactNumbers.number })
    .from(contactNumbers)
    .innerJoin(partyContacts, eq(partyContacts.id, contactNumbers.contactId))
    .where(and(inArray(contactNumbers.partyId, [...partyIds]), eq(contactNumbers.whatsapp, true)))
    .orderBy(asc(contactNumbers.partyId), asc(partyContacts.position), asc(contactNumbers.position));
  const out: string[] = [];
  for (const r of rows) {
    const n = normalizeIndianMobile(r.number);
    if (n !== null && !out.includes(n)) out.push(n);
  }
  return out;
}

/** One `whatsapp` outbox row per number, in the business transaction; sent by the worker after commit. */
export async function enqueueWhatsApp(
  tx: Tx,
  c: NotifyCtx,
  e: { orderId: string | null; partyIds: readonly string[]; template: WhatsAppTemplate; vars: WhatsAppMessage['vars'] },
): Promise<void> {
  const numbers = await whatsAppNumbers(tx, e.partyIds);
  if (numbers.length === 0) return;
  const at = new Date(c.now);
  await tx.insert(notificationOutbox).values(
    numbers.map((to) => ({
      id: uuidv7(),
      tenantId: c.tenantId,
      channel: 'whatsapp' as const,
      userId: null,
      notificationId: null,
      orderId: e.orderId,
      payload: { to, template: e.template, vars: e.vars } satisfies WhatsAppMessage as unknown as Record<string, unknown>,
      status: 'pending' as const,
      attempts: 0,
      nextAttemptAt: at,
      createdAt: at,
    })),
  );
  kickAfterCommit(tx, c);
}

const partiesOf = (o: { customerId: string | null; brokerId: string | null }) =>
  [o.customerId, o.brokerId].filter((x): x is string => x !== null);

/** `order_created`: the order's number and its total booked kg. */
export async function whatsAppOrderCreated(tx: Tx, c: NotifyCtx, orderId: string): Promise<void> {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId));
  if (!order) return;
  const lines = await tx
    .select({ kg: orderLines.orderedKg })
    .from(orderLines)
    .innerJoin(subOrders, eq(subOrders.id, orderLines.subOrderId))
    .where(eq(subOrders.orderId, orderId));
  await enqueueWhatsApp(tx, c, {
    orderId,
    partyIds: partiesOf(order),
    template: 'order_created',
    vars: { orderNumber: order.number, totalKg: lines.reduce((n, l) => n + l.kg, 0) },
  });
}

/** `truck_dispatched`: number, vehicle, net kg and loading slip; no rate or ₹. */
export async function whatsAppDispatched(tx: Tx, c: NotifyCtx, truckId: string, netKg: number): Promise<void> {
  const [t] = await tx.select().from(trucks).where(eq(trucks.id, truckId));
  const [order] = t ? await tx.select().from(orders).where(eq(orders.id, t.orderId)) : [];
  if (!t || !order) return;
  await enqueueWhatsApp(tx, c, {
    orderId: order.id,
    partyIds: partiesOf(order),
    template: 'truck_dispatched',
    vars: { orderNumber: order.number, vehicleNo: t.vehicleNo, netKg, loadingSlip: t.loadingSlipNo ?? '' },
  });
}

/** `order_closed`, when a dispatch, a tolerance close or a short close leaves the order completed or short closed. */
export async function whatsAppIfOrderClosed(tx: Tx, c: NotifyCtx, orderId: string): Promise<void> {
  const g = (await loadOrderGraph(tx, [orderId])).get(orderId);
  if (!g) return;
  const math = graphMath(g);
  const status = orderStatus({ isDraft: false, subOrders: g.subOrders.map((s) => math.subOrderStatus(s)) });
  if (status !== 'completed' && status !== 'short_closed') return;
  await enqueueWhatsApp(tx, c, {
    orderId,
    partyIds: partiesOf(g.order),
    template: 'order_closed',
    vars: { orderNumber: g.order.number, status },
  });
}

/** `broker_payment`, to the broker only. */
export async function whatsAppPayment(
  tx: Tx,
  c: NotifyCtx,
  brokerId: string,
  p: { paidRupees: number; mode: PaymentMode; utr: string | null },
): Promise<void> {
  await enqueueWhatsApp(tx, c, {
    orderId: null,
    partyIds: [brokerId],
    template: 'broker_payment',
    vars: { paidRupees: p.paidRupees, mode: p.mode, ...(p.utr !== null ? { utr: p.utr } : {}) },
  });
}
