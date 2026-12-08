import { type BrokerLedger, type Order, type Truck, istDateOf } from '@tonnage/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestApps } from './helpers.ts';
import { canvasOrder, createMasters, type Masters } from './support/masters.ts';
import { normaliseIds } from './support/normalise.ts';
import { buildParity, type Parity, type Res, type Side } from './support/parity.ts';

afterEach(closeTestApps);

/** B4 Task 5: dues, a broker's ledger and statement equal the mock's (Ruling 11). */

const DAY = 24 * 60 * 60_000;
const TARE = 12_000;

let p: Parity;
const masters = new Map<Side, Masters>();
const orders = new Map<Side, Order>();
const trucksOf = new Map<Side, string[]>();
const m = (s: Side) => masters.get(s)!;
const o = (s: Side) => orders.get(s)!;
const alp = (s: Side) => o(s).subOrders[0]!;
const broker = (s: Side) => m(s).broker.id;

function expectSame([mock, api]: [Res, Res]): void {
  expect(api.status, JSON.stringify(api.body)).toBe(mock.status);
  expect(normaliseIds(api.body)).toEqual(normaliseIds(mock.body));
}

beforeEach(async () => {
  p = await buildParity();
  masters.clear();
  orders.clear();
  trucksOf.clear();
  for (const side of [p.mock, p.api]) masters.set(side, await createMasters(side));
  for (const side of [p.mock, p.api]) {
    const res = await side.call('POST', '/v1/orders', { body: canvasOrder(m(side)) });
    expect(res.status).toBe(201);
    orders.set(side, res.body as Order);
  }
  // Two dispatched trucks a day apart, then (two days later) a correction of the first.
  for (const [i, kg] of [14_000, 9_000].entries()) {
    p.clock.advance(DAY);
    for (const side of [p.mock, p.api]) {
      const line = alp(side).lines[i]!;
      const id = await side.addTruck({
        subOrderId: alp(side).id,
        state: 'dispatched',
        vehicleNo: `CG 04 MK 22${i}1`,
        tareKg: TARE,
        plan: [{ orderLineId: line.id, plannedKg: kg }],
        allocations: [{ orderLineId: line.id, netKg: kg }],
      });
      trucksOf.set(side, [...(trucksOf.get(side) ?? []), id]);
    }
  }
  p.clock.advance(2 * DAY);
  for (const side of [p.mock, p.api]) {
    const id = trucksOf.get(side)![0]!;
    const truck = (await side.call('GET', `/v1/trucks/${id}`)).body as Truck;
    const line = alp(side).lines[0]!;
    const res = await side.call('POST', `/v1/trucks/${id}/correct-weight`, {
      body: {
        reason: 'Weighbridge recalibrated',
        tareKg: TARE,
        grossKg: TARE + 13_500,
        allocations: [{ orderLineId: line.id, netKg: 13_500 }],
        version: truck.version,
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }
});

describe('ledger reads equal the mock (B4 Task 5)', () => {
  it('the ledger in pages of 2, every view, with its summary', async () => {
    for (const view of ['all', 'earnings', 'payments']) {
      const first = await p.both('GET', (s) => `/v1/brokers/${broker(s)}/ledger?view=${view}&limit=2`);
      expectSame(first);
      const next = (r: Res) => (r.body as BrokerLedger).nextBefore;
      if (view === 'all') {
        expect((first[1].body as BrokerLedger).items).toHaveLength(2);
        expect(next(first[1])).not.toBeNull();
        expect((first[1].body as BrokerLedger).summary.dueRupees).toBeGreaterThan(0);
      }
      let pages = first;
      while (next(pages[0]) !== null) {
        const [mb, ab] = [next(pages[0])!, next(pages[1])!];
        pages = await p.both('GET', (s) => `/v1/brokers/${broker(s)}/ledger?view=${view}&limit=2&before=${encodeURIComponent(s.name === 'mock' ? mb : ab)}`);
        expectSame(pages);
      }
      expect(next(pages[1])).toBeNull();
    }
  });

  it('dues', async () => {
    expectSame(await p.both('GET', () => '/v1/brokers/dues'));
  });

  it('the statement from the 1st of the month to today', async () => {
    const today = istDateOf(p.clock.now());
    const from = `${today.slice(0, 8)}01`;
    const res = await p.both('GET', (s) => `/v1/brokers/${broker(s)}/statement?from=${from}&to=${today}`);
    expectSame(res);
    expect((res[1].body as { items: unknown[] }).items).toHaveLength(4);
  });

  it('a customer, or no such broker, is 404; a bad cursor or range is 422 on the mock’s fields', async () => {
    expectSame(await p.both('GET', (s) => `/v1/brokers/${m(s).sunrise.id}/ledger`));
    expectSame(await p.both('GET', () => '/v1/brokers/019a4c00-0000-7000-8000-0000000000ff/statement?from=2026-11-01&to=2026-11-02'));
    expectSame(await p.both('GET', (s) => `/v1/brokers/${broker(s)}/ledger?before=nonsense`));
    const today = istDateOf(p.clock.now());
    const tomorrow = istDateOf(p.clock.now() + DAY);
    const long = istDateOf(p.clock.now() - 367 * DAY);
    for (const [from, to] of [
      [today, '2026-11-01'],
      ['2026-11-01', tomorrow],
      [long, today],
    ]) {
      const res = await p.both('GET', (s) => `/v1/brokers/${broker(s)}/statement?from=${from}&to=${to}`);
      expect(res[1].status).toBe(422);
      expectSame(res);
    }
  });

  it('plant roles are 403', async () => {
    expectSame(await p.both('GET', () => '/v1/brokers/dues', () => ({ as: 'kavya' })));
    expectSame(await p.both('GET', (s) => `/v1/brokers/${broker(s)}/ledger`, () => ({ as: 'rohit' })));
  });
});
