import { type Notification, type Order, type Truck, SAMPLE_WORLD } from '@tonnage/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestApps } from './helpers.ts';
import { canvasOrder, createMasters, type Masters } from './support/masters.ts';
import { normaliseIds } from './support/normalise.ts';
import { buildParity, type Parity, type Person, type Side } from './support/parity.ts';

afterEach(closeTestApps);

/** B4 Task 3: the rows every order and dispatch write leaves, per person, equal the mock's. */

const PEOPLE: Person[] = ['rahul', 'pooja', 'anil', 'kavya', 'rohit', 'sameer', 'manav'];
const U = SAMPLE_WORLD.ids.users;

let p: Parity;
const masters = new Map<Side, Masters>();
const orders = new Map<Side, Order>();
const alpTruck = new Map<Side, Truck>();
const brmTruck = new Map<Side, Truck>();
const m = (s: Side) => masters.get(s)!;
const o = (s: Side) => orders.get(s)!;
const alp = (s: Side) => o(s).subOrders[0]!;
const brm = (s: Side) => o(s).subOrders[1]!;

const ev = { atGate: uuidv7(), tare: uuidv7(), gross: uuidv7(), refused: uuidv7() };
const at = () => new Date(p.clock.now()).toISOString();

const sync = (s: Side, as: Person, deviceId: string, events: object[]) =>
  s.call('POST', '/v1/weighments/sync', { as, body: { deviceId, events } });

const truckBody = (s: Side, sub: Order['subOrders'][number], vehicleNo: string) => ({
  vehicleNo,
  transporterId: m(s).transporter.id,
  driverName: 'Mahesh',
  driverPhone: '9425210877',
  lrNo: '',
  plan: [{ orderLineId: sub.lines[0]!.id, plannedKg: 10_000 }],
});

async function rowsOf(s: Side, who: Person): Promise<Pick<Notification, 'kind' | 'data' | 'deepLink'>[]> {
  const res = await s.call('GET', '/v1/notifications', { as: who });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { items: Notification[] }).items.map((n) => ({ kind: n.kind, data: n.data, deepLink: n.deepLink }));
}

/** Everyone's rows, one id map per side, so ids that recur across people still line up. */
async function everyone(s: Side): Promise<unknown> {
  const seen = new Map<string, string>();
  const out: Record<string, unknown> = {};
  for (const who of PEOPLE) out[who] = normaliseIds(await rowsOf(s, who), seen);
  return out;
}

const counts = async (orderId?: string) => {
  const q = (sql: string) => p.t.ownerDb.$client.query(sql, orderId ? [orderId] : []);
  const where = orderId ? 'where order_id = $1' : '';
  const n = (await q(`select count(*)::int as n from notifications ${where}`)).rows[0].n as number;
  const unsent = (await q(`select count(*)::int as n from notification_outbox ${where ? `${where} and` : 'where'} status <> 'sent'`)).rows[0]
    .n as number;
  return { n, unsent };
};

