import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  type Order,
  SAMPLE_MASTERS,
  activityEntrySchema,
  companySchema,
  deletePreviewSchema,
  openTrucksDetailsSchema,
  orderSchema,
  validationDetailsSchema,
} from '@tonnage/shared';
import {
  COMPANY,
  PEOPLE,
  type ContractTarget,
  type TargetFactory,
  call,
  expectError,
  expectOk,
  newKey,
  tokenFor,
  useTarget,
} from '../harness.ts';
import { CANVAS_ORDER, createOrder } from './orders.contract.ts';

const P = SAMPLE_MASTERS.ids.parties;
const PR = SAMPLE_MASTERS.ids.products;
const A = SAMPLE_MASTERS.ids.addresses;

/** Like canvas SO-2611-0141: Pandey Infra, BRM, direct, 16/20/25 mm. */
const PANDEY = {
  draftId: null,
  type: 'customer',
  customerId: P.pandey,
  brokerId: null,
  commissionPerMt: null,
  billToId: A.pandeyBill,
  shipToId: A.pandeySite2,
  pricingMethod: 'direct',
  basicRate: null,
  subOrders: [
    {
      companyId: COMPANY.BRM,
      lines: [
        { productId: PR.tmt16, length: { value: 12, unit: 'm' }, orderedKg: 40_000, typedRate: 46_500, overpricePerMt: 0 },
        { productId: PR.tmt20, length: { value: 12, unit: 'm' }, orderedKg: 50_000, typedRate: 46_000, overpricePerMt: 0 },
        { productId: PR.tmt25, length: { value: 6, unit: 'm' }, orderedKg: 30_000, typedRate: 45_800, overpricePerMt: 0 },
      ],
    },
  ],
  notify: { customer: true, broker: false },
};

/** The PATCH body that leaves the order exactly as it is. */
export function editBody(o: Order) {
  return {
    type: o.type,
    customerId: o.customer?.id ?? null,
    brokerId: o.broker?.id ?? null,
    commissionPerMt: o.commissionPerMtSnapshot ?? null,
    billToId: o.billTo?.id ?? null,
    shipToId: o.shipTo?.id ?? null,
    pricingMethod: o.pricingMethod,
    basicRate: o.basicRate ?? null,
    notify: o.notify,
    version: o.version,
    subOrders: o.subOrders.map((s) => ({
      id: s.id,
      companyId: s.companyId,
      lines: s.lines.map((l) => ({
        id: l.id,
        productId: l.productId,
        length: l.length,
        orderedKg: l.orderedKg,
        typedRate: o.pricingMethod === 'direct' || l.rateEdited ? (l.rate ?? null) : null,
        overpricePerMt: l.overpricePerMt ?? 0,
      })),
    })),
  };
}
type EditBody = ReturnType<typeof editBody>;
const withLine = (b: EditBody, li: number, change: Record<string, unknown>): EditBody => ({
  ...b,
  subOrders: b.subOrders.map((s, si) =>
    si === 0 ? { ...s, lines: s.lines.map((l, i) => (i === li ? { ...l, ...change } : l)) } : s,
  ),
});

/** Pandey order with 28.400 MT dispatched on the 16 mm line and a loading truck planned on 25 mm. */
async function pandeyInProgress(t: ContractTarget) {
  const rahul = await tokenFor(t, PEOPLE.rahul);
  const o = expectOk(await createOrder(t, rahul, PANDEY), orderSchema, 201);
  const sub = o.subOrders[0]!;
  const [l16, , l25] = sub.lines;
  await t.fixtures.addTruck({
    subOrderId: sub.id,
    state: 'dispatched',
    vehicleNo: 'CG 04 PQ 7781',
    tareKg: 12_020,
    plan: [{ orderLineId: l16!.id, plannedKg: 28_000 }],
    allocations: [{ orderLineId: l16!.id, netKg: 28_400 }],
  });
  await t.fixtures.addTruck({
    subOrderId: sub.id,
    state: 'loading',
    vehicleNo: 'CG 07 BR 8810',
    tareKg: 12_460,
    plan: [{ orderLineId: l16!.id, plannedKg: 6_000 }, { orderLineId: l25!.id, plannedKg: 20_000 }],
  });
  const fresh = expectOk(await call(t, 'GET', `/v1/orders/${o.id}`, { token: rahul }), orderSchema);
  return { order: fresh, rahul };
}

