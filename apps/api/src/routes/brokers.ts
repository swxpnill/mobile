import {
  type BrokerDues,
  type BrokerLedger,
  type BrokerStatement,
  brokerDuesSchema,
  brokerLedgerSchema,
  brokerStatementQuerySchema,
  brokerStatementSchema,
  checkRange,
  isEarningSide,
  istDateOf,
  ledgerQuerySchema,
  paymentResultSchema,
  recordPaymentBodySchema,
  reverseEntryBodySchema,
  statementTotals,
} from '@tonnage/shared';
import { eq, max, sum } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { brokerLedger, parties } from '../db/schema/index.ts';
import { findBroker } from '../services/money/brokers.ts';
import { recordPayment, reverseEntry } from '../services/money/payments.ts';
import { AppError } from '../http/errors.ts';
import { defineRoute } from '../http/route.ts';
import { type LedgerRec, brokerSummary, entryDateOf, ledgerRows, loadBrokerLedger, toLedgerEntries } from '../services/money/ledgerViews.ts';

const cmp = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);

interface Cursor {
  entryDate: string;
  createdAt: string;
  id: string;
}
interface Keyed {
  rec: LedgerRec;
  entryDate: string;
}
const keyOf = (k: Keyed): Cursor => ({ entryDate: k.entryDate, createdAt: k.rec.createdAt, id: k.rec.id });

/** Newest first: entry date, then creation time, then id, all descending (the mock's order). */
const compareNewest = (x: Cursor, y: Cursor): number => cmp(y.entryDate, x.entryDate) || cmp(y.createdAt, x.createdAt) || cmp(y.id, x.id);
const newestFirst = (x: Keyed, y: Keyed): number => compareNewest(keyOf(x), keyOf(y));

/** The mock's opaque `before` cursor, the same encoding so bodies compare equal. */
const encodeCursor = (k: Keyed): string => `${k.entryDate}~${k.rec.createdAt}~${k.rec.id}`;
function decodeCursor(s: string): Cursor {
  const [entryDate, createdAt, id, ...rest] = s.split('~');
  if (!entryDate || !createdAt || !id || rest.length > 0) {
    throw new AppError(422, 'VALIDATION', [{ path: ['before'], message: 'Not a valid cursor' }]);
  }
  return { entryDate, createdAt, id };
}