beforeEach(async () => {
  p = await buildParity();
  masters.clear();
  orders.clear();
  alpTruck.clear();
  brmTruck.clear();
  for (const side of [p.mock, p.api]) masters.set(side, await createMasters(side));
  for (const side of [p.mock, p.api]) {
    const res = await side.call('POST', '/v1/orders', { body: canvasOrder(m(side)) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    orders.set(side, res.body as Order);
  }
});

async function assignBoth(): Promise<void> {
  for (const side of [p.mock, p.api]) {
    p.clock.advance(1_000);
    const a = await side.call('POST', `/v1/sub-orders/${alp(side).id}/trucks`, { body: truckBody(side, alp(side), 'CG 04 MK 2291') });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    alpTruck.set(side, a.body as Truck);
    const k = await side.call('POST', `/v1/sub-orders/${brm(side).id}/trucks`, { body: truckBody(side, brm(side), 'CG 07 AB 1100') });
    expect(k.status, JSON.stringify(k.body)).toBe(201);
    brmTruck.set(side, k.body as Truck);
  }
}

/** Arrived, tare, then product weights 2,000 kg over the first line's order (over tolerance). */
async function weighBoth(): Promise<void> {
  for (const side of [p.mock, p.api]) {
    const t = alpTruck.get(side)!;
    const sub = alp(side);
    const over = sub.lines[0]!.orderedKg + 2_000;
    const base = { truckId: t.id, capturedAtDevice: at() };
    const res = await sync(side, 'rohit', 'device-rohit-0001', [
      { ...base, eventId: ev.atGate, deviceSeq: 1, type: 'AT_GATE' },
      { ...base, eventId: ev.tare, deviceSeq: 2, type: 'TARE', tareKg: 12_000 },
      { ...base, eventId: ev.gross, deviceSeq: 3, type: 'GROSS', grossKg: 12_000 + over, allocations: [{ orderLineId: sub.lines[0]!.id, netKg: over }] },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as { results: { status: string }[] }).results.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted']);
  }
}

async function approve(side: Side): Promise<{ status: number; body: unknown }> {
  const t = alpTruck.get(side)!;
  const cur = await side.call('GET', `/v1/trucks/${t.id}`);
  return side.call('POST', `/v1/trucks/${t.id}/approve`, { as: 'pooja', body: { version: (cur.body as Truck).version } });
}

describe('notifications for order and dispatch writes equal the mock (B4 Task 3)', () => {
  it('order, assign, arrived, tare, weighed, approve over tolerance, short close, a refused tare', async () => {
    await assignBoth();
    p.clock.advance(60_000);
    await weighBoth();
    p.clock.advance(60_000);
    for (const side of [p.mock, p.api]) expect((await approve(side)).status).toBe(200);
    p.clock.advance(60_000);
    for (const side of [p.mock, p.api]) {
      const sub = brm(side);
      // City staff close it, so the order's creator (the owner) is told.
      const res = await side.call('POST', `/v1/sub-orders/${sub.id}/short-close`, {
        as: 'pooja',
        body: { reason: 'Customer stopped lifting', note: '', cancelOpenTrucks: true, version: sub.version },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    p.clock.advance(60_000);
    for (const side of [p.mock, p.api]) {
      const t = brmTruck.get(side)!;
      const res = await sync(side, 'sameer', 'device-sameer-0001', [
        { eventId: ev.refused, truckId: t.id, deviceSeq: 1, capturedAtDevice: at(), type: 'TARE', tareKg: 11_000 },
      ]);
      expect((res.body as { results: { status: string }[] }).results[0]!.status).toBe('rejected');
    }

    const api = await everyone(p.api);
    expect(api).toEqual(await everyone(p.mock));
    // The flow reached every kind it is meant to, so the comparison is not vacuous.
    const kinds = new Set(Object.values(api as Record<string, { kind: string }[]>).flat().map((r) => r.kind));
    expect([...kinds].sort()).toEqual(
      ['order.created', 'order.over_tolerance', 'order.short_closed', 'rejection.created', 'truck.arrived', 'truck.assigned', 'truck.dispatched', 'truck.weighed'].sort(),
    );
    // Pushes wait in the outbox for the worker (Task 8); none is sent here.
    const { rows } = await p.t.ownerDb.$client.query(`select status, count(*)::int as n from notification_outbox group by status`);
    expect(rows).toEqual([{ status: 'pending', n: expect.any(Number) }]);
  });

  it('Review Focus 1: an approval answered 409 adds no row and no outbox row', async () => {
    await assignBoth();
    await weighBoth();
    expect((await approve(p.api)).status).toBe(200);
    const before = await counts();
    const t = alpTruck.get(p.api)!;
    const cur = await p.api.call('GET', `/v1/trucks/${t.id}`);
    const again = await p.api.call('POST', `/v1/trucks/${t.id}/approve`, { as: 'pooja', body: { version: (cur.body as Truck).version } });
    expect(again.status).toBe(409);
    expect((again.body as { code: string }).code).toBe('NOT_AWAITING_APPROVAL');
    expect(await counts()).toEqual(before);
  });

  it('Review Focus 1: a GROSS refused as TRUCK_CANCELLED adds exactly one rejection.created row, for the owner', async () => {
    await assignBoth();
    const t = brmTruck.get(p.api)!;
    const cancel = await p.api.call('POST', `/v1/trucks/${t.id}/cancel`, { body: { reason: 'Vehicle did not arrive', note: '', version: t.version } });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    const before = await p.t.ownerDb.$client.query(`select count(*)::int as n from notifications`);
    const res = await sync(p.api, 'sameer', 'device-sameer-0001', [
      {
        eventId: uuidv7(),
        truckId: t.id,
        deviceSeq: 1,
        capturedAtDevice: at(),
        type: 'GROSS',
        grossKg: 20_000,
        allocations: [{ orderLineId: brm(p.api).lines[0]!.id, netKg: 8_000 }],
      },
    ]);
    expect((res.body as { results: { status: string; code?: string }[] }).results[0]).toMatchObject({ status: 'rejected', code: 'TRUCK_CANCELLED' });
    const after = await p.t.ownerDb.$client.query(`select user_id, kind from notifications order by created_at desc, id desc`);
    expect(after.rows.length - before.rows[0].n).toBe(1);
    expect(after.rows[0]).toEqual({ user_id: U.rahul, kind: 'rejection.created' });
  });

  it('hard delete leaves no notification and no unsent outbox row for the order', async () => {
    await assignBoth();
    const id = o(p.api).id;
    expect((await counts(id)).n).toBeGreaterThan(0);
    expect((await counts(id)).unsent).toBeGreaterThan(0);
    const res = await p.api.call('DELETE', `/v1/orders/${id}`, { body: { confirmNumber: o(p.api).number } });
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(await counts(id)).toEqual({ n: 0, unsent: 0 });
  });
});
