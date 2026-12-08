import { type Order, REPORT_KINDS, type Truck, istDateOf } from '@tonnage/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestApps } from './helpers.ts';
import { canvasOrder, createMasters, type Masters } from './support/masters.ts';
import { normaliseIds } from './support/normalise.ts';
import { buildParity, type Parity, type Res, type Side } from './support/parity.ts';

afterEach(closeTestApps);

/** B4 Task 7: the seven reports from SQL facts and the shared aggregators equal the mock's (Ruling 10). */

const MINUTE = 60_000;
/** An instant at hh:mm IST on a day of October or November 2026. */
const ist = (month: 10 | 11, day: number, hh: number, mm: number) => Date.UTC(2026, month - 1, day, hh, mm) - 330 * MINUTE;
const TARE = 12_000;

let p: Parity;
const masters = new Map<Side, Masters>();
const orders = new Map<Side, Order>();
const truckA = new Map<Side, string>();
const m = (s: Side) => masters.get(s)!;
const o = (s: Side) => orders.get(s)!;

function expectSame([mock, api]: [Res, Res]): void {
  expect(api.status, JSON.stringify(api.body)).toBe(mock.status);
  expect(normaliseIds(api.body)).toEqual(normaliseIds(mock.body));
}
const to = (at: number) => p.clock.advance(at - p.clock.now());

async function dispatch(sub: (s: Side) => Order['subOrders'][number], lineAt: number, kg: number, vehicleNo: string): Promise<Map<Side, string>> {
  const ids = new Map<Side, string>();
  for (const side of [p.mock, p.api]) {
    const line = sub(side).lines[lineAt]!;
    ids.set(
      side,
      await side.addTruck({
        subOrderId: sub(side).id,
        state: 'dispatched',
        vehicleNo,
        tareKg: TARE,
        plan: [{ orderLineId: line.id, plannedKg: kg + 500 }],
        allocations: [{ orderLineId: line.id, netKg: kg }],
      }),
    );
  }
  return ids;
}

beforeEach(async () => {
  p = await buildParity(ist(10, 30, 10, 0));
  masters.clear();
  orders.clear();
  truckA.clear();
  for (const side of [p.mock, p.api]) masters.set(side, await createMasters(side));
  for (const side of [p.mock, p.api]) {
    const res = await side.call('POST', '/v1/orders', { body: canvasOrder(m(side)) });
    expect(res.status).toBe(201);
    orders.set(side, res.body as Order);
  }
  const alp = (s: Side) => o(s).subOrders[0]!;
  const brm = (s: Side) => o(s).subOrders[1]!;
  // Either side of IST midnight on 31 October, on two companies.
  to(ist(10, 31, 23, 50));
  for (const [side, id] of await dispatch(alp, 0, 14_000, 'CG 04 MK 2291')) truckA.set(side, id);
  to(ist(11, 1, 0, 10));
  await dispatch(brm, 0, 9_000, 'CG 07 AB 1100');
  to(ist(11, 1, 0, 20));
  await dispatch(alp, 1, 9_000, 'CG 04 MK 3300');
  // In November: a correction of the October truck, a short close, a payment with TDS.
  to(ist(11, 2, 10, 0));
  for (const side of [p.mock, p.api]) {
    const id = truckA.get(side)!;
    const truck = (await side.call('GET', `/v1/trucks/${id}`)).body as Truck;
    const line = o(side).subOrders[0]!.lines[0]!;
    const res = await side.call('POST', `/v1/trucks/${id}/correct-weight`, {
      body: { reason: 'Weighbridge recalibrated', tareKg: TARE, grossKg: TARE + 13_500, allocations: [{ orderLineId: line.id, netKg: 13_500 }], version: truck.version },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const sub = ((await side.call('GET', `/v1/orders/${o(side).id}`)).body as Order).subOrders[1]!;
    const closed = await side.call('POST', `/v1/sub-orders/${sub.id}/short-close`, {
      body: { reason: 'Customer stopped lifting', note: '', cancelOpenTrucks: false, version: sub.version },
    });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    const paid = await side.call('POST', `/v1/brokers/${m(side).broker.id}/payments`, {
      body: { paidRupees: 20_000, tdsRupees: 500, mode: 'neft', utr: 'UTR223614', paidOn: istDateOf(p.clock.now()) },
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  }
  p.clock.advance(60 * MINUTE);
});

describe('reports equal the mock (B4 Task 7)', () => {
  it.each(REPORT_KINDS.map((kind) => ({ kind })))('$kind, for October and for November', async ({ kind }) => {
    for (const [from, until] of [
      ['2026-10-01', '2026-10-31'],
      ['2026-11-01', '2026-11-02'],
    ]) {
      const res = await p.both('GET', () => `/v1/reports/${kind}?from=${from}&to=${until}`);
      expect(res[1].status, JSON.stringify(res[1].body)).toBe(200);
      expectSame(res);
    }
  });

  it('a truck captured 23:50 IST on 31 October is in October', async () => {
    const res = await p.api.call('GET', '/v1/reports/dispatch-register?from=2026-10-01&to=2026-10-31');
    expect(JSON.stringify(res.body)).toContain('CG 04 MK 2291');
    expect(JSON.stringify(res.body)).not.toContain('CG 04 MK 3300');
  });

  it('pending orders ignores the range; filters are passed through', async () => {
    expectSame(await p.both('GET', () => '/v1/reports/pending-orders?from=2025-01-01&to=2025-01-02'));
    expectSame(await p.both('GET', (s) => `/v1/reports/dispatch-register?from=2026-10-01&to=2026-11-02&companyId=${o(s).subOrders[0]!.companyId}`));
  });

  it('refusals: an unknown kind 404, a plant head 403, bad ranges 422', async () => {
    expectSame(await p.both('GET', () => '/v1/reports/nonsense?from=2026-11-01&to=2026-11-02'));
    expectSame(await p.both('GET', () => '/v1/reports/unit-sales?from=2026-11-01&to=2026-11-02', () => ({ as: 'kavya' })));
    for (const q of ['from=2026-11-02&to=2026-11-01', 'from=2026-11-01&to=2026-11-05', 'from=2025-10-01&to=2026-11-02']) {
      const res = await p.both('GET', () => `/v1/reports/unit-sales?${q}`);
      expect(res[1].status).toBe(422);
      expectSame(res);
    }
  });

  it('5,001 truck lines: 5,000 rows and truncated', async () => {
    const id = truckA.get(p.api)!;
    await p.t.ownerDb.$client.query(
      `with ids as (select gen_random_uuid() as id from generate_series(1, 5000)),
            ins as (
              insert into trucks
              select (jsonb_populate_record(null::trucks, to_jsonb(t) || jsonb_build_object('id', ids.id, 'loading_slip_no', null))).*
                from trucks t, ids where t.id = $1)
       insert into truck_allocations
       select (jsonb_populate_record(null::truck_allocations, to_jsonb(a) || jsonb_build_object('truck_id', ids.id))).*
         from truck_allocations a, ids where a.truck_id = $1`,
      [id],
    );
    const res = await p.api.call('GET', '/v1/reports/dispatch-register?from=2026-10-01&to=2026-10-31');
    expect(res.status).toBe(200);
    const body = res.body as { truncated: boolean; rows: unknown[] };
    expect(body.truncated).toBe(true);
    expect(body.rows).toHaveLength(5_000);
  });
});
