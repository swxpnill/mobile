import { createFakeClock } from '@tonnage/mock-api';
import { type Order, SAMPLE_WORLD, type Truck, istDateOf } from '@tonnage/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seed } from '../src/db/seed.ts';
import type { Notifier, WhatsAppMessage } from '../src/notify/notifier.ts';
import { drainOutbox } from '../src/worker/drain.ts';
import { TEST_NOW, bearerFor, buildTestApp, closeTestApps, type TestApp } from './helpers.ts';
import { createMasters, brmOrder, type Masters } from './support/masters.ts';
import { apiSide, type Side } from './support/parity.ts';

afterEach(closeTestApps);

/** B4 Task 8: WhatsApp events, log-only (Ruling 9). */

const T = SAMPLE_WORLD.ids.tenant;
const U = SAMPLE_WORLD.ids.users;
const PANDEY = '+919826012345';
const BROKER = '+919827155012';

let t: TestApp;
let clock: ReturnType<typeof createFakeClock>;
let masters: Masters;
let order: Order;
let sent: WhatsAppMessage[];
const notifier: Notifier = {
  send: async (m) => {
    sent.push(m);
  },
};
const push = { send: async () => [] };

const as = async (userId: string): Promise<Side> => apiSide(t, ((h) => () => h)(await bearerFor(t, T, userId)));
const drain = () => drainOutbox(t.db, clock.now(), { push, notifier });

beforeEach(async () => {
  clock = createFakeClock(TEST_NOW);
  t = await buildTestApp({ clock });
  await t.reset();
  await seed(t.ownerDb, clock);
  sent = [];
  masters = await createMasters(await as(U.rahul));
  // A second number on Pandey's contact that no WhatsApp can take: skipped.
  await t.ownerDb.$client.query(
    `insert into contact_numbers (id, tenant_id, party_id, contact_id, position, number, label, whatsapp, created_at, updated_at)
     select $1, tenant_id, party_id, contact_id, 1, '+915123456789', 'Office', true, created_at, updated_at
       from contact_numbers where party_id = $2 limit 1`,
    [uuidv7(), masters.pandey.id],
  );
});

async function dispatchOne(): Promise<void> {
  const owner = await as(U.rahul);
  const res = await owner.call('POST', '/v1/orders', { body: brmOrder(masters) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  order = res.body as Order;
  const sub = order.subOrders[0]!;
  const line = sub.lines[0]!;
  const a = await owner.call('POST', `/v1/sub-orders/${sub.id}/trucks`, {
    body: { vehicleNo: 'CG 07 AB 1100', transporterId: masters.transporter.id, driverName: 'Mahesh', driverPhone: '9425210877', lrNo: '', plan: [{ orderLineId: line.id, plannedKg: 10_000 }] },
  });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  const truck = a.body as Truck;
  const ev = (type: string, seq: number, extra: object = {}) => ({ eventId: uuidv7(), truckId: truck.id, deviceSeq: seq, capturedAtDevice: new Date(clock.now()).toISOString(), type, ...extra });
  const s = await (await as(U.sameer)).call('POST', '/v1/weighments/sync', {
    body: {
      deviceId: 'device-sameer-0001',
      events: [ev('AT_GATE', 1), ev('TARE', 2, { tareKg: 12_000 }), ev('GROSS', 3, { grossKg: 22_000, allocations: [{ orderLineId: line.id, netKg: 10_000 }] })],
    },
  });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  const cur = (await owner.call('GET', `/v1/trucks/${truck.id}`)).body as Truck;
  const ok = await owner.call('POST', `/v1/trucks/${truck.id}/approve`, { body: { version: cur.version } });
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
}

describe('WhatsApp, log-only (B4 Task 8)', () => {
  it('order created and dispatched: the customer’s one WhatsApp number, no ₹; a bad number is skipped', async () => {
    await dispatchOne();
    await drain();
    expect(sent.map((m) => [m.to, m.template])).toEqual([
      [PANDEY, 'order_created'],
      [PANDEY, 'truck_dispatched'],
    ]);
    const dispatched = sent.find((m) => m.template === 'truck_dispatched')!;
    expect(dispatched.vars).toEqual({ orderNumber: order.number, vehicleNo: 'CG 07 AB 1100', netKg: 10_000, loadingSlip: expect.stringMatching(/^LS-BRM-/) });
    for (const m of sent) expect(Object.keys(m.vars).some((k) => /rupee|rate|price/i.test(k))).toBe(false);
    expect((await t.ownerDb.$client.query(`select distinct status from notification_outbox where channel = 'whatsapp'`)).rows).toEqual([{ status: 'sent' }]);
  });

  it('a short close that closes the order tells the customer', async () => {
    await dispatchOne();
    const sub = ((await (await as(U.rahul)).call('GET', `/v1/orders/${order.id}`)).body as Order).subOrders[0]!;
    const res = await (await as(U.rahul)).call('POST', `/v1/sub-orders/${sub.id}/short-close`, {
      body: { reason: 'Customer stopped lifting', note: '', cancelOpenTrucks: false, version: sub.version },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await drain();
    expect(sent.filter((m) => m.template === 'order_closed')).toEqual([
      { to: PANDEY, template: 'order_closed', vars: { orderNumber: order.number, status: 'short_closed' } },
    ]);
  });

  it('a payment goes to the broker only', async () => {
    const res = await (await as(U.rahul)).call('POST', `/v1/brokers/${masters.broker.id}/payments`, {
      body: { paidRupees: 20_000, tdsRupees: 0, mode: 'upi', utr: 'UPI99887766', paidOn: istDateOf(clock.now()) },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await drain();
    expect(sent).toEqual([{ to: BROKER, template: 'broker_payment', vars: { paidRupees: 20_000, mode: 'upi', utr: 'UPI99887766' } }]);
  });
});
