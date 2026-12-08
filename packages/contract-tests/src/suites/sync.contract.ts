import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type Order,
  type Truck,
  type SyncEvent,
  type TransportResponse,
  doneTodaySchema,
  orderSchema,
  rejectionSchema,
  syncResponseSchema,
  tasksPageSchema,
  truckSchema,
} from '@tonnage/shared';
import { z } from 'zod';
import {
  COMPANY,
  DAY,
  DEVICE_A,
  DEVICE_B,
  MINUTE,
  PEOPLE,
  type ContractTarget,
  type TargetFactory,
  call,
  expectError,
  expectOk,
  moneyKeysIn,
  newKey,
  tokenFor,
  useTarget,
} from '../harness.ts';
import { editBody } from './order-lifecycle.contract.ts';
import { CANVAS_ORDER, createOrder } from './orders.contract.ts';

let eventSeq = 0;
/** A fresh, well-formed event id. */
function eventId(): string {
  eventSeq += 1;
  return `019a4c00-00ee-7000-8000-${eventSeq.toString(16).padStart(12, '0')}`;
}

type Alloc = { orderLineId: string; netKg: number };

/** A phone's events for one truck; `at` is the phone's own clock. */
export function phone(truckId: string, at: () => number) {
  let seq = 0;
  const base = () => ({ eventId: eventId(), truckId, deviceSeq: seq++, capturedAtDevice: new Date(at()).toISOString() });
  return {
    atGate: (): SyncEvent => ({ ...base(), type: 'AT_GATE' }),
    tare: (tareKg: number): SyncEvent => ({ ...base(), type: 'TARE', tareKg }),
    gross: (grossKg: number, allocations: Alloc[]): SyncEvent => ({ ...base(), type: 'GROSS', grossKg, allocations }),
  };
}

/** `POST /v1/weighments/sync`, optionally with the phone's clock in `X-Device-Time`. */
export function sync(
  t: ContractTarget,
  token: string,
  events: SyncEvent[],
  opts: { deviceId?: string; deviceTime?: number; key?: string } = {},
): Promise<TransportResponse> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    'idempotency-key': opts.key ?? newKey(),
    'content-type': 'application/json',
  };
  if (opts.deviceTime !== undefined) headers['x-device-time'] = new Date(opts.deviceTime).toISOString();
  return t.transport.request({
    method: 'POST',
    path: '/v1/weighments/sync',
    headers,
    body: { deviceId: opts.deviceId ?? DEVICE_A, events },
  });
}

export const synced = async (res: Promise<TransportResponse>) => expectOk(await res, syncResponseSchema).results;

/** A phone that only marks arrivals, so tests' own phones keep their device and sequence. */
const ARRIVAL_DEVICE = '019a4c00-00ff-7000-8000-0000000000ac';

/**
 * TON-57: a truck is marked arrived (`AT_GATE`) before its tare. Tests that weigh a truck call
 * this first; the owner can weigh at every plant, so one call fits any truck.
 */
export async function arrive(t: ContractTarget, ...truckIds: string[]): Promise<void> {
  const owner = await tokenFor(t, PEOPLE.rahul);
  const events = truckIds.map((id) => phone(id, () => t.clock.now()).atGate());
  const results = await synced(sync(t, owner, events, { deviceId: ARRIVAL_DEVICE }));
  expect(results.every((r) => r.status === 'accepted')).toBe(true);
}

/** `POST /v1/trucks/:id/approve` at the truck's current version unless one is given. */
export async function approveCall(t: ContractTarget, token: string, truck: Pick<Truck, 'id' | 'version'>, key: string | null = newKey()) {
  return call(t, 'POST', `/v1/trucks/${truck.id}/approve`, {
    token,
    ...(key === null ? {} : { idempotencyKey: key }),
    body: { version: truck.version },
  });
}

/** Approves the weighed truck as the owner (or `token`) and returns it dispatched. */
export async function approve(t: ContractTarget, truckId: string, token?: string): Promise<Truck> {
  const who = token ?? (await tokenFor(t, PEOPLE.rahul));
  const owner = await tokenFor(t, PEOPLE.rahul);
  const now = await getTruck(t, owner, truckId);
  return expectOk(await approveCall(t, who, now), truckSchema);
}

const assignBody = (lineId: string, kg: number, vehicleNo = 'CG 04 MK 2291') => ({
  vehicleNo,
  transporterId: null,
  driverName: 'Ramesh',
  driverPhone: '91000 00099',
  lrNo: null,
  plan: [{ orderLineId: lineId, plannedKg: kg }],
});

export async function assign(t: ContractTarget, token: string, subId: string, lineId: string, kg: number, vehicleNo?: string) {
  const res = await call(t, 'POST', `/v1/sub-orders/${subId}/trucks`, {
    token,
    idempotencyKey: newKey(),
    body: assignBody(lineId, kg, vehicleNo),
  });
  return expectOk(res, truckSchema, 201);
}

/** The canvas order (ALP at Birchwood = A, BRM at Ashwood = B) and one truck on A's first line. */
export async function canvasWithTruck(t: ContractTarget) {
  const owner = await tokenFor(t, PEOPLE.rahul);
  const order = expectOk(await createOrder(t, owner), orderSchema, 201);
  const a = order.subOrders[0]!;
  const b = order.subOrders[1]!;
  const aLine = a.lines[0]!;
  const truck = await assign(t, owner, a.id, aLine.id, 24_000);
  return { owner, order, a, b, aLine, truck };
}