/** Sets a company active or inactive (owner). */
async function setCompanyActive(t: ContractTarget, token: string, companyId: string, active: boolean) {
  const path = `/v1/companies/${companyId}`;
  const c = expectOk(await call(t, 'GET', path, { token }), companySchema);
  expectOk(await call(t, 'PATCH', path, { token, body: { version: c.version, active } }), companySchema);
}

/** Pandey order with a weighed truck (awaiting approval) planned on 16 mm that also carries 1.5 MT of 20 mm, a line not on its plan. */
async function pandeyWeighedOffPlan(t: ContractTarget) {
  const rahul = await tokenFor(t, PEOPLE.rahul);
  const o = expectOk(await createOrder(t, rahul, PANDEY), orderSchema, 201);
  const sub = o.subOrders[0]!;
  const [l16, l20] = sub.lines;
  await t.fixtures.addTruck({
    subOrderId: sub.id,
    state: 'weighed',
    vehicleNo: 'CG 04 MX 4410',
    tareKg: 12_000,
    plan: [{ orderLineId: l16!.id, plannedKg: 20_000 }],
    allocations: [
      { orderLineId: l16!.id, netKg: 19_000 },
      { orderLineId: l20!.id, netKg: 1_500 },
    ],
  });
  const fresh = expectOk(await call(t, 'GET', `/v1/orders/${o.id}`, { token: rahul }), orderSchema);
  return { order: fresh, rahul };
}

const shortClose = (t: ContractTarget, token: string, subId: string, version: number, cancelOpenTrucks = false) =>
  call(t, 'POST', `/v1/sub-orders/${subId}/short-close`, {
    idempotencyKey: newKey(),
    token,
    body: { reason: 'Customer stopped lifting', note: '', cancelOpenTrucks, version },
  });

