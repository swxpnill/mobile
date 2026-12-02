import { describe, expect, it } from 'vitest';
import {
  type NotificationContent,
  type RecipientUser,
  NOTIFICATION_KINDS,
  deepLinkFor,
  isAllowedDeepLink,
  notificationSchema,
  pushMessageSchema,
  recipientsFor,
  renderNotification,
  tileFor,
} from './index.ts';

const ID = '019a4c00-0003-7000-8000-000000000001';
const ID2 = '019a4c00-0003-7000-8000-000000000002';
const AT = '2026-11-19T05:18:00.000Z'; // 10:48 IST

const users: RecipientUser[] = [
  { id: 'owner', role: 'owner', active: true, plantIds: [] },
  { id: 'pooja', role: 'city_staff', active: true, plantIds: [] },
  { id: 'anil', role: 'city_staff', active: true, plantIds: [] },
  { id: 'kavya', role: 'plant_head', active: true, plantIds: ['birchwood'] },
  { id: 'rohit', role: 'supervisor', active: true, plantIds: ['birchwood'] },
  { id: 'sameer', role: 'supervisor', active: true, plantIds: ['ashwood'] },
  { id: 'gone', role: 'owner', active: false, plantIds: [] },
];
const ids = (r: { userId: string }[]) => r.map((x) => x.userId);

describe('recipientsFor', () => {
  it('order created: owner and plant heads of the touched plants, never the actor or inactive people', () => {
    expect(ids(recipientsFor({ kind: 'order.created', actorId: 'pooja', plantIds: ['birchwood'] }, users))).toEqual(['owner', 'kavya']);
    expect(ids(recipientsFor({ kind: 'order.created', actorId: 'owner', plantIds: ['ashwood'] }, users))).toEqual([]);
  });

  it('truck assigned: plant head gets an alert, the plant’s supervisors a row plus a silent sync', () => {
    const r = recipientsFor({ kind: 'truck.assigned', actorId: 'pooja', plantIds: ['birchwood'] }, users);
    expect(r).toEqual([
      { userId: 'kavya', role: 'plant_head', delivery: 'alert' },
      { userId: 'rohit', role: 'supervisor', delivery: 'row-and-sync' },
    ]);
  });

  it('arrived (TON-57 Ruling 21): the plant head is alerted; owner and city staff get a row, no buzz; never supervisors', () => {
    const r = recipientsFor({ kind: 'truck.arrived', actorId: 'rohit', plantIds: ['birchwood'] }, users);
    expect(r).toEqual([
      { userId: 'owner', role: 'owner', delivery: 'row' },
      { userId: 'pooja', role: 'city_staff', delivery: 'row' },
      { userId: 'anil', role: 'city_staff', delivery: 'row' },
      { userId: 'kavya', role: 'plant_head', delivery: 'alert' },
    ]);
    // Another plant's head is not told; the owner arriving a truck is not told about it.
    expect(ids(recipientsFor({ kind: 'truck.arrived', actorId: 'owner', plantIds: ['ashwood'] }, users))).toEqual(['pooja', 'anil']);
  });

  it('weighed (TON-57): the approvers, owner and every city staff; never plant roles', () => {
    const r = recipientsFor({ kind: 'truck.weighed', actorId: 'rohit', plantIds: ['birchwood'] }, users);
    expect(r).toEqual([
      { userId: 'owner', role: 'owner', delivery: 'alert' },
      { userId: 'pooja', role: 'city_staff', delivery: 'alert' },
      { userId: 'anil', role: 'city_staff', delivery: 'alert' },
    ]);
  });

  it('dispatched (approved): owner, every city staff, the plant head; the plant’s supervisors by silent sync', () => {
    const r = recipientsFor({ kind: 'truck.dispatched', actorId: 'pooja', plantIds: ['birchwood'], orderCreatorId: 'pooja' }, users);
    expect(r).toEqual([
      { userId: 'owner', role: 'owner', delivery: 'alert' },
      { userId: 'anil', role: 'city_staff', delivery: 'alert' },
      { userId: 'kavya', role: 'plant_head', delivery: 'alert' },
      { userId: 'rohit', role: 'supervisor', delivery: 'row-and-sync' },
    ]);
  });

  it('money and attention kinds never reach plant roles', () => {
    expect(ids(recipientsFor({ kind: 'broker.payment_recorded', actorId: 'pooja', plantIds: ['birchwood'] }, users))).toEqual(['owner', 'anil']);
    expect(ids(recipientsFor({ kind: 'rejection.created', actorId: 'rohit', plantIds: ['birchwood'] }, users))).toEqual(['owner']);
    expect(ids(recipientsFor({ kind: 'orders.aged', actorId: 'system', plantIds: [] }, users))).toEqual(['owner', 'pooja', 'anil']);
  });

  it('over tolerance and short close follow the creator rule; short close also tells the plant head', () => {
    expect(ids(recipientsFor({ kind: 'order.over_tolerance', actorId: 'rohit', plantIds: ['birchwood'], orderCreatorId: 'pooja' }, users))).toEqual(['owner', 'pooja']);
    expect(ids(recipientsFor({ kind: 'order.short_closed', actorId: 'owner', plantIds: ['birchwood'], orderCreatorId: 'owner' }, users))).toEqual(['kavya']);
  });

  it('every kind has a row schema, so the server can store it', () => {
    expect(notificationSchema.options.map((o) => o.shape.kind.value).sort()).toEqual([...NOTIFICATION_KINDS].sort());
  });

  it('every kind is handled', () => {
    for (const kind of NOTIFICATION_KINDS) expect(() => recipientsFor({ kind, actorId: 'x', plantIds: [] }, users)).not.toThrow();
  });
});

