/**
 * Notifications, flow by flow (TON-57 check). One order goes through the whole business flow
 * against the in-process mock, with every person signed in on their own phone and registered for
 * push. After each step the test compares, person by person, which notification kinds they got as
 * a list row and which reached their phone as a push, against the table agreed with the client.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type NotificationKind,
  type PushMessage,
  SAMPLE_MASTERS,
  istDateOf,
  notificationPageSchema,
  orderSchema,
  truckSchema,
} from '@tonnage/shared';
import { createFakeClock, createMockApi } from '@tonnage/mock-api';
import { COMPANY, DAY, MINUTE, PEOPLE, type ContractTarget, call, expectOk, newKey, signIn } from './harness.ts';
import { createOrder } from './suites/orders.contract.ts';
import { approveCall, phone, sync, synced } from './suites/sync.contract.ts';

type Who = keyof typeof PEOPLE;
const CAST: Who[] = ['rahul', 'pooja', 'anil', 'kavya', 'rohit', 'sameer'];
const tick = () => new Promise((r) => setTimeout(r, 0));

/** What one person got from one step: kinds as list rows, and kinds pushed to their phone. */
type Got = { rows: NotificationKind[]; pushed: NotificationKind[] };

describe('notifications, flow by flow (every person, rows and pushes)', () => {
  const clock = createFakeClock(Date.UTC(2026, 10, 3, 4, 30)); // Tue 3 Nov, 10:00 IST
  let t: ContractTarget;
  const pushes: PushMessage[] = [];
  const tokens = {} as Record<Who, string>;
  const seen = new Set<string>();

  beforeAll(async () => {
    const m = await createMockApi({ clock });
    m.controls.onPush((p) => pushes.push(p));
    t = { transport: m.transport, reset: m.controls.reset, clock, fixtures: m.fixtures, capabilities: { concurrency: false, notifications: true } };
    await signInAll();
  });
  afterAll(() => pushes.splice(0));

  /** Each person on their own phone, with that phone registered for push. */
  async function signInAll() {
    for (const who of CAST) {
      const deviceId = `019a4c00-00ff-7000-8000-${(CAST.indexOf(who) + 1).toString().padStart(12, '0')}`;
      tokens[who] = (await signIn(t, PEOPLE[who].mobile, deviceId)).accessToken;
      const reg = await call(t, 'POST', '/v1/notifications/push-token', { token: tokens[who], body: { deviceId, token: `push:${who}` } });
      expect(reg.status).toBe(200);
    }
  }

  /** Runs one step and returns, per person, the new rows and the alerts pushed to their phone. */
  async function step(run: () => Promise<unknown>): Promise<Record<Who, Got>> {
    pushes.splice(0);
    await run();
    await tick();
    const out = {} as Record<Who, Got>;
    for (const who of CAST) {
      const page = expectOk(await call(t, 'GET', '/v1/notifications', { token: tokens[who] }), notificationPageSchema);
      const fresh = page.items.filter((n) => !seen.has(n.id));
      fresh.forEach((n) => seen.add(n.id));
      out[who] = {
        rows: fresh.map((n) => n.kind).sort(),
        pushed: pushes
          .filter((p) => p.token === `push:${who}` && p.message.type === 'alert')
          .map((p) => (p.message.type === 'alert' ? p.message.notification.kind : ('sync' as never)))
          .sort(),
      };
    }
    return out;
  }

  /** Expected for everyone: alert = row + push; row = row only; anyone not named gets nothing. */
  function expectTold(got: Record<Who, Got>, alert: Partial<Record<Who, NotificationKind[]>>, rowOnly: Partial<Record<Who, NotificationKind[]>> = {}) {
    for (const who of CAST) {
      const a = alert[who] ?? [];
      const r = rowOnly[who] ?? [];
      expect({ who, ...got[who] }).toEqual({ who, rows: [...a, ...r].sort(), pushed: [...a].sort() });
    }
  }

  const sid = <S extends { companyId: string }>(o: { subOrders: S[] }, company: string): S => o.subOrders.find((s) => s.companyId === company)!;
  let order: ReturnType<typeof orderSchema.parse>;
  let truckId = '';
  const rohit = () => phone(truckId, () => clock.now());
  let ph: ReturnType<typeof phone>;

  it('1. Pooja creates an order (ALP Birchwood + BRM Ashwood): owner and the Birchwood plant head', async () => {
    const got = await step(async () => {
      order = expectOk(await createOrder(t, tokens.pooja), orderSchema, 201);
    });
    expectTold(got, { rahul: ['order.created'], kavya: ['order.created'] });
  });

  it('2. Pooja assigns a truck at Birchwood: Rohit (and his tasks refresh) and Kavya', async () => {
    const a = sid(order, COMPANY.ALP);
    const got = await step(async () => {
      const truck = expectOk(
        await call(t, 'POST', `/v1/sub-orders/${a.id}/trucks`, {
          token: tokens.pooja,
          idempotencyKey: newKey(),
          body: { vehicleNo: 'CG 04 MK 2291', transporterId: null, driverName: 'Ramesh', driverPhone: '91000 00099', lrNo: null, plan: [{ orderLineId: a.lines[0]!.id, plannedKg: 24_000 }] },
        }),
        truckSchema,
        201,
      );
      truckId = truck.id;
      ph = rohit();
    });
    expectTold(got, { rohit: ['truck.assigned'], kavya: ['truck.assigned'] });
    expect(pushes.some((p) => p.token === 'push:rohit' && p.message.type === 'sync')).toBe(true);
  });

  it('3. Rohit marks it arrived: Kavya is alerted; owner and city staff get a quiet row', async () => {
    const got = await step(() => synced(sync(t, tokens.rohit, [ph.atGate()], { deviceId: '019a4c00-00ff-7000-8000-000000000005' })));
    expectTold(got, { kavya: ['truck.arrived'] }, { rahul: ['truck.arrived'], pooja: ['truck.arrived'], anil: ['truck.arrived'] });
  });

  it('4. Rohit weighs the tare: nobody is told', async () => {
    const got = await step(() => synced(sync(t, tokens.rohit, [ph.tare(12_000)], { deviceId: '019a4c00-00ff-7000-8000-000000000005' })));
    expectTold(got, {});
  });

  it('5. Rohit saves the weights (2 MT over the line): the approvers, owner and city staff', async () => {
    const lineId = sid(order, COMPANY.ALP).lines[0]!.id;
    const got = await step(() =>
      synced(sync(t, tokens.rohit, [ph.gross(12_000 + 26_000, [{ orderLineId: lineId, netKg: 26_000 }])], { deviceId: '019a4c00-00ff-7000-8000-000000000005' })),
    );
    expectTold(got, { rahul: ['truck.weighed'], pooja: ['truck.weighed'], anil: ['truck.weighed'] });
  });

  it('6. Anil approves: dispatched to owner, Pooja, Kavya, Rohit; over-loaded to owner and Pooja (the creator)', async () => {
    const got = await step(async () => {
      const now = expectOk(await call(t, 'GET', `/v1/trucks/${truckId}`, { token: tokens.anil }), truckSchema);
      expect((await approveCall(t, tokens.anil, now)).status).toBe(200);
    });
    expectTold(got, {
      rahul: ['order.over_tolerance', 'truck.dispatched'],
      pooja: ['order.over_tolerance', 'truck.dispatched'],
      kavya: ['truck.dispatched'],
      rohit: ['truck.dispatched'],
    });
  });

  it('7. A weight from Sameer’s phone on a truck cancelled meanwhile: the owner (Needs attention)', async () => {
    const b = sid(order, COMPANY.BRM);
    let other = '';
    const assigned = await step(async () => {
      other = expectOk(
        await call(t, 'POST', `/v1/sub-orders/${b.id}/trucks`, {
          token: tokens.pooja,
          idempotencyKey: newKey(),
          body: { vehicleNo: 'CG 07 BR 8810', transporterId: null, driverName: 'Rakesh', driverPhone: '91000 00098', lrNo: null, plan: [{ orderLineId: b.lines[0]!.id, plannedKg: 10_000 }] },
        }),
        truckSchema,
        201,
      ).id;
    });
    expectTold(assigned, { sameer: ['truck.assigned'] }); // Ashwood has no plant head
    const cancelled = await step(async () => {
      const v = expectOk(await call(t, 'GET', `/v1/trucks/${other}`, { token: tokens.pooja }), truckSchema).version;
      expect((await call(t, 'POST', `/v1/trucks/${other}/cancel`, { token: tokens.pooja, idempotencyKey: newKey(), body: { reason: 'Wrong vehicle', note: '', version: v } })).status).toBe(200);
    });
    expectTold(cancelled, {});
    const refused = await step(() => synced(sync(t, tokens.sameer, [phone(other, () => clock.now()).tare(11_000)], { deviceId: '019a4c00-00ff-7000-8000-000000000006' })));
    expectTold(refused, { rahul: ['rejection.created'] });
  });

  it('8. Anil records a payment to R.K. Mehra: owner and Pooja (money roles), never plant roles', async () => {
    const got = await step(async () => {
      const res = await call(t, 'POST', `/v1/brokers/${SAMPLE_MASTERS.ids.parties.rkMehra}/payments`, {
        token: tokens.anil,
        idempotencyKey: newKey(),
        body: { paidRupees: 1_000, tdsRupees: 0, mode: 'neft', utr: '223614', paidOn: istDateOf(clock.now()) },
      });
      expect(res.status).toBe(201);
    });
    expectTold(got, { rahul: ['broker.payment_recorded'], pooja: ['broker.payment_recorded'] });
  });

  it('9. Anil short closes the Birchwood part: owner, Pooja (the creator) and Kavya', async () => {
    const got = await step(async () => {
      const fresh = expectOk(await call(t, 'GET', `/v1/orders/${order.id}`, { token: tokens.anil }), orderSchema);
      const a = sid(fresh, COMPANY.ALP);
      const res = await call(t, 'POST', `/v1/sub-orders/${a.id}/short-close`, {
        token: tokens.anil,
        idempotencyKey: newKey(),
        body: { reason: 'Customer stopped lifting', note: '', cancelOpenTrucks: false, version: a.version },
      });
      expect(res.status).toBe(200);
    });
    expectTold(got, { rahul: ['order.short_closed'], pooja: ['order.short_closed'], kavya: ['order.short_closed'] });
  });

  it('10. Twelve days later at 09:00 IST (aged = more than 10 full days), the first request sends the digest: owner and city staff', async () => {
    // To 09:00 IST twelve days on; sessions expire meanwhile, so everyone signs in again.
    const IST = 330 * MINUTE;
    const startOfIstDay = Math.floor((clock.now() + IST) / DAY) * DAY - IST;
    clock.advance(startOfIstDay + 12 * DAY + 9 * 60 * MINUTE - clock.now());
    const got = await step(() => signInAll());
    expectTold(got, { rahul: ['orders.aged'], pooja: ['orders.aged'], anil: ['orders.aged'] });
  });
});