/** Broker money (B4 Ruling 1): owner and city staff (`money.view`); plant roles 403. */
export async function brokerRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, 'GET', '/brokers/dues', {
    action: 'money.view',
    response: { 200: brokerDuesSchema },
    async handler({ tx }) {
      const brokers = await tx
        .select({ id: parties.id, name: parties.name, city: parties.city, active: parties.active })
        .from(parties)
        .where(eq(parties.type, 'broker'));
      const totals = await tx
        .select({ brokerId: brokerLedger.brokerId, due: sum(brokerLedger.amountRupees).mapWith(Number), last: max(brokerLedger.createdAt) })
        .from(brokerLedger)
        .groupBy(brokerLedger.brokerId);
      const byBroker = new Map(totals.map((t) => [t.brokerId, t]));
      const items = brokers
        .filter((b) => b.active || byBroker.has(b.id))
        .map((b) => {
          const t = byBroker.get(b.id);
          return {
            brokerId: b.id,
            name: b.name,
            city: b.city,
            active: b.active,
            dueRupees: t?.due ?? 0,
            lastEntryAt: t?.last ? t.last.toISOString() : null,
          };
        })
        .sort((x, y) => y.dueRupees - x.dueRupees || cmp(x.name, y.name));
      const totalDueRupees = items.reduce((s, i) => s + Math.max(i.dueRupees, 0), 0);
      return { body: { totalDueRupees, items } satisfies BrokerDues };
    },
  });

  defineRoute(app, 'GET', '/brokers/:id/ledger', {
    action: 'money.view',
    query: ledgerQuerySchema,
    response: { 200: brokerLedgerSchema },
    async handler({ tx, params, query, now }) {
      const broker = await findBroker(tx, params.id);
      const cursor = query.before === undefined ? null : decodeCursor(query.before);
      const all = await loadBrokerLedger(tx, broker.id);
      const byId = new Map(all.map((r) => [r.id, r]));
      const keyed = all
        .filter((r) => query.view === 'all' || isEarningSide(r, (id) => byId.get(id)) === (query.view === 'earnings'))
        .map((rec) => ({ rec, entryDate: entryDateOf(all, rec) }))
        .sort(newestFirst);
      const rest = cursor === null ? keyed : keyed.filter((k) => compareNewest(cursor, keyOf(k)) < 0);
      const page = rest.slice(0, query.limit);
      const last = page[page.length - 1];
      const body: BrokerLedger = {
        broker,
        summary: brokerSummary(all, istDateOf(now)),
        items: await toLedgerEntries(
          tx,
          page.map((k) => k.rec),
          all,
        ),
        nextBefore: rest.length > page.length && last ? encodeCursor(last) : null,
      };
      return { body };
    },
  });

  defineRoute(app, 'GET', '/brokers/:id/statement', {
    action: 'money.view',
    query: brokerStatementQuerySchema,
    response: { 200: brokerStatementSchema },
    async handler({ tx, params, query, now }) {
      const broker = await findBroker(tx, params.id);
      const range = checkRange(query.from, query.to, istDateOf(now));
      if (range === 'ORDER') throw new AppError(422, 'VALIDATION', [{ path: ['to'], message: 'To is before from' }]);
      if (range === 'FUTURE') throw new AppError(422, 'VALIDATION', [{ path: ['to'], message: 'Date cannot be in the future' }]);
      if (range === 'TOO_LONG') throw new AppError(422, 'VALIDATION', [{ path: ['from'], message: 'The range is too long' }]);
      const all = await loadBrokerLedger(tx, broker.id);
      const t = statementTotals(ledgerRows(all), query.from, query.to);
      const inRange = new Set(t.inRange.map((r) => r.id));
      const recs = all
        .filter((r) => inRange.has(r.id))
        .map((rec) => ({ rec, entryDate: entryDateOf(all, rec) }))
        .sort((x, y) => -newestFirst(x, y))
        .map((k) => k.rec);
      const byId = new Map(all.map((r) => [r.id, r]));
      const tds = recs.reduce((s, r) => {
        if (r.kind === 'payment') return s + (r.tdsRupees ?? 0);
        if (r.kind === 'reversal') {
          const target = r.reversesId === null ? undefined : byId.get(r.reversesId);
          return target?.kind === 'payment' ? s - (target.tdsRupees ?? 0) : s;
        }
        return s;
      }, 0);
      const body: BrokerStatement = {
        broker,
        from: query.from,
        to: query.to,
        openingDueRupees: t.openingDueRupees,
        earnedRupees: t.earnedRupees,
        paidRupees: t.paidRupees,
        tdsRupees: tds,
        closingDueRupees: t.closingDueRupees,
        items: await toLedgerEntries(tx, recs, all),
      };
      return { body };
    },
  });

  defineRoute(app, 'POST', '/brokers/:id/payments', {
    action: 'broker.pay',
    idempotent: true,
    body: recordPaymentBodySchema,
    response: { 201: paymentResultSchema },
    async handler({ tx, user, now, afterCommit, params, body }) {
      return { status: 201, body: await recordPayment(tx, { user, now, afterCommit }, params.id, body) };
    },
  });

  defineRoute(app, 'POST', '/ledger/:id/reverse', {
    action: 'broker.pay',
    idempotent: true,
    body: reverseEntryBodySchema,
    response: { 201: paymentResultSchema },
    async handler({ tx, user, now, afterCommit, params, body }) {
      return { status: 201, body: await reverseEntry(tx, { user, now, afterCommit }, params.id, body) };
    },
  });
}