export function register(factory: TargetFactory): void {
  describe('contract: order lifecycle', () => {
    const target = useTarget(factory);

    describe('edit limits (Review Focus 3)', () => {
      it('city staff: below dispatched → BELOW_DISPATCHED; rate of a dispatched line → LINE_RATE_LOCKED', async () => {
        const t = target();
        const { order } = await pandeyInProgress(t);
        const pooja = await tokenFor(t, PEOPLE.pooja);
        const base = editBody(order);
        const l16 = order.subOrders[0]!.lines[0]!.id;
        const below = expectError(
          await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: pooja, body: withLine(base, 0, { orderedKg: 28_000 }) }),
          409,
          'BELOW_DISPATCHED',
        );
        expect(below.details).toEqual({ lineId: l16 });
        expectError(
          await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: pooja, body: withLine(base, 0, { typedRate: 47_000 }) }),
          409,
          'LINE_RATE_LOCKED',
        );
      });

      it('owner may change that rate; nobody may go below dispatched', async () => {
        const t = target();
        const { order, rahul } = await pandeyInProgress(t);
        const base = editBody(order);
        expectError(
          await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: rahul, body: withLine(base, 0, { orderedKg: 28_000 }) }),
          409,
          'BELOW_DISPATCHED',
        );
        const ok = expectOk(
          await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: rahul, body: withLine(base, 0, { typedRate: 47_000 }) }),
          orderSchema,
        );
        expect(ok.subOrders[0]!.lines[0]).toMatchObject({ rate: 47_000, dispatchedKg: 28_400 });
        expect(ok.version).toBe(order.version + 1);
      });

      it('city staff changes undispatched lines and adds one; below dispatched + reserved only warns', async () => {
        const t = target();
        const { order } = await pandeyInProgress(t);
        const pooja = await tokenFor(t, PEOPLE.pooja);
        const body = withLine(editBody(order), 0, { orderedKg: 30_000 }); // 28.4 dispatched + 6 reserved
        body.subOrders[0]!.lines[2] = { ...body.subOrders[0]!.lines[2]!, orderedKg: 35_000, typedRate: 46_000 };
        body.subOrders[0]!.lines.push({
          id: undefined as unknown as string,
          productId: PR.tmt8,
          length: { value: 12, unit: 'm' },
          orderedKg: 10_000,
          typedRate: 46_200,
          overpricePerMt: 0,
        });
        const ok = expectOk(await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: pooja, body }), orderSchema);
        expect(ok.subOrders[0]!.lines.map((l) => l.orderedKg)).toEqual([30_000, 50_000, 35_000, 10_000]);
        expect(ok.warnings).toEqual([{ lineId: order.subOrders[0]!.lines[0]!.id, code: 'BELOW_RESERVED' }]);
      });

      it('an edit bumps the version of each sub-order whose lines it changed; a short close with the older one → 409 STALE', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, CANVAS_ORDER), orderSchema, 201);
        const [alp, brm] = o.subOrders;
        const edited = expectOk(
          await call(t, 'PATCH', `/v1/orders/${o.id}`, { idempotencyKey: newKey(), token: rahul, body: withLine(editBody(o), 0, { orderedKg: 26_000 }) }),
          orderSchema,
        );
        expect(edited.subOrders.map((s) => s.version)).toEqual([alp!.version + 1, brm!.version]);
        // The office still shows the sub-order as it was before the edit.
        expectError(await shortClose(t, rahul, alp!.id, alp!.version), 409, 'STALE');
        expectOk(await shortClose(t, rahul, alp!.id, edited.subOrders[0]!.version), orderSchema);
        // An edit that leaves the lines as they are bumps no sub-order.
        const now = expectOk(await call(t, 'GET', `/v1/orders/${o.id}`, { token: rahul }), orderSchema);
        const same = expectOk(
          await call(t, 'PATCH', `/v1/orders/${o.id}`, { idempotencyKey: newKey(), token: rahul, body: editBody(now) }),
          orderSchema,
        );
        expect(same.subOrders.map((s) => s.version)).toEqual(now.subOrders.map((s) => s.version));
      });

      it('a line a weighed truck carries but did not plan cannot be removed: 409 OPEN_TRUCKS, nothing changes', async () => {
        const t = target();
        const { order, rahul } = await pandeyWeighedOffPlan(t);
        const l20 = order.subOrders[0]!.lines[1]!;
        expect([l20.reservedKg, l20.dispatchedKg]).toEqual([0, 0]);
        const base = editBody(order);
        const without = { ...base, subOrders: [{ ...base.subOrders[0]!, lines: base.subOrders[0]!.lines.filter((l) => l.id !== l20.id) }] };
        const err = expectError(
          await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: rahul, body: without }),
          409,
          'OPEN_TRUCKS',
        );
        expect(err.details).toEqual({ lineId: l20.id });
        const after = expectOk(await call(t, 'GET', `/v1/orders/${order.id}`, { token: rahul }), orderSchema);
        expect(after.subOrders[0]!.lines.map((l) => l.id)).toEqual(order.subOrders[0]!.lines.map((l) => l.id));
        expect(after.version).toBe(order.version);
      });

      it('a stale version → 409 STALE and nothing changes', async () => {
        const t = target();
        const { order, rahul } = await pandeyInProgress(t);
        // Someone else saves first (version 1 → 2); this phone still holds version 1.
        expectOk(await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: rahul, body: editBody(order) }), orderSchema);
        const stale = withLine(editBody(order), 1, { orderedKg: 55_000 });
        expectError(await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: rahul, body: stale }), 409, 'STALE');
        const after = expectOk(await call(t, 'GET', `/v1/orders/${order.id}`, { token: rahul }), orderSchema);
        expect(after.subOrders[0]!.lines[1]!.orderedKg).toBe(50_000);
      });

      it('a line id repeated in the body → 422 VALIDATION at the repeat (same sub-order or another); nothing changes', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, CANVAS_ORDER), orderSchema, 201);
        const b = editBody(o);
        const [alp, brm] = b.subOrders;
        const first = alp!.lines[0]!;
        const cases: [EditBody, (string | number)[]][] = [
          // The same line twice in ALP, the second time with another quantity.
          [{ ...b, subOrders: [{ ...alp!, lines: [...alp!.lines, { ...first, orderedKg: 1_000 }] }, brm!] }, ['subOrders', 0, 'lines', 3, 'id']],
          // ALP's line also sent under BRM.
          [{ ...b, subOrders: [alp!, { ...brm!, lines: [...brm!.lines, { ...first }] }] }, ['subOrders', 1, 'lines', 1, 'id']],
        ];
        for (const [body, path] of cases) {
          const res = await call(t, 'PATCH', `/v1/orders/${o.id}`, { idempotencyKey: newKey(), token: rahul, body });
          expectError(res, 422, 'VALIDATION');
          const details = validationDetailsSchema.parse((res.body as { details: unknown }).details);
          expect(details.map((d) => d.path), path.join('.')).toEqual([path]);
        }
        const after = expectOk(await call(t, 'GET', `/v1/orders/${o.id}`, { token: rahul }), orderSchema);
        expect(after.version).toBe(o.version);
        expect(after.totals.orderedKg).toBe(o.totals.orderedKg);
      });
    });

    describe('short close (Review Focus 4)', () => {
      it('with a loading truck: first 409 OPEN_TRUCKS listing it; confirmed: trucks cancelled, sub-order short closed', async () => {
        const t = target();
        const { order, rahul } = await pandeyInProgress(t);
        const sub = order.subOrders[0]!;
        const err = expectError(await shortClose(t, rahul, sub.id, sub.version), 409, 'OPEN_TRUCKS');
        expect(openTrucksDetailsSchema.parse(err.details).trucks).toEqual([
          expect.objectContaining({ vehicleNo: 'CG 07 BR 8810', state: 'loading', tareKg: 12_460 }),
        ]);
        const closed = expectOk(await shortClose(t, rahul, sub.id, sub.version, true), orderSchema);
        const s = closed.subOrders[0]!;
        expect(s).toMatchObject({ status: 'short_closed', closeKind: 'short_close', closeReason: 'Customer stopped lifting', openTrucks: [] });
        expect(s.closedBy?.name).toBe('Rahul Mehta');
        expect(s.lines.map((l) => [l.closedKg, l.pendingKg, l.reservedKg])).toEqual([
          [11_600, 0, 0],
          [50_000, 0, 0],
          [30_000, 0, 0],
        ]);
        expect(closed.status).toBe('short_closed');
        expectError(await shortClose(t, rahul, sub.id, s.version, true), 409, 'ALREADY_CLOSED');
      });

      it('a completed sub-order (nothing pending) cannot be short closed', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, PANDEY), orderSchema, 201);
        const sub = o.subOrders[0]!;
        await t.fixtures.addTruck({
          subOrderId: sub.id,
          state: 'dispatched',
          vehicleNo: 'CG 04 PQ 7781',
          tareKg: 12_020,
          plan: sub.lines.map((l) => ({ orderLineId: l.id, plannedKg: l.orderedKg })),
          allocations: sub.lines.map((l) => ({ orderLineId: l.id, netKg: l.orderedKg })),
        });
        const fresh = expectOk(await call(t, 'GET', `/v1/orders/${o.id}`, { token: rahul }), orderSchema);
        expect(fresh.subOrders[0]!.status).toBe('completed');
        expectError(await shortClose(t, rahul, sub.id, fresh.subOrders[0]!.version), 409, 'ALREADY_CLOSED');
      });

      it('nothing dispatched → recorded as Cancelled, not Short closed', async () => {
        const t = target();
        const pooja = await tokenFor(t, PEOPLE.pooja);
        const o = expectOk(await createOrder(t, pooja, PANDEY), orderSchema, 201);
        const closed = expectOk(await shortClose(t, pooja, o.subOrders[0]!.id, o.subOrders[0]!.version), orderSchema);
        expect([closed.status, closed.subOrders[0]!.closeKind]).toEqual(['cancelled', 'cancel']);
      });

      it('reopen is owner only: Pooja 403, Rahul restores pending; reopening an open sub-order → NOT_CLOSED', async () => {
        const t = target();
        const { order, rahul } = await pandeyInProgress(t);
        const sub = order.subOrders[0]!;
        const closed = expectOk(await shortClose(t, rahul, sub.id, sub.version, true), orderSchema).subOrders[0]!;
        const pooja = await tokenFor(t, PEOPLE.pooja);
        const reopen = (token: string, version: number) =>
          call(t, 'POST', `/v1/sub-orders/${sub.id}/reopen`, { idempotencyKey: newKey(), token, body: { version } });
        expectError(await reopen(pooja, closed.version), 403, 'FORBIDDEN');
        const back = expectOk(await reopen(rahul, closed.version), orderSchema);
        expect(back.status).toBe('partly_dispatched');
        expect(back.subOrders[0]!.lines.map((l) => l.pendingKg)).toEqual([11_600, 50_000, 30_000]);
        expectError(await reopen(rahul, back.subOrders[0]!.version), 409, 'NOT_CLOSED');
      });

      it('reopen on a company deactivated since the close → 409 COMPANY_INACTIVE; reactivated, it reopens', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, PANDEY), orderSchema, 201);
        const sub = o.subOrders[0]!;
        const closed = expectOk(await shortClose(t, rahul, sub.id, sub.version), orderSchema).subOrders[0]!;
        await setCompanyActive(t, rahul, COMPANY.BRM, false);
        const reopen = () =>
          call(t, 'POST', `/v1/sub-orders/${sub.id}/reopen`, { idempotencyKey: newKey(), token: rahul, body: { version: closed.version } });
        expectError(await reopen(), 409, 'COMPANY_INACTIVE');
        const still = expectOk(await call(t, 'GET', `/v1/orders/${o.id}`, { token: rahul }), orderSchema);
        expect([still.subOrders[0]!.status, still.subOrders[0]!.version]).toEqual(['cancelled', closed.version]);
        await setCompanyActive(t, rahul, COMPANY.BRM, true);
        expect(expectOk(await reopen(), orderSchema).subOrders[0]!.status).toBe('open');
      });

      it('a closed sub-order cannot be edited until reopened (ORDER_LOCKED)', async () => {
        const t = target();
        const { order, rahul } = await pandeyInProgress(t);
        const sub = order.subOrders[0]!;
        const closed = expectOk(await shortClose(t, rahul, sub.id, sub.version, true), orderSchema);
        expectError(
          await call(t, 'PATCH', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: rahul, body: withLine(editBody(closed), 1, { orderedKg: 60_000 }) }),
          409,
          'ORDER_LOCKED',
        );
      });
    });

    describe('move quantity', () => {
      it('10 MT of ALP 12 mm to BRM: ALP line −10 MT, a matching BRM line +10 MT, order total unchanged', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, CANVAS_ORDER), orderSchema, 201);
        const from = o.subOrders[0]!.lines[0]!;
        const moved = expectOk(
          await call(t, 'POST', `/v1/orders/${o.id}/move-quantity`, {
            idempotencyKey: newKey(),
            token: rahul,
            body: { fromLineId: from.id, toCompanyId: COMPANY.BRM, kg: 10_000, version: o.version },
          }),
          orderSchema,
        );
        expect(moved.subOrders[0]!.lines[0]!.orderedKg).toBe(14_000);
        const brmLines = moved.subOrders[1]!.lines;
        expect(brmLines[1]).toMatchObject({ productId: PR.tmt12, length: { value: 12, unit: 'm' }, orderedKg: 10_000, rate: 46_000, overpricePerMt: 300 });
        expect(moved.totals.orderedKg).toBe(84_000);
        expect(moved.estimatedValue).toBe(o.estimatedValue);
        const acts = expectOk(
          await call(t, 'GET', `/v1/orders/${o.id}/activity`, { token: rahul }),
          z.array(activityEntrySchema),
        );
        expect(acts[0]).toMatchObject({ action: 'order.quantity_moved', actorName: 'Rahul Mehta', meta: { kg: 10_000 } });
      });

      it('more than available → MOVE_EXCEEDS_AVAILABLE with availableKg; a company that does not make it → 409', async () => {
        const t = target();
        const { order, rahul } = await pandeyInProgress(t);
        const l16 = order.subOrders[0]!.lines[0]!; // 40 ordered, 28.4 dispatched, 6 reserved → 5.6 available
        const move = (kg: number, toCompanyId: string) =>
          call(t, 'POST', `/v1/orders/${order.id}/move-quantity`, {
            idempotencyKey: newKey(),
            token: rahul,
            body: { fromLineId: l16.id, toCompanyId, kg, version: order.version },
          });
        const err = expectError(await move(6_000, COMPANY.ALP), 409, 'MOVE_EXCEEDS_AVAILABLE');
        expect(err.details).toEqual({ availableKg: 5_600 });
        expectError(await move(1_000, COMPANY.DAP), 409, 'PRODUCT_NOT_FOR_COMPANY');
        const ok = expectOk(await move(5_600, COMPANY.ALP), orderSchema);
        expect(ok.subOrders.map((s) => [s.suffix, s.companyCode])).toEqual([['A', 'BRM'], ['B', 'ALP']]);
      });
    });

    describe('move quantity: sub-order versions (Ruling R9)', () => {
      it('a move bumps the source and target sub-order versions; a short close with the older version → 409 STALE', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const billet = { productId: PR.billet, length: { value: 6, unit: 'm' }, orderedKg: 10_000, typedRate: null, overpricePerMt: 0 };
        const o = expectOk(
          await createOrder(t, rahul, {
            ...CANVAS_ORDER,
            subOrders: [
              { companyId: COMPANY.ALP, lines: [CANVAS_ORDER.subOrders[0]!.lines[0]!, billet] },
              CANVAS_ORDER.subOrders[1]!,
              { companyId: COMPANY.DAP, lines: [billet] },
            ],
          }),
          orderSchema,
          201,
        );
        const [alp, brm, dap] = o.subOrders;
        const move = (fromLineId: string, toCompanyId: string, kg: number, version: number) =>
          call(t, 'POST', `/v1/orders/${o.id}/move-quantity`, {
            idempotencyKey: newKey(),
            token: rahul,
            body: { fromLineId, toCompanyId, kg, version },
          });
        // 10 MT of ALP 12 mm into BRM's existing sub-order.
        const first = expectOk(await move(alp!.lines[0]!.id, COMPANY.BRM, 10_000, o.version), orderSchema);
        expect(first.subOrders.map((s) => [s.id, s.version])).toEqual([
          [alp!.id, alp!.version + 1],
          [brm!.id, brm!.version + 1],
          [dap!.id, dap!.version],
        ]);
        // The office still shows ALP and BRM as they were before the move.
        expectError(await shortClose(t, rahul, alp!.id, alp!.version), 409, 'STALE');
        expectError(await shortClose(t, rahul, brm!.id, brm!.version), 409, 'STALE');
        // 4 MT of ALP billet to GSL, which has no sub-order yet: a new one starts at version 1.
        const second = expectOk(await move(alp!.lines[1]!.id, COMPANY.GSL, 4_000, first.version), orderSchema);
        const gsl = second.subOrders.find((s) => s.companyId === COMPANY.GSL)!;
        expect(gsl.version).toBe(1);
        expect(second.subOrders.filter((s) => s.id !== gsl.id).map((s) => [s.id, s.version])).toEqual([
          [alp!.id, alp!.version + 2],
          [brm!.id, brm!.version + 1],
          [dap!.id, dap!.version],
        ]);
        expectError(await shortClose(t, rahul, alp!.id, first.subOrders[0]!.version), 409, 'STALE');
        expectOk(await shortClose(t, rahul, alp!.id, alp!.version + 2), orderSchema);
        expectOk(await shortClose(t, rahul, dap!.id, dap!.version), orderSchema);
      });
    });

    describe('move quantity: a line a weighed truck carries', () => {
      it('moving all of it away would remove it → 409 OPEN_TRUCKS; part of it moves', async () => {
        const t = target();
        const { order, rahul } = await pandeyWeighedOffPlan(t);
        const l20 = order.subOrders[0]!.lines[1]!; // 50 MT ordered, nothing reserved or dispatched
        const move = (kg: number, version: number) =>
          call(t, 'POST', `/v1/orders/${order.id}/move-quantity`, {
            idempotencyKey: newKey(),
            token: rahul,
            body: { fromLineId: l20.id, toCompanyId: COMPANY.ALP, kg, version },
          });
        const err = expectError(await move(50_000, order.version), 409, 'OPEN_TRUCKS');
        expect(err.details).toEqual({ lineId: l20.id });
        const ok = expectOk(await move(10_000, order.version), orderSchema);
        expect(ok.subOrders[0]!.lines[1]).toMatchObject({ id: l20.id, orderedKg: 40_000 });
      });
    });

    describe('activity scope', () => {
      it('a plant head sees no history about sub-orders outside their plants', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, CANVAS_ORDER), orderSchema, 201);
        const alp = o.subOrders.find((s) => s.companyId === COMPANY.ALP)!;
        const brm = o.subOrders.find((s) => s.companyId === COMPANY.BRM)!;
        const moved = expectOk(
          await call(t, 'POST', `/v1/orders/${o.id}/move-quantity`, {
            idempotencyKey: newKey(),
            token: rahul,
            body: { fromLineId: alp.lines[0]!.id, toCompanyId: COMPANY.BRM, kg: 1_000, version: o.version },
          }),
          orderSchema,
        );
        const brmNow = moved.subOrders.find((s) => s.id === brm.id)!;
        expectOk(await shortClose(t, rahul, brm.id, brmNow.version, true), orderSchema);
        const all = expectOk(await call(t, 'GET', `/v1/orders/${o.id}/activity`, { token: rahul }), z.array(activityEntrySchema));
        const aboutBrm = (e: { meta?: Record<string, unknown> }) => e.meta?.subOrderId === brm.id || e.meta?.toSubOrderId === brm.id;
        expect(all.filter(aboutBrm).map((e) => e.action)).toEqual(['order.sub_cancelled', 'order.quantity_moved']);
        const kavya = await tokenFor(t, PEOPLE.kavya);
        const seen = expectOk(await call(t, 'GET', `/v1/orders/${o.id}/activity`, { token: kavya }), z.array(activityEntrySchema));
        expect(seen.map((e) => e.action)).toContain('order.created');
        expect(seen.filter(aboutBrm)).toEqual([]);
        expect(seen.map((e) => e.action)).not.toContain('order.quantity_moved');
      });
    });

    describe('hard delete', () => {
      it('preview counts, typed confirmation, owner only; afterwards nothing is left', async () => {
        const t = target();
        const { order, rahul } = await pandeyInProgress(t);
        const preview = expectOk(await call(t, 'GET', `/v1/orders/${order.id}/delete-preview`, { token: rahul }), deletePreviewSchema);
        expect(preview).toEqual({ subOrders: 1, lines: 3, trucks: 2, dispatchedKg: 28_400, weighments: 3 });
        const del = (token: string, confirmNumber: string) =>
          call(t, 'DELETE', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token, body: { confirmNumber } });
        expectError(await del(await tokenFor(t, PEOPLE.pooja), order.number), 403, 'FORBIDDEN');
        expectError(await del(rahul, 'SO-2611-9999'), 409, 'CONFIRMATION_MISMATCH');
        expect((await del(rahul, ` ${order.number.toLowerCase()} `)).status).toBe(204);
        expectError(await call(t, 'GET', `/v1/orders/${order.id}`, { token: rahul }), 404, 'NOT_FOUND');
        expectError(await call(t, 'GET', `/v1/orders/${order.id}/activity`, { token: rahul }), 404, 'NOT_FOUND');
        // Its products are free to delete again: no line refers to them any more.
        expect((await call(t, 'DELETE', `/v1/products/${PR.tmt25}`, { token: rahul })).status).toBe(204);
      });

      it('with allowHardDeleteAfterDispatch off, an order with dispatches cannot be deleted', async () => {
        const t = target();
        const { order, rahul } = await pandeyInProgress(t);
        expect((await call(t, 'PATCH', '/v1/settings', { token: rahul, body: { allowHardDeleteAfterDispatch: false } })).status).toBe(200);
        expectError(
          await call(t, 'DELETE', `/v1/orders/${order.id}`, { idempotencyKey: newKey(), token: rahul, body: { confirmNumber: order.number } }),
          409,
          'HARD_DELETE_DISABLED',
        );
        const fresh = expectOk(await createOrder(t, rahul, PANDEY), orderSchema, 201);
        expect((await call(t, 'DELETE', `/v1/orders/${fresh.id}`, { idempotencyKey: newKey(), token: rahul, body: { confirmNumber: fresh.number } })).status).toBe(204);
      });
    });

    describe('order writes are idempotent (F3 carry-over d)', () => {
      /** Sends the same write twice with one key: the replay is the first answer, flagged. */
      async function twice(t: ContractTarget, method: 'PATCH' | 'POST' | 'DELETE', path: string, token: string, body: unknown) {
        const idempotencyKey = newKey();
        const first = await call(t, method, path, { token, idempotencyKey, body });
        const second = await call(t, method, path, { token, idempotencyKey, body });
        expect(first.status).toBeLessThan(300);
        expect(second.status).toBe(first.status);
        expect(second.body).toEqual(first.body);
        expect(second.headers['idempotent-replay']).toBe('true');
        expect(first.headers['idempotent-replay']).toBeUndefined();
        return first;
      }
      const actions = async (t: ContractTarget, token: string, orderId: string, action: string) =>
        expectOk(await call(t, 'GET', `/v1/orders/${orderId}/activity`, { token }), z.array(activityEntrySchema)).filter(
          (e) => e.action === action,
        );

      it('PATCH /v1/orders/:id: a versioned edit replayed is the same order, not STALE; one activity entry', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, CANVAS_ORDER), orderSchema, 201);
        const res = await twice(t, 'PATCH', `/v1/orders/${o.id}`, rahul, withLine(editBody(o), 0, { orderedKg: 26_000 }));
        expect(expectOk(res, orderSchema).version).toBe(o.version + 1);
        expect(await actions(t, rahul, o.id, 'order.edited')).toHaveLength(1);
      });

      it('short-close and reopen: each replayed once, one activity entry each', async () => {
        const t = target();
        const { order, rahul } = await pandeyInProgress(t);
        const sub = order.subOrders[0]!;
        const closed = expectOk(
          await twice(t, 'POST', `/v1/sub-orders/${sub.id}/short-close`, rahul, {
            reason: 'Customer stopped lifting',
            note: '',
            cancelOpenTrucks: true,
            version: sub.version,
          }),
          orderSchema,
        );
        expect(await actions(t, rahul, order.id, 'order.short_closed')).toHaveLength(1);
        await twice(t, 'POST', `/v1/sub-orders/${sub.id}/reopen`, rahul, { version: closed.subOrders[0]!.version });
        expect(await actions(t, rahul, order.id, 'order.reopened')).toHaveLength(1);
      });

      it('move-quantity replayed moves once', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, CANVAS_ORDER), orderSchema, 201);
        const from = o.subOrders[0]!.lines[0]!;
        const res = await twice(t, 'POST', `/v1/orders/${o.id}/move-quantity`, rahul, {
          fromLineId: from.id,
          toCompanyId: COMPANY.BRM,
          kg: 10_000,
          version: o.version,
        });
        expect(expectOk(res, orderSchema).subOrders[0]!.lines[0]!.orderedKg).toBe(14_000);
        const now = expectOk(await call(t, 'GET', `/v1/orders/${o.id}`, { token: rahul }), orderSchema);
        expect(now.subOrders[0]!.lines[0]!.orderedKg).toBe(14_000);
        expect(await actions(t, rahul, o.id, 'order.quantity_moved')).toHaveLength(1);
      });

      it('DELETE /v1/orders/:id replayed is 204 again, not 404', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, CANVAS_ORDER), orderSchema, 201);
        const res = await twice(t, 'DELETE', `/v1/orders/${o.id}`, rahul, { confirmNumber: o.number });
        expect(res.status).toBe(204);
        expectError(await call(t, 'GET', `/v1/orders/${o.id}`, { token: rahul }), 404, 'NOT_FOUND');
      });

      it('each of them needs an Idempotency-Key', async () => {
        const t = target();
        const rahul = await tokenFor(t, PEOPLE.rahul);
        const o = expectOk(await createOrder(t, rahul, CANVAS_ORDER), orderSchema, 201);
        const sub = o.subOrders[0]!;
        for (const [method, path, body] of [
          ['PATCH', `/v1/orders/${o.id}`, editBody(o)],
          ['POST', `/v1/sub-orders/${sub.id}/short-close`, { reason: 'Customer stopped lifting', note: '', cancelOpenTrucks: false, version: sub.version }],
          ['POST', `/v1/sub-orders/${sub.id}/reopen`, { version: sub.version }],
          ['POST', `/v1/orders/${o.id}/move-quantity`, { fromLineId: sub.lines[0]!.id, toCompanyId: COMPANY.BRM, kg: 1_000, version: o.version }],
          ['DELETE', `/v1/orders/${o.id}`, { confirmNumber: o.number }],
        ] as const)
          expectError(await call(t, method, path, { token: rahul, body }), 400, 'IDEMPOTENCY_KEY_REQUIRED');
      });
    });

    it('create keys are not shared across routes: duplicate with a create key is refused', async () => {
      const t = target();
      const rahul = await tokenFor(t, PEOPLE.rahul);
      const key = newKey();
      const o = expectOk(await call(t, 'POST', '/v1/orders', { token: rahul, idempotencyKey: key, body: CANVAS_ORDER }), orderSchema, 201);
      expectError(await call(t, 'POST', `/v1/orders/${o.id}/duplicate`, { token: rahul, idempotencyKey: key }), 422, 'VALIDATION');
    });
  });
}
