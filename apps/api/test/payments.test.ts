import { type BrokerLedger, type Order, type PaymentResult, SAMPLE_WORLD, istDateOf } from '@tonnage/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../src/db/client.ts';
import { loadAuthedUser } from '../src/http/auth-hook.ts';
import { recordPayment } from '../src/services/money/payments.ts';
import { closeTestApps } from './helpers.ts';
import { waitForLockWaiters, withLockHolder } from './support/lockWait.ts';
import { canvasOrder, createMasters, type Masters } from './support/masters.ts';
import { normaliseIds } from './support/normalise.ts';
import { buildParity, type Parity, type Res, type Side } from './support/parity.ts';

afterEach(closeTestApps);

/** B4 Task 6: record and reverse broker payments (Ruling 12). */

const T = SAMPLE_WORLD.ids.tenant;
const U = SAMPLE_WORLD.ids.users;

let p: Parity;
const masters = new Map<Side, Masters>();
const orders = new Map<Side, Order>();
const m = (s: Side) => masters.get(s)!;
const broker = (s: Side) => m(s).broker.id;

function expectSame([mock, api]: [Res, Res]): void {
  expect(api.status, JSON.stringify(api.body)).toBe(mock.status);
  expect(normaliseIds(api.body)).toEqual(normaliseIds(mock.body));
}

const neft = () => ({ paidRupees: 50_000, tdsRupees: 1_000, mode: 'neft', utr: 'UTR223614', paidOn: istDateOf(p.clock.now()) });
const sql = async (q: string, args: unknown[] = []) => (await p.t.ownerDb.$client.query(q, args)).rows;

beforeEach(async () => {
  p = await buildParity();
  masters.clear();
  orders.clear();
  for (const side of [p.mock, p.api]) masters.set(side, await createMasters(side));
  for (const side of [p.mock, p.api]) {
    const res = await side.call('POST', '/v1/orders', { body: canvasOrder(m(side)) });
    expect(res.status).toBe(201);
    const order = res.body as Order;
    orders.set(side, order);
    const line = order.subOrders[0]!.lines[0]!;
    await side.addTruck({
      subOrderId: order.subOrders[0]!.id,
      state: 'dispatched',
      vehicleNo: 'CG 04 MK 2291',
      tareKg: 12_000,
      plan: [{ orderLineId: line.id, plannedKg: 14_000 }],
      allocations: [{ orderLineId: line.id, netKg: 14_000 }],
    });
  }
  p.clock.advance(60_000);
});