const dispatched: NotificationContent = {
  kind: 'truck.dispatched',
  data: { truckId: ID, orderId: ID2, vehicleNo: 'CG 04 MK 2291', netKg: 24_180, partyName: 'Sunrise Traders', companyName: 'Alpha Ispat Pvt Ltd' },
};

const weighed: NotificationContent = {
  kind: 'truck.weighed',
  data: { truckId: ID, orderId: ID2, vehicleNo: 'CG 04 MK 2291', netKg: 24_180, partyName: 'Sunrise Traders', plantName: 'Birchwood' },
};

const arrived: NotificationContent = {
  kind: 'truck.arrived',
  data: { truckId: ID, orderId: ID2, vehicleNo: 'CG 10 GH 4471', plannedKg: 10_000, partyName: 'Sunrise Traders', plantName: 'Birchwood', arrivedAt: '2026-11-19T04:42:00.000Z' },
};

describe('renderNotification (board 37)', () => {
  it('arrived: the plant, what is planned, and when it arrived (not when the row was written)', () => {
    expect(renderNotification({ ...arrived, createdAt: AT }, 'mt')).toEqual({
      title: 'CG 10 GH 4471 arrived at Birchwood',
      body: '10.000 MT planned · Sunrise Traders · 10:12',
    });
    expect(renderNotification({ ...arrived, createdAt: AT }, 'kg').body).toBe('10,000 kg planned · Sunrise Traders · 10:12');
    expect(tileFor('truck.arrived')).toEqual({ icon: 'mapPin', tone: 'vi' });
  });

  it('weighed asks for approval, in the viewer’s unit', () => {
    expect(renderNotification({ ...weighed, createdAt: AT }, 'mt')).toEqual({
      title: 'CG 04 MK 2291 needs approval',
      body: '24.180 MT for Sunrise Traders · weighed at Birchwood · 10:48',
    });
    expect(renderNotification({ ...weighed, createdAt: AT }, 'kg').body).toBe('24,180 kg for Sunrise Traders · weighed at Birchwood · 10:48');
  });

  it('dispatched in MT and in kg, with the IST time', () => {
    expect(renderNotification({ ...dispatched, createdAt: AT }, 'mt')).toEqual({
      title: 'CG 04 MK 2291 dispatched',
      body: '24.180 MT to Sunrise Traders · Alpha · 10:48',
    });
    expect(renderNotification({ ...dispatched, createdAt: AT }, 'kg').body).toBe('24,180 kg to Sunrise Traders · Alpha · 10:48');
  });

  it('new order names the creator, party, quantity and units', () => {
    const r = renderNotification(
      { kind: 'order.created', data: { orderId: ID, orderNumber: 'SO-2611-0142', actorName: 'Pooja Kapoor', partyName: 'Sunrise Traders', orderedKg: 84_000, companyCodes: ['ALP', 'BRM'] }, createdAt: AT },
      'mt',
    );
    expect(r).toEqual({ title: 'New order SO-2611-0142', body: 'Pooja · Sunrise Traders · 84.000 MT · ALP + BRM' });
  });

  it('aged orders: singular and plural', () => {
    const aged = (count: number) => renderNotification({ kind: 'orders.aged', data: { count, days: 10, pendingKg: 186_400 }, createdAt: AT }, 'mt');
    expect(aged(1).title).toBe('1 order older than 10 days');
    expect(aged(6)).toEqual({ title: '6 orders older than 10 days', body: '186.400 MT still pending · tap to review' });
  });

  it('payment: due, and an advance when the broker is overpaid', () => {
    const pay = (dueRupees: number) =>
      renderNotification({ kind: 'broker.payment_recorded', data: { brokerId: ID, brokerName: 'R.K. Mehra', paidRupees: 40_000, dueRupees, mode: 'neft', actorName: 'Rahul Mehta' }, createdAt: AT }, 'mt');
    expect(pay(86_400)).toEqual({ title: '₹40,000 paid to R.K. Mehra', body: 'NEFT · recorded by Rahul · ₹86,400 still due' });
    expect(pay(-5_000).body).toBe('NEFT · recorded by Rahul · Advance ₹5,000');
    expect(pay(0).body).toBe('NEFT · recorded by Rahul · Nothing due');
  });

  it('over tolerance, short close, assigned and rejection', () => {
    const r = (c: NotificationContent) => renderNotification({ ...c, createdAt: AT }, 'mt');
    expect(r({ kind: 'order.over_tolerance', data: { orderId: ID, subOrderId: ID2, subOrderNumber: 'SO-2611-0142-A', partyName: 'Sunrise Traders', overKg: 180 } })).toEqual({
      title: 'Over-loaded by 0.180 MT',
      body: 'SO-2611-0142-A · Sunrise Traders · allowed',
    });
    expect(r({ kind: 'order.short_closed', data: { orderId: ID, subOrderNumber: 'SO-2610-0136-A', partyName: 'Gupta Hardware', closedKg: 11_800 } })).toEqual({
      title: 'SO-2610-0136-A short closed',
      body: '11.800 MT stopped · Gupta Hardware',
    });
    expect(r({ kind: 'truck.assigned', data: { truckId: ID, orderId: ID2, vehicleNo: 'CG 07 KL 3304', plannedKg: 10_000, partyName: 'Mittal Brokers', plantName: 'Birchwood' } }).body).toBe(
      '10.000 MT planned · Mittal Brokers · Birchwood',
    );
    expect(r({ kind: 'rejection.created', data: { rejectionId: ID, vehicleNo: 'CG 07 KL 3304', code: 'TRUCK_CANCELLED' } })).toEqual({
      title: 'Weight not accepted · CG 07 KL 3304',
      body: 'Truck was cancelled before this weight reached the server · Needs attention',
    });
  });

  it('every kind has a tile', () => {
    for (const kind of NOTIFICATION_KINDS) expect(tileFor(kind).icon).toBeTruthy();
    expect(tileFor('truck.dispatched')).toEqual({ icon: 'check', tone: 'gr' });
  });
});