export const getOrder = async (t: ContractTarget, token: string, id: string) =>
  expectOk(await call(t, 'GET', `/v1/orders/${id}`, { token }), orderSchema);
export const getTruck = async (t: ContractTarget, token: string, id: string) =>
  expectOk(await call(t, 'GET', `/v1/trucks/${id}`, { token }), truckSchema);
export const lineIn = (o: Order, lineId: string) => o.subOrders.flatMap((s) => s.lines).find((l) => l.id === lineId)!;

export function register(factory: TargetFactory): void {
  describe('contract: supervisor tasks and weighment sync', () => {
    const target = useTarget(factory);
    // Some cases move the clock; every case starts at the same instant.
    let startedAt = 0;
    beforeEach(() => {
      startedAt = target().clock.now();
    });
    afterEach(() => {
      const t = target();
      t.clock.advance(startedAt - t.clock.now());
    });

    describe('sync', () => {
      it('Rohit weighs the canvas truck and the office approves: a slip, +24,180 kg dispatched, ₹10,881 earned', async () => {
        const t = target();
        const { owner, order, aLine, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        const results = await synced(
          sync(t, rohit, [p.atGate(), p.tare(12_460), p.gross(36_640, [{ orderLineId: aLine.id, netKg: 24_180 }])]),
        );
        expect(results.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted']);
        const last = results[2]!;
        expect(last.status === 'accepted' && last.task).toBeNull();
        // TON-57: the slip comes with the office's approval, not with the weights.
        expect(last).not.toHaveProperty('loadingSlipNo');
        expect(results[1]).toMatchObject({ status: 'accepted', task: { state: 'loading', tareKg: 12_460, tareDeviceId: DEVICE_A } });

        const approved = await approve(t, truck.id);
        expect(approved.loadingSlipNo).toMatch(/^LS-ALP-\d{4}-\d{4}$/);
        expect(lineIn(await getOrder(t, owner, order.id), aLine.id).dispatchedKg).toBe(24_180);
        const detail = await getTruck(t, owner, truck.id);
        expect(detail).toMatchObject({ state: 'dispatched', tareKg: 12_460, grossKg: 36_640, netKg: 24_180, earningRupees: 10_881 });
        expect(detail.loadingSlipNo).toBe(approved.loadingSlipNo);
      });

      it('the same outbox pushed twice: every event duplicate; one weighment per kind, one slip, one earning', async () => {
        const t = target();
        const { owner, order, aLine, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        const events = [p.atGate(), p.tare(12_460), p.gross(36_640, [{ orderLineId: aLine.id, netKg: 24_180 }])];
        await synced(sync(t, rohit, events));
        await approve(t, truck.id);
        const before = await getTruck(t, owner, truck.id);

        const again = await synced(sync(t, rohit, events));
        expect(again).toEqual(events.map((e) => ({ status: 'duplicate', eventId: e.eventId })));

        const after = await getTruck(t, owner, truck.id);
        expect(after.weighments.map((w) => w.kind)).toEqual(['tare', 'gross']);
        expect(after.loadingSlipNo).toBe(before.loadingSlipNo);
        expect(after.earningRupees).toBe(10_881);
        expect(after.version).toBe(before.version);
        expect(lineIn(await getOrder(t, owner, order.id), aLine.id).dispatchedKg).toBe(24_180);
      });

      it('the same Idempotency-Key replays the first answer', async () => {
        const t = target();
        const { truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        const key = newKey();
        const events = [p.atGate()];
        const one = await sync(t, rohit, events, { key });
        const two = await sync(t, rohit, events, { key });
        expect(two.body).toEqual(one.body);
        expect((two.body as { results: { status: string }[] }).results[0]!.status).toBe('accepted');
      });

      it('TARE from a second phone conflicts with the winning value; the same phone corrects its tare', async () => {
        const t = target();
        const { owner, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        await synced(sync(t, rohit, [p.tare(12_460)]));

        const [conflict] = await synced(sync(t, rohit, [p.tare(12_500)], { deviceId: DEVICE_B }));
        expect(conflict).toMatchObject({ status: 'rejected', code: 'TARE_CONFLICT', server: { tareKg: 12_460, by: 'Rohit Singh' } });
        expect(conflict!.status === 'rejected' && conflict!.server?.at).toEqual(expect.any(String));

        const [fixed] = await synced(sync(t, rohit, [p.tare(12_470)]));
        expect(fixed).toMatchObject({ status: 'accepted', task: { tareKg: 12_470 } });
        const detail = await getTruck(t, owner, truck.id);
        expect(detail.tareKg).toBe(12_470);
        expect(detail.weighments.map((w) => [w.kg, w.superseded])).toEqual([
          [12_460, true],
          [12_470, false],
        ]);
      });

      it('allocation 1 kg off the net is ALLOC_MISMATCH and nothing is dispatched', async () => {
        const t = target();
        const { owner, aLine, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        const results = await synced(
          sync(t, rohit, [p.tare(12_460), p.gross(36_640, [{ orderLineId: aLine.id, netKg: 24_179 }])]),
        );
        expect(results.map((r) => r.status)).toEqual(['accepted', 'rejected']);
        expect(results[1]).toMatchObject({ code: 'ALLOC_MISMATCH', server: { state: 'loading' } });
        expect((await getTruck(t, owner, truck.id)).state).toBe('loading');
      });

      it('allocation to a line an edit removed is LINE_REMOVED', async () => {
        const t = target();
        const { owner, order, a, aLine, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        await synced(sync(t, rohit, [p.tare(12_460)]));

        const removedLine = a.lines[1]!;
        const fresh = await getOrder(t, owner, order.id);
        const body = editBody(fresh);
        body.subOrders[0]!.lines = body.subOrders[0]!.lines.filter((l) => l.id !== removedLine.id);
        expectOk(await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: owner, body }), orderSchema);

        const [r] = await synced(
          sync(t, rohit, [
            p.gross(36_640, [
              { orderLineId: aLine.id, netKg: 20_000 },
              { orderLineId: removedLine.id, netKg: 4_180 },
            ]),
          ]),
        );
        expect(r).toMatchObject({ status: 'rejected', code: 'LINE_REMOVED' });
      });

      it('a truck cancelled before sync: TARE is TRUCK_CANCELLED and the GROSS after it is blocked', async () => {
        const t = target();
        const { owner, aLine, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        const events = [p.tare(12_460), p.gross(36_640, [{ orderLineId: aLine.id, netKg: 24_180 }])];
        expectOk(
          await call(t, 'POST', `/v1/trucks/${truck.id}/cancel`, {
            idempotencyKey: newKey(),
            token: owner,
            // The arrival moved the version: cancel the truck as the owner sees it now.
            body: { reason: 'Vehicle did not arrive', note: '', version: (await getTruck(t, owner, truck.id)).version },
          }),
          truckSchema,
        );
        const results = await synced(sync(t, rohit, events));
        expect(results[0]).toMatchObject({ status: 'rejected', code: 'TRUCK_CANCELLED', server: { state: 'cancelled' } });
        expect(results[1]).toMatchObject({
          status: 'rejected',
          code: 'INVALID_STATE',
          message: 'Blocked by an earlier rejected weight',
        });
        // Replayed (the phone never saw the answer): the same refusals again, no second rejection row.
        const replay = await synced(sync(t, rohit, events));
        expect(replay).toEqual(
          results.map((r) => (r.status === 'rejected' ? { status: 'rejected', eventId: r.eventId, code: r.code, message: r.message } : r)),
        );
        const rows = expectOk(await call(t, 'GET', '/v1/weighment-rejections?status=all', { token: owner }), z.array(rejectionSchema));
        expect(rows.filter((r) => r.truckId === truck.id)).toHaveLength(2);
        const detail = await getTruck(t, owner, truck.id);
        expect(detail.state).toBe('cancelled');
        expect(detail.weighments).toEqual([]);
      });

      it('a rejected TARE replayed is rejected again with the same code: one rejection row, truck unchanged', async () => {
        const t = target();
        const { owner, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        // Another phone's tare wins first.
        await arrive(t, truck.id);
        await synced(sync(t, rohit, [phone(truck.id, () => t.clock.now()).tare(12_000)]));
        const mine = [phone(truck.id, () => t.clock.now()).tare(12_460)];
        const first = await synced(sync(t, rohit, mine, { deviceId: DEVICE_B }));
        expect(first[0]).toMatchObject({ status: 'rejected', code: 'TARE_CONFLICT' });
        const before = await getTruck(t, owner, truck.id);

        const again = await synced(sync(t, rohit, mine, { deviceId: DEVICE_B }));

        expect(again).toEqual([
          { status: 'rejected', eventId: mine[0]!.eventId, code: 'TARE_CONFLICT', message: (first[0] as { message: string }).message },
        ]);
        const rows = expectOk(await call(t, 'GET', '/v1/weighment-rejections?status=all', { token: owner }), z.array(rejectionSchema));
        expect(rows.filter((r) => r.truckId === truck.id)).toHaveLength(1);
        expect(await getTruck(t, owner, truck.id)).toEqual(before);
      });

      it('AT_GATE sent late for a dispatched or cancelled truck is an accepted no-op (no task, no rejection)', async () => {
        const t = target();
        const { owner, a, aLine, truck } = await canvasWithTruck(t);
        const other = await assign(t, owner, a.id, aLine.id, 1_000, 'CG 04 AA 1111');
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        await synced(sync(t, rohit, [p.tare(12_460), p.gross(36_640, [{ orderLineId: aLine.id, netKg: 24_180 }])]));
        expectOk(
          await call(t, 'POST', `/v1/trucks/${other.id}/cancel`, { token: owner, idempotencyKey: newKey(), body: { reason: 'Other', note: '', version: other.version } }),
          truckSchema,
        );
        const before = [await getTruck(t, owner, truck.id), await getTruck(t, owner, other.id)];

        const late = [p.atGate(), phone(other.id, () => t.clock.now()).atGate()];
        const results = await synced(sync(t, rohit, late));

        expect(results).toEqual(late.map((e) => ({ status: 'accepted', eventId: e.eventId, task: null })));
        expect([await getTruck(t, owner, truck.id), await getTruck(t, owner, other.id)]).toEqual(before);
        const rows = expectOk(await call(t, 'GET', '/v1/weighment-rejections?status=all', { token: owner }), z.array(rejectionSchema));
        expect(rows).toEqual([]);
      });

      it('a blocked truck does not block another truck in the same batch', async () => {
        const t = target();
        const { owner, a, aLine, truck } = await canvasWithTruck(t);
        const other = await assign(t, owner, a.id, aLine.id, 1_000, 'CG 04 AA 1111');
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        const q = phone(other.id, () => t.clock.now());
        await arrive(t, truck.id, other.id);
        const results = await synced(
          sync(t, rohit, [p.tare(12_460), q.tare(11_000), p.gross(36_640, [{ orderLineId: aLine.id, netKg: 24_179 }]), p.tare(12_470), q.atGate()]),
        );
        expect(results.map((r) => (r.status === 'rejected' ? r.code : r.status))).toEqual([
          'accepted',
          'accepted',
          'ALLOC_MISMATCH',
          'INVALID_STATE',
          'accepted',
        ]);
      });

      it('X-Device-Time 10 minutes behind: capturedAt is moved to server time and flagged', async () => {
        const t = target();
        const { owner, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const behind = 10 * MINUTE;
        const p = phone(truck.id, () => t.clock.now() - behind - 2 * MINUTE);
        await arrive(t, truck.id);
        await synced(sync(t, rohit, [p.tare(12_460)], { deviceTime: t.clock.now() - behind }));
        const [w] = (await getTruck(t, owner, truck.id)).weighments;
        expect(w).toMatchObject({ kind: 'tare', clockSkew: true, capturedAt: new Date(t.clock.now() - 2 * MINUTE).toISOString() });
      });

      it('carries a date header; needs an Idempotency-Key; city staff and plant heads cannot weigh', async () => {
        const t = target();
        const { truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p = phone(truck.id, () => t.clock.now());
        const ok = await sync(t, rohit, [p.atGate()]);
        expect(Number.isNaN(Date.parse(ok.headers.date ?? ''))).toBe(false);
        const noKey = await call(t, 'POST', '/v1/weighments/sync', { token: rohit, body: { deviceId: DEVICE_A, events: [p.atGate()] } });
        expectError(noKey, 400, 'IDEMPOTENCY_KEY_REQUIRED');
        for (const who of [PEOPLE.pooja, PEOPLE.kavya]) {
          expectError(await sync(t, await tokenFor(t, who), [p.atGate()]), 403, 'FORBIDDEN');
        }
      });
    });

    describe('scope and money', () => {
      it('Sameer (Ashwood) cannot weigh or see a Birchwood truck; supervisor payloads carry no money', async () => {
        const t = target();
        const { owner, b, aLine, truck } = await canvasWithTruck(t);
        const ashwood = await assign(t, owner, b.id, b.lines[0]!.id, 5_000, 'CG 07 BR 8810');
        const sameer = await tokenFor(t, PEOPLE.sameer);
        const p = phone(truck.id, () => t.clock.now());

        await arrive(t, truck.id);
        const [r] = await synced(sync(t, sameer, [p.tare(12_460)], { deviceId: DEVICE_B }));
        expect(r).toMatchObject({ status: 'rejected', code: 'PLANT_SCOPE' });
        const sameerTasks = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: sameer }), tasksPageSchema);
        expect(sameerTasks.items.map((x) => x.truckId)).toContain(ashwood.id);
        expect(sameerTasks.items.map((x) => x.truckId)).not.toContain(truck.id);

        const rohit = await tokenFor(t, PEOPLE.rohit);
        const syncRes = await sync(t, rohit, [p.tare(12_460), p.gross(36_640, [{ orderLineId: aLine.id, netKg: 24_180 }])]);
        expect(expectOk(syncRes, syncResponseSchema).results.map((x) => x.status)).toEqual(['accepted', 'accepted']);
        const tasksRes = await call(t, 'GET', '/v1/supervisor/tasks', { token: rohit });
        const tasks = expectOk(tasksRes, tasksPageSchema);
        expect(tasks.items.map((x) => x.truckId)).not.toContain(ashwood.id);
        const doneRes = await call(t, 'GET', '/v1/supervisor/done-today', { token: rohit });
        expect(expectOk(doneRes, doneTodaySchema).items.map((x) => x.truckId)).toEqual([truck.id]);
        for (const res of [syncRes, tasksRes, doneRes]) expect(moneyKeysIn(res.body)).toEqual([]);

        const sameerDone = expectOk(await call(t, 'GET', '/v1/supervisor/done-today', { token: sameer }), doneTodaySchema);
        expect(sameerDone.items.map((x) => x.truckId)).not.toContain(truck.id);
      });

      it('plant heads and city staff have no supervisor views (403)', async () => {
        const t = target();
        for (const who of [PEOPLE.kavya, PEOPLE.pooja]) {
          const token = await tokenFor(t, who);
          expectError(await call(t, 'GET', '/v1/supervisor/tasks', { token }), 403, 'FORBIDDEN');
          expectError(await call(t, 'GET', '/v1/supervisor/done-today', { token }), 403, 'FORBIDDEN');
        }
      });
    });

    describe('tasks pull', () => {
      it('task rows: open trucks of my plant with product names and kg', async () => {
        const t = target();
        const { aLine, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const page = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: rohit }), tasksPageSchema);
        expect(page.removed).toEqual([]);
        expect(page.serverTime).toBe(new Date(t.clock.now()).toISOString());
        const task = page.items.find((x) => x.truckId === truck.id);
        expect(task).toMatchObject({
          vehicleNo: 'CG 04 MK 2291',
          state: 'assigned',
          companyCode: 'ALP',
          customerName: 'Sunrise Traders',
          plan: [{ orderLineId: aLine.id, plannedKg: 24_000 }],
        });
        expect(task!.plan[0]!.productName).not.toBe('');
      });

      it('tareAt is the business time of the live tare: kept through a truck edit, moved by a tare correction', async () => {
        const t = target();
        const { owner, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const taskOf = async () => {
          const page = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: rohit }), tasksPageSchema);
          return page.items.find((x) => x.truckId === truck.id)!;
        };
        expect((await taskOf()).tareAt).toBeNull();

        const p = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        await synced(sync(t, rohit, [p.tare(12_460)]));
        const liveTare = () =>
          getTruck(t, owner, truck.id).then((d) => d.weighments.find((w) => w.kind === 'tare' && !w.superseded)!);
        const first = await liveTare();
        const weighed = await taskOf();
        expect(weighed.tareAt).toBe(first.capturedAt);

        t.clock.advance(3 * MINUTE);
        const detail = await getTruck(t, owner, truck.id);
        expectOk(
          await call(t, 'PATCH', `/v1/trucks/${truck.id}`, {
            idempotencyKey: newKey(),
            token: owner,
            body: { driverName: 'Suresh', version: detail.version },
          }),
          truckSchema,
        );
        const edited = await taskOf();
        expect(edited.changedAt).not.toBe(weighed.changedAt);
        expect(edited.tareAt).toBe(first.capturedAt);

        t.clock.advance(2 * MINUTE);
        await synced(sync(t, rohit, [p.tare(12_470)]));
        const corrected = await liveTare();
        expect(corrected.capturedAt).not.toBe(first.capturedAt);
        expect((await taskOf()).tareAt).toBe(corrected.capturedAt);
      });

      it('with a cursor: a truck cancelled since comes back in removed, not in items', async () => {
        const t = target();
        const { owner, a, aLine, truck } = await canvasWithTruck(t);
        const other = await assign(t, owner, a.id, aLine.id, 1_000, 'CG 04 AA 1111');
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const first = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: rohit }), tasksPageSchema);
        expect(first.items.map((x) => x.truckId)).toEqual(expect.arrayContaining([truck.id, other.id]));

        t.clock.advance(MINUTE);
        expectOk(
          await call(t, 'POST', `/v1/trucks/${truck.id}/cancel`, { token: owner, idempotencyKey: newKey(), body: { reason: 'Other', note: '', version: 1 } }),
          truckSchema,
        );
        const next = expectOk(
          await call(t, 'GET', `/v1/supervisor/tasks?cursor=${encodeURIComponent(first.cursor)}`, { token: rohit }),
          tasksPageSchema,
        );
        expect(next.removed).toContain(truck.id);
        expect(next.items.map((x) => x.truckId)).not.toContain(truck.id);
        expect(next.cursor >= first.cursor).toBe(true);

        const full = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: rohit }), tasksPageSchema);
        expect(full.items.map((x) => x.truckId)).toContain(other.id);
        expect(full.items.map((x) => x.truckId)).not.toContain(truck.id);
        expect(full.removed).toEqual([]);
        expect((await call(t, 'GET', '/v1/supervisor/tasks?cursor=yesterday', { token: rohit })).status).toBe(422);
      });

      it("resolved: my refusals the owner dismissed since the cursor come back by event id; another person's do not", async () => {
        const t = target();
        const { owner, a, aLine, truck } = await canvasWithTruck(t);
        const other = await assign(t, owner, a.id, aLine.id, 1_000, 'CG 04 AA 1111');
        for (const x of [truck, other])
          expectOk(
            await call(t, 'POST', `/v1/trucks/${x.id}/cancel`, { token: owner, idempotencyKey: newKey(), body: { reason: 'Other', note: '', version: x.version } }),
            truckSchema,
          );
        const rohit = await tokenFor(t, PEOPLE.rohit);
        await arrive(t, truck.id);
        const mine = phone(truck.id, () => t.clock.now()).tare(12_460);
        await arrive(t, other.id);
        const theirs = phone(other.id, () => t.clock.now()).tare(11_000);
        expect((await synced(sync(t, rohit, [mine])))[0]).toMatchObject({ status: 'rejected' });
        expect((await synced(sync(t, owner, [theirs], { deviceId: DEVICE_B })))[0]).toMatchObject({ status: 'rejected' });
        const first = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: rohit }), tasksPageSchema);
        expect(first.resolved).toEqual([]);

        t.clock.advance(MINUTE);
        const rows = expectOk(await call(t, 'GET', '/v1/weighment-rejections', { token: owner }), z.array(rejectionSchema));
        for (const r of rows.filter((x) => x.truckId === truck.id || x.truckId === other.id))
          expectOk(
            await call(t, 'POST', `/v1/weighment-rejections/${r.id}/dismiss`, { token: owner, idempotencyKey: newKey(), body: { reason: 'Truck went back' } }),
            rejectionSchema,
          );
        const next = expectOk(
          await call(t, 'GET', `/v1/supervisor/tasks?cursor=${encodeURIComponent(first.cursor)}`, { token: rohit }),
          tasksPageSchema,
        );
        expect(next.resolved).toEqual([mine.eventId]);
        expect(next.cursor >= first.cursor).toBe(true);
        // A full pull carries every refusal of mine that is resolved.
        const full = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: rohit }), tasksPageSchema);
        expect(full.resolved).toEqual([mine.eventId]);
        const ownerPull = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: owner }), tasksPageSchema);
        expect(ownerPull.resolved).toEqual([theirs.eventId]);
      });
    });

    describe('tasks pull after a hard delete', () => {
      it('trucks purged with their order come back in removed for their plant only', async () => {
        const t = target();
        const { owner, order, b, truck } = await canvasWithTruck(t);
        const ashwood = await assign(t, owner, b.id, b.lines[0]!.id, 5_000, 'CG 07 BR 8810');
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const sameer = await tokenFor(t, PEOPLE.sameer);
        const pull = async (token: string, cursor?: string) =>
          expectOk(
            await call(t, 'GET', `/v1/supervisor/tasks${cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`}`, { token }),
            tasksPageSchema,
          );
        const rohitFirst = await pull(rohit);
        const sameerFirst = await pull(sameer);
        expect(rohitFirst.items.map((x) => x.truckId)).toContain(truck.id);

        t.clock.advance(MINUTE);
        const del = await call(t, 'DELETE', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: owner, body: { confirmNumber: order.number } });
        expect(del.status).toBe(204);

        const rohitNext = await pull(rohit, rohitFirst.cursor);
        expect(rohitNext.removed).toEqual([truck.id]);
        expect(rohitNext.items.map((x) => x.truckId)).not.toContain(truck.id);
        expect(rohitNext.cursor > rohitFirst.cursor).toBe(true);
        const sameerNext = await pull(sameer, sameerFirst.cursor);
        expect(sameerNext.removed).toEqual([ashwood.id]);
        expect(sameerNext.removed).not.toContain(truck.id);
        // A full snapshot carries no tombstones.
        expect((await pull(rohit)).removed).toEqual([]);
      });

      it('a truck whose TARE was refused and whose order is erased comes back in deleted, not only in removed', async () => {
        const t = target();
        const { owner, order, truck } = await canvasWithTruck(t);
        expectOk(
          await call(t, 'POST', `/v1/trucks/${truck.id}/cancel`, { token: owner, idempotencyKey: newKey(), body: { reason: 'Other', note: '', version: truck.version } }),
          truckSchema,
        );
        const rohit = await tokenFor(t, PEOPLE.rohit);
        await arrive(t, truck.id);
        const tare = phone(truck.id, () => t.clock.now()).tare(12_460);
        expect((await synced(sync(t, rohit, [tare])))[0]).toMatchObject({ status: 'rejected', code: 'TRUCK_CANCELLED' });
        const first = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: rohit }), tasksPageSchema);
        expect(first.deleted).toEqual([]);

        t.clock.advance(MINUTE);
        expect(
          (await call(t, 'DELETE', `/v1/orders/${order.id}`, { token: owner, idempotencyKey: newKey(), body: { confirmNumber: order.number } })).status,
        ).toBe(204);
        const next = expectOk(
          await call(t, 'GET', `/v1/supervisor/tasks?cursor=${encodeURIComponent(first.cursor)}`, { token: rohit }),
          tasksPageSchema,
        );
        expect(next.deleted).toEqual([truck.id]);
        expect(next.removed).toContain(truck.id);
        // The rejection went with the order: nothing is reported resolved for it.
        expect(next.resolved).toEqual([]);
      });
    });

    describe('cursorless pull horizon (RESOLVED_HORIZON_MS, 30 days)', () => {
      it('a refusal resolved 31 days ago is left out of resolved; one resolved 29 days ago is in', async () => {
        const t = target();
        const { owner, a, aLine, truck } = await canvasWithTruck(t);
        const other = await assign(t, owner, a.id, aLine.id, 1_000, 'CG 04 AA 1111');
        for (const x of [truck, other])
          expectOk(
            await call(t, 'POST', `/v1/trucks/${x.id}/cancel`, { token: owner, idempotencyKey: newKey(), body: { reason: 'Other', note: '', version: x.version } }),
            truckSchema,
          );
        const rohit = await tokenFor(t, PEOPLE.rohit);
        await arrive(t, truck.id);
        const old = phone(truck.id, () => t.clock.now()).tare(12_460);
        await arrive(t, other.id);
        const recent = phone(other.id, () => t.clock.now()).tare(11_000);
        await synced(sync(t, rohit, [old, recent]));
        const rows = expectOk(await call(t, 'GET', '/v1/weighment-rejections', { token: owner }), z.array(rejectionSchema));
        const dismiss = async (token: string, truckId: string) =>
          expectOk(
            await call(t, 'POST', `/v1/weighment-rejections/${rows.find((r) => r.truckId === truckId)!.id}/dismiss`, {
              token,
              idempotencyKey: newKey(),
              body: { reason: 'Truck went back' },
            }),
            rejectionSchema,
          );
        await dismiss(owner, truck.id);
        t.clock.advance(2 * DAY);
        await dismiss(await tokenFor(t, PEOPLE.rahul), other.id);
        t.clock.advance(29 * DAY);

        const full = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: await tokenFor(t, PEOPLE.rohit) }), tasksPageSchema);
        expect(full.resolved).toEqual([recent.eventId]);
      });

      it('an order erased 31 days ago is left out of deleted; one erased 29 days ago is in', async () => {
        const t = target();
        const erase = async () => {
          const { owner, order, truck } = await canvasWithTruck(t);
          const del = await call(t, 'DELETE', `/v1/orders/${order.id}`, { token: owner, idempotencyKey: newKey(), body: { confirmNumber: order.number } });
          expect(del.status).toBe(204);
          return truck.id;
        };
        await erase();
        t.clock.advance(2 * DAY);
        const recent = await erase();
        t.clock.advance(29 * DAY);

        const full = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: await tokenFor(t, PEOPLE.rohit) }), tasksPageSchema);
        expect(full.deleted).toEqual([recent]);
        expect(full.removed).toEqual([]);
      });
    });

    describe('tolerance close', () => {
      it('waits for the last open truck: 23.4 MT + cancel stays partly dispatched; 0.2 MT more completes it', async () => {
        const t = target();
        const owner = await tokenFor(t, PEOPLE.rahul);
        const first = CANVAS_ORDER.subOrders[0]!;
        const body = { ...CANVAS_ORDER, subOrders: [{ companyId: COMPANY.ALP, lines: [first.lines[0]!] }] };
        const order = expectOk(await createOrder(t, owner, body), orderSchema, 201);
        const sub = order.subOrders[0]!;
        const line = sub.lines[0]!;
        expect(line.orderedKg).toBe(24_000);
        const one = await assign(t, owner, sub.id, line.id, 23_000, 'CG 04 AA 0001');
        const two = await assign(t, owner, sub.id, line.id, 1_000, 'CG 04 AA 0002');
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const p1 = phone(one.id, () => t.clock.now());
        const p2 = phone(two.id, () => t.clock.now());
        const statusOf = async () => (await getOrder(t, owner, order.id)).subOrders[0]!;

        await arrive(t, two.id, one.id);
        const r = await synced(sync(t, rohit, [p2.tare(11_000), p1.tare(12_000), p1.gross(35_400, [{ orderLineId: line.id, netKg: 23_400 }])]));
        expect(r.map((x) => x.status)).toEqual(['accepted', 'accepted', 'accepted']);
        await approve(t, one.id);
        expect(await statusOf()).toMatchObject({ status: 'partly_dispatched', closeKind: null });

        const loading = await getTruck(t, owner, two.id);
        expectOk(
          await call(t, 'POST', `/v1/trucks/${two.id}/cancel`, { token: owner, idempotencyKey: newKey(), body: { reason: 'Other', note: '', version: loading.version } }),
          truckSchema,
        );
        expect(await statusOf()).toMatchObject({ status: 'partly_dispatched', closeKind: null });

        const three = await assign(t, owner, sub.id, line.id, 600, 'CG 04 AA 0003');
        const p3 = phone(three.id, () => t.clock.now());
        await arrive(t, three.id);
        const r3 = await synced(sync(t, rohit, [p3.tare(12_000), p3.gross(12_200, [{ orderLineId: line.id, netKg: 200 }])]));
        expect(r3.map((x) => x.status)).toEqual(['accepted', 'accepted']);
        // Weighed is still open: the sub-order closes within tolerance when the office approves.
        expect(await statusOf()).toMatchObject({ status: 'partly_dispatched', closeKind: null });
        await approve(t, three.id);
        expect(await statusOf()).toMatchObject({ status: 'completed', closeKind: 'tolerance' });
      });
    });

    describe('done today', () => {
      it('weighed at 23:50 IST, synced at 00:40 IST: counts on the day it was weighed', async () => {
        const t = target();
        const IST = 330 * MINUTE;
        // 23:40 IST on the start day.
        const day = Math.floor((t.clock.now() + IST) / (24 * 60 * MINUTE)) * 24 * 60 * MINUTE;
        const at2340 = day + 23 * 60 * MINUTE + 40 * MINUTE - IST;
        t.clock.advance(at2340 - t.clock.now());
        const { aLine, truck } = await canvasWithTruck(t);
        let phoneNow = at2340 + 5 * MINUTE;
        const p = phone(truck.id, () => phoneNow);
        await arrive(t, truck.id);
        const events = [p.tare(12_460)];
        phoneNow = at2340 + 10 * MINUTE; // 23:50 IST
        events.push(p.gross(36_640, [{ orderLineId: aLine.id, netKg: 24_180 }]));

        t.clock.advance(at2340 + 60 * MINUTE - t.clock.now()); // 00:40 IST next day
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const results = await synced(sync(t, rohit, events, { deviceTime: t.clock.now() }));
        expect(results.map((r) => r.status)).toEqual(['accepted', 'accepted']);
        const nextDay = expectOk(await call(t, 'GET', '/v1/supervisor/done-today', { token: rohit }), doneTodaySchema);
        expect(nextDay.items.map((x) => x.truckId)).not.toContain(truck.id);

        t.clock.advance(at2340 + 15 * MINUTE - t.clock.now()); // back to 23:55 IST
        const sameDay = expectOk(await call(t, 'GET', '/v1/supervisor/done-today', { token: rohit }), doneTodaySchema);
        const item = sameDay.items.find((x) => x.truckId === truck.id);
        expect(item).toMatchObject({
          vehicleNo: 'CG 04 MK 2291',
          netKg: 24_180,
          status: 'awaiting_approval',
          weighedAt: new Date(at2340 + 10 * MINUTE).toISOString(),
          loadingSlipNo: null,
          dispatchedAt: null,
        });
        expect(sameDay.totalNetKg).toBe(sameDay.items.reduce((n, x) => n + x.netKg, 0));
      });
    });

    describe('TON-57: arrival before tare, product lines on the task', () => {
      it('a tare before the truck is marked arrived is refused ARRIVAL_REQUIRED; arrival then tare is fine', async () => {
        const t = target();
        const { owner, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const ph = phone(truck.id, () => t.clock.now());
        const [early] = await synced(sync(t, rohit, [ph.tare(12_000)]));
        expect(early).toMatchObject({ status: 'rejected', code: 'ARRIVAL_REQUIRED' });
        expect((await getTruck(t, owner, truck.id)).state).toBe('assigned');

        const ph2 = phone(truck.id, () => t.clock.now());
        const results = await synced(sync(t, rohit, [ph2.atGate(), ph2.tare(12_000)], { deviceId: DEVICE_B }));
        expect(results.map((r) => r.status)).toEqual(['accepted', 'accepted']);
        expect((await getTruck(t, owner, truck.id)).state).toBe('loading');
      });

      it('restoring a refused early tare marks the truck arrived, then applies the tare', async () => {
        const t = target();
        const { owner, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        await synced(sync(t, rohit, [phone(truck.id, () => t.clock.now()).tare(12_000)]));
        const [rej] = expectOk(await call(t, 'GET', '/v1/weighment-rejections', { token: owner }), z.array(rejectionSchema));
        expect(rej).toMatchObject({ code: 'ARRIVAL_REQUIRED' });
        const res = await call(t, 'POST', `/v1/weighment-rejections/${rej!.id}/restore`, { token: owner, idempotencyKey: newKey() });
        expect(res.status).toBe(200);
        const after = await getTruck(t, owner, truck.id);
        expect(after.state).toBe('loading');
        expect(after.tareKg).toBe(12_000);
        expect(after.atGateAt).not.toBeNull();
      });

      it('tasks carry every line of the sub-order with what is pending', async () => {
        const t = target();
        const { order, a, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const task = expectOk(await call(t, 'GET', '/v1/supervisor/tasks', { token: rohit }), tasksPageSchema).items.find((x) => x.truckId === truck.id)!;
        const sub = order.subOrders.find((s) => s.id === a.id)!;
        expect(task.lines.map((l) => l.orderLineId).sort()).toEqual(sub.lines.map((l) => l.id).sort());
        for (const l of task.lines) expect(l.pendingKg).toBe(sub.lines.find((x) => x.id === l.orderLineId)!.pendingKg);
        expect(task.lines.every((l) => l.productName.length > 0)).toBe(true);
      });

      it('a partial load, once approved, dispatches the truck and leaves the rest pending (no tolerance close)', async () => {
        const t = target();
        const { owner, order, aLine, truck } = await canvasWithTruck(t);
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const ph = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        const results = await synced(sync(t, rohit, [ph.atGate(), ph.tare(12_000), ph.gross(22_000, [{ orderLineId: aLine.id, netKg: 10_000 }])]));
        expect(results.every((r) => r.status === 'accepted')).toBe(true);
        expect((await getTruck(t, owner, truck.id)).state).toBe('weighed');
        await approve(t, truck.id);
        expect((await getTruck(t, owner, truck.id)).state).toBe('dispatched');
        const after = await getOrder(t, owner, order.id);
        expect(lineIn(after, aLine.id).pendingKg).toBe(aLine.orderedKg - 10_000);
        expect(after.subOrders.find((s) => s.lines.some((l) => l.id === aLine.id))!.status).toBe('partly_dispatched');
      });

      it('a product weighed that was not on the truck plan, from the same sub-order, is accepted', async () => {
        const t = target();
        const { owner, order, a, aLine, truck } = await canvasWithTruck(t);
        const other = order.subOrders.find((s) => s.id === a.id)!.lines.find((l) => l.id !== aLine.id)!;
        const rohit = await tokenFor(t, PEOPLE.rohit);
        const ph = phone(truck.id, () => t.clock.now());
        await arrive(t, truck.id);
        const results = await synced(
          sync(t, rohit, [ph.atGate(), ph.tare(12_000), ph.gross(12_000 + 20_000 + 5_000, [{ orderLineId: aLine.id, netKg: 20_000 }, { orderLineId: other.id, netKg: 5_000 }])]),
        );
        expect(results.every((r) => r.status === 'accepted')).toBe(true);
        await approve(t, truck.id);
        const after = await getOrder(t, owner, order.id);
        expect(lineIn(after, other.id).dispatchedKg).toBe(5_000);
      });
    });
  });
}