describe('payments (B4 Task 6)', () => {
  it('a NEFT payment of ₹50,000 with ₹1,000 TDS: −51,000, the due moved, activity, owner and city staff told', async () => {
    const due = async (s: Side) => ((await s.call('GET', `/v1/brokers/${broker(s)}/ledger`)).body as BrokerLedger).summary.dueRupees;
    const before = await due(p.api);
    const res = await p.both('POST', (s) => `/v1/brokers/${broker(s)}/payments`, () => ({ as: 'priya', body: neft() }));
    expectSame(res);
    expect(res[1].status).toBe(201);
    const body = res[1].body as PaymentResult;
    expect(body.entry.amountRupees).toBe(-51_000);
    expect(body.dueRupees).toBe(before - 51_000);
    expect(await sql(`select action from activity_log where entity_type = 'broker' and entity_id = $1`, [broker(p.api)])).toEqual([
      { action: 'broker.payment_recorded' },
    ]);
    const told = await sql(`select user_id from notifications where kind = 'broker.payment_recorded' order by user_id`);
    expect(told.map((r) => r.user_id)).toEqual([U.rajesh, U.amit].sort());
    expectSame(await p.both('GET', (s) => `/v1/brokers/${broker(s)}/ledger`));
    expectSame(await p.both('GET', () => '/v1/notifications'));
  });

  it('the same Idempotency-Key replays one payment', async () => {
    const key = uuidv7();
    const first = await p.api.call('POST', `/v1/brokers/${broker(p.api)}/payments`, { key, body: neft() });
    const again = await p.api.call('POST', `/v1/brokers/${broker(p.api)}/payments`, { key, body: neft() });
    expect(first.status).toBe(201);
    expect(again).toEqual(first);
    expect(await sql(`select count(*)::int as n from broker_ledger where kind = 'payment'`)).toEqual([{ n: 1 }]);
  });

  it('reverse once (+51,000); again 409 ALREADY_REVERSED; an earning 409 NOT_REVERSIBLE; a 2-character reason 422', async () => {
    const paid = await p.both('POST', (s) => `/v1/brokers/${broker(s)}/payments`, () => ({ body: neft() }));
    const id = (i: 0 | 1) => (paid[i].body as PaymentResult).entry.id;
    const on = (s: Side) => id(s.name === 'mock' ? 0 : 1);
    const reason = { reason: 'Entered twice' };
    const rev = await p.both('POST', (s) => `/v1/ledger/${on(s)}/reverse`, () => ({ body: reason }));
    expectSame(rev);
    expect((rev[1].body as PaymentResult).entry).toMatchObject({ kind: 'reversal', amountRupees: 51_000 });
    const twice = await p.both('POST', (s) => `/v1/ledger/${on(s)}/reverse`, () => ({ body: reason }));
    expectSame(twice);
    expect((twice[1].body as { code: string }).code).toBe('ALREADY_REVERSED');
    const earning = async (s: Side) =>
      ((await s.call('GET', `/v1/brokers/${broker(s)}/ledger?view=earnings`)).body as BrokerLedger).items[0]!.id;
    const earnings = { mock: await earning(p.mock), api: await earning(p.api) };
    const notRev = await p.both('POST', (s) => `/v1/ledger/${earnings[s.name]}/reverse`, () => ({ body: reason }));
    expectSame(notRev);
    expect((notRev[1].body as { code: string }).code).toBe('NOT_REVERSIBLE');
    expectSame(await p.both('POST', (s) => `/v1/ledger/${on(s)}/reverse`, () => ({ body: { reason: 'no' } })));
    expectSame(await p.both('POST', () => `/v1/ledger/${uuidv7()}/reverse`, () => ({ body: reason })));
    expectSame(await p.both('GET', (s) => `/v1/brokers/${broker(s)}/ledger`));
  });

  it('Review Focus 2: two reversals at once: one 201, one 409, one reversal row', async () => {
    const paid = (await p.api.call('POST', `/v1/brokers/${broker(p.api)}/payments`, { body: neft() })).body as PaymentResult;
    const send = () => p.api.call('POST', `/v1/ledger/${paid.entry.id}/reverse`, { body: { reason: 'Entered twice' } });
    const [a, b] = await withLockHolder(p.t.ownerDb, async (holder, track) => {
      await holder.query('select 1 from broker_ledger where id = $1 for update', [paid.entry.id]);
      const x = track(send());
      const y = track(send());
      await waitForLockWaiters(p.t.ownerDb, 2);
      await holder.query('commit');
      return [await x, await y];
    });
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(([a, b].find((r) => r.status === 409)!.body as { code: string }).code).toBe('ALREADY_REVERSED');
    expect(await sql(`select count(*)::int as n from broker_ledger where kind = 'reversal'`)).toEqual([{ n: 1 }]);
  });

  it('Review Focus 1: a payment whose transaction fails after it notified leaves no payment, notification or outbox row', async () => {
    const before = await sql(`select (select count(*) from notifications)::int as n, (select count(*) from notification_outbox)::int as o`);
    await expect(
      withTenant(p.t.db, T, async (tx) => {
        const user = await loadAuthedUser(tx, { userId: U.priya, tenantId: T, deviceId: '' });
        await recordPayment(tx, { user: user!, now: p.clock.now() }, broker(p.api), { ...neft(), mode: 'neft' });
        expect((await tx.execute(`select count(*)::int as n from notifications`)).rows).toEqual([{ n: before[0].n + 2 }]);
        throw new Error('fails after notifyPayment');
      }),
    ).rejects.toThrow('fails after notifyPayment');
    expect(await sql(`select count(*)::int as n from broker_ledger where kind = 'payment'`)).toEqual([{ n: 0 }]);
    expect(await sql(`select (select count(*) from notifications)::int as n, (select count(*) from notification_outbox)::int as o`)).toEqual(before);
  });
});
