import { type PaymentResult, type RecordPaymentBody, type ReverseEntryBody, brokerDue, istDateOf, paymentAmount } from '@tonnage/shared';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { Tx } from '../../db/client.ts';
import { pgError } from '../../db/pg-error.ts';
import { brokerLedger } from '../../db/schema/index.ts';
import type { AuthedUser } from '../../http/auth-hook.ts';
import { AppError } from '../../http/errors.ts';
import type { RouteCtx } from '../../http/route.ts';
import { logActivity } from '../activity.ts';
import { notifyCtx } from '../dispatchEffects.ts';
import { notifyPayment } from '../notify/events.ts';
import { whatsAppPayment } from '../notify/whatsapp.ts';
import { findBroker } from './brokers.ts';
import { ledgerRows, loadBrokerLedger, toLedgerEntries } from './ledgerViews.ts';

/** Who pays and when; `afterCommit` kicks the outbox once the payment has committed. */
export interface MoneyCtx {
  user: AuthedUser;
  now: number;
  afterCommit?: RouteCtx<unknown, unknown>['afterCommit'];
}

const DAY_MS = 86_400_000;

/** A payment date is today or earlier, and at most 365 days back (the mock's `assertPaidOn`). */
function assertPaidOn(date: string, now: number): void {
  if (date > istDateOf(now)) throw new AppError(422, 'VALIDATION', [{ path: ['paidOn'], message: 'Date cannot be in the future' }]);
  if (date < istDateOf(now - 365 * DAY_MS)) {
    throw new AppError(422, 'VALIDATION', [{ path: ['paidOn'], message: 'Date cannot be more than 365 days back' }]);
  }
}

/** The new row as a ledger entry, and the broker's due after it. */
async function resultFor(tx: Tx, brokerId: string, entryId: string): Promise<PaymentResult> {
  const all = await loadBrokerLedger(tx, brokerId);
  const rec = all.find((r) => r.id === entryId);
  if (!rec) throw new Error(`ledger row ${entryId} vanished`);
  const [entry] = await toLedgerEntries(tx, [rec], all);
  return { entry: entry!, dueRupees: brokerDue(ledgerRows(all)) };
}

/**
 * `POST /v1/brokers/:id/payments` (Ruling 12): the broker row locked `for no key update`, then the
 * payment of −(paid + TDS), its activity and `broker.payment_recorded` for the money roles.
 */
export async function recordPayment(tx: Tx, c: MoneyCtx, brokerId: string | undefined, body: RecordPaymentBody): Promise<PaymentResult> {
  const broker = await findBroker(tx, brokerId, true);
  assertPaidOn(body.paidOn, c.now);
  const id = uuidv7();
  await tx.insert(brokerLedger).values({
    id,
    tenantId: c.user.tenantId,
    brokerId: broker.id,
    kind: 'payment',
    truckId: null,
    amountRupees: paymentAmount(body.paidRupees, body.tdsRupees),
    breakdown: [],
    reversesId: null,
    createdAt: new Date(c.now),
    createdBy: c.user.id,
    mode: body.mode,
    utr: body.utr,
    tdsRupees: body.tdsRupees,
    paidRupees: body.paidRupees,
    paidOn: body.paidOn,
    note: null,
  });
  await logActivity(tx, c.user, c.now, {
    entityType: 'broker',
    entityId: broker.id,
    action: 'broker.payment_recorded',
    meta: { entryId: id, mode: body.mode, utr: body.utr, paidRupees: body.paidRupees, tdsRupees: body.tdsRupees, paidOn: body.paidOn },
  });
  const result = await resultFor(tx, broker.id, id);
  await notifyPayment(tx, notifyCtx(c), c.user.name, {
    brokerId: broker.id,
    brokerName: broker.name,
    paidRupees: body.paidRupees,
    dueRupees: result.dueRupees,
    mode: body.mode,
  });
  await whatsAppPayment(tx, notifyCtx(c), broker.id, { paidRupees: body.paidRupees, mode: body.mode, utr: body.utr });
  return result;
}

/**
 * `POST /v1/ledger/:id/reverse` (Ruling 12): the target locked `for update`; only a payment, once.
 * `broker_ledger_one_reversal_key` is the race guard behind the check.
 */
export async function reverseEntry(tx: Tx, c: MoneyCtx, entryId: string | undefined, body: ReverseEntryBody): Promise<PaymentResult> {
  if (entryId === undefined) throw new AppError(404, 'NOT_FOUND');
  const [target] = await tx.select().from(brokerLedger).where(eq(brokerLedger.id, entryId)).for('update');
  if (!target) throw new AppError(404, 'NOT_FOUND');
  if (target.kind !== 'payment') throw new AppError(409, 'NOT_REVERSIBLE');
  const [done] = await tx.select({ id: brokerLedger.id }).from(brokerLedger).where(eq(brokerLedger.reversesId, target.id));
  if (done) throw new AppError(409, 'ALREADY_REVERSED');
  const id = uuidv7();
  try {
    await tx.insert(brokerLedger).values({
      id,
      tenantId: target.tenantId,
      brokerId: target.brokerId,
      kind: 'reversal',
      truckId: null,
      amountRupees: -target.amountRupees,
      breakdown: [],
      reversesId: target.id,
      createdAt: new Date(c.now),
      createdBy: c.user.id,
      mode: null,
      utr: null,
      tdsRupees: null,
      paidRupees: null,
      paidOn: null,
      note: body.reason,
    });
  } catch (e) {
    if (pgError(e)?.constraint === 'broker_ledger_one_reversal_key') throw new AppError(409, 'ALREADY_REVERSED');
    throw e;
  }
  await logActivity(tx, c.user, c.now, {
    entityType: 'broker',
    entityId: target.brokerId,
    action: 'broker.payment_reversed',
    meta: { entryId: id, reversesId: target.id, reason: body.reason },
  });
  return resultFor(tx, target.brokerId, id);
}