describe('deep links', () => {
  it('per kind and role', () => {
    const assigned: NotificationContent = { kind: 'truck.assigned', data: { truckId: ID, orderId: ID2, vehicleNo: 'X', plannedKg: 1, partyName: 'P', plantName: 'S' } };
    expect(deepLinkFor(assigned, 'supervisor')).toBe('/tasks');
    expect(deepLinkFor(assigned, 'plant_head')).toBe(`/trucks/${ID}`);
    expect(deepLinkFor(dispatched, 'owner')).toBe(`/trucks/${ID}`);
    expect(deepLinkFor(dispatched, 'supervisor')).toBe('/done');
    expect(deepLinkFor(weighed, 'city_staff')).toBe(`/trucks/${ID}`);
    expect(deepLinkFor(arrived, 'plant_head')).toBe(`/trucks/${ID}`);
    expect(deepLinkFor(arrived, 'owner')).toBe(`/trucks/${ID}`);
    expect(isAllowedDeepLink('/done')).toBe(true);
    expect(deepLinkFor({ kind: 'orders.aged', data: { count: 2, days: 10, pendingKg: 1 } }, 'owner')).toBe('/orders?aged=1');
    expect(deepLinkFor({ kind: 'rejection.created', data: { rejectionId: ID, vehicleNo: 'X', code: 'TARE_CONFLICT' } }, 'owner')).toBe('/attention');
  });

  it('every link it makes is allowed, and nothing else is', () => {
    for (const ok of [`/orders/${ID}`, `/trucks/${ID}`, `/parties/${ID}`, '/orders?aged=1', '/tasks', '/attention', '/notifications']) {
      expect(isAllowedDeepLink(ok)).toBe(true);
    }
    for (const bad of ['https://evil.example', '//evil', '/users', `/orders/${ID}/../users`, '/orders/not-an-id', `/orders/${ID}?x=1`, '', 'tasks', '/orders?aged=1&x=2']) {
      expect(isAllowedDeepLink(bad)).toBe(false);
    }
  });
});

describe('schemas', () => {
  it('parses a stored notification and rejects unknown kinds or a mismatched payload', () => {
    const row = { id: ID, ...dispatched, deepLink: `/trucks/${ID}`, readAt: null, createdAt: AT };
    expect(notificationSchema.parse(row)).toEqual(row);
    expect(notificationSchema.safeParse({ ...row, kind: 'nope' }).success).toBe(false);
    expect(notificationSchema.safeParse({ ...row, kind: 'orders.aged' }).success).toBe(false);
    expect(notificationSchema.safeParse({ ...row, data: { ...dispatched.data, netKg: 1.5 } }).success).toBe(false);
  });

  it('push messages: alert carries a notification, sync carries nothing to show', () => {
    expect(pushMessageSchema.parse({ token: 'mock:dev-1', message: { type: 'sync', reason: 'tasks' } }).message.type).toBe('sync');
    expect(pushMessageSchema.safeParse({ token: 'mock:dev-1', message: { type: 'alert' } }).success).toBe(false);
  });
});
