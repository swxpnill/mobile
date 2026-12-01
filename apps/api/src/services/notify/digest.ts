import { agedCutoff, istDateOf, plantScope } from '@tonnage/shared';
import { and, asc, eq, lte } from 'drizzle-orm';
import { type Db, type Tx, withTenant } from '../../db/client.ts';
import { digestRuns, orders, users } from '../../db/schema/index.ts';
import { loadAuthedUser } from '../../http/auth-hook.ts';
import { toOrderSummary } from '../../views/orders.ts';
import { loadOrderGraph, orderViewCtx } from '../orderGraph.ts';
import { loadSettings } from '../settings.ts';
import { deliver } from './deliver.ts';
import { kickOutbox } from './kick.ts';

/** F5 Ruling 6: the aged-orders digest runs from 09:00 IST. */
const DIGEST_FROM_IST_MINUTE = 9 * 60;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const IST_OFFSET_MS = 330 * MINUTE;

const istMinuteOf = (now: number) => Math.floor(((now + IST_OFFSET_MS) % DAY) / MINUTE);

/** The mock's `agedOrders`: every order of the tenant as the active owner sees it, aged ones counted. */
export async function agedOrders(tx: Tx, tenantId: string, now: number): Promise<{ count: number; pendingKg: number }> {
  const [owner] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.role, 'owner'), eq(users.active, true)))
    .orderBy(asc(users.createdAt), asc(users.id))
    .limit(1);
  const user = owner ? await loadAuthedUser(tx, { userId: owner.id, tenantId, deviceId: '' }) : null;
  if (!user) return { count: 0, pendingKg: 0 };
  const settings = await loadSettings(tx, tenantId);
  // Only orders old enough can be aged; the shared rule decides the rest, as on the order list.
  const candidates = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), lte(orders.createdAt, new Date(agedCutoff(now, settings.agedOrderDays)))));
  if (candidates.length === 0) return { count: 0, pendingKg: 0 };
  const graphs = await loadOrderGraph(
    tx,
    candidates.map((c) => c.id),
  );
  const view = await orderViewCtx(tx, user, plantScope(user), now, graphs.values());
  let count = 0;
  let pendingKg = 0;
  for (const g of graphs.values()) {
    const s = toOrderSummary(g, view);
    if (!s.isAged) continue;
    count += 1;
    pendingKg += s.totals.pendingKg;
  }
  return { count, pendingKg };
}

/**
 * The aged-orders digest (Ruling 6): once per tenant per IST day, from 09:00 IST. The day is claimed
 * in `digest_runs`; whoever loses the claim writes nothing. Returns true when this call claimed the
 * day (with or without aged orders to tell).
 */
export async function runDailyDigest(tx: Tx, tenantId: string, now: number): Promise<boolean> {
  if (istMinuteOf(now) < DIGEST_FROM_IST_MINUTE) return false;
  const claimed = await tx
    .insert(digestRuns)
    .values({ tenantId, istDate: istDateOf(now), createdAt: new Date(now) })
    .onConflictDoNothing()
    .returning({ tenantId: digestRuns.tenantId });
  if (claimed.length === 0) return false;
  const aged = await agedOrders(tx, tenantId, now);
  if (aged.count === 0) return true;
  const days = (await loadSettings(tx, tenantId)).agedOrderDays;
  await deliver(
    tx,
    { tenantId, actorId: 'system', now, afterCommit: null },
    {
      orderId: null,
      event: { kind: 'orders.aged', actorId: 'system', plantIds: [] },
      dataFor: () => ({ count: aged.count, days, pendingKg: aged.pendingKg }),
    },
  );
  return true;
}

/** Per process: the IST day each tenant's digest is settled for, so later requests skip the DB. */
const settled = new WeakMap<Db, Map<string, string>>();

/**
 * The lazy trigger (Ruling 6a), also run per tenant by the 09:00 schedule (Task 8): the digest in a
 * transaction of its own, then a kick of the outbox once it has committed.
 */
export async function maybeRunDigest(db: Db, tenantId: string, now: number): Promise<boolean> {
  if (istMinuteOf(now) < DIGEST_FROM_IST_MINUTE) return false;
  const today = istDateOf(now);
  let byTenant = settled.get(db);
  if (!byTenant) settled.set(db, (byTenant = new Map()));
  if (byTenant.get(tenantId) === today) return false;
  const ran = await withTenant(db, tenantId, (tx) => runDailyDigest(tx, tenantId, now));
  byTenant.set(tenantId, today);
  if (ran) kickOutbox();
  return ran;
}
