import { type SetupFacts, type SetupStatus, membershipStatus, setupStatus } from '@tonnage/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import {
  companies,
  orders,
  parties,
  plants,
  products,
  tenants,
  users,
} from '../db/schema/index.ts';

/**
 * The counts the setup guide needs (TON-62 PR 3a, spec §3.2), read in the caller's tenant
 * transaction: RLS scopes every table but `tenants`, which is named explicitly.
 */
export async function loadSetupFacts(
  tx: Tx,
  tenantId: string,
  callerUserId: string,
  now: number,
): Promise<SetupFacts> {
  const cos = await tx
    .select({ name: companies.name, code: companies.code })
    .from(companies)
    .where(eq(companies.active, true))
    .orderBy(asc(companies.createdAt), asc(companies.id));
  const pls = await tx
    .select({ name: plants.name, location: plants.location })
    .from(plants)
    .where(eq(plants.active, true))
    .orderBy(asc(plants.createdAt), asc(plants.id));
  const [prod] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(products)
    .where(eq(products.active, true));
  const byType = await tx
    .select({ type: parties.type, n: sql<number>`count(*)::int` })
    .from(parties)
    .where(eq(parties.active, true))
    .groupBy(parties.type);
  const members = await tx
    .select({
      id: users.id,
      active: users.active,
      joinedAt: users.joinedAt,
      declinedAt: users.declinedAt,
      invitedAt: users.invitedAt,
    })
    .from(users);
  const [first] = await tx
    .select({ number: orders.number })
    .from(orders)
    .orderBy(asc(orders.createdAt), asc(orders.id))
    .limit(1);
  const count = (t: string) => byType.find((r) => r.type === t)?.n ?? 0;
  const iso = (d: Date | null) => (d === null ? null : d.toISOString());
  const teammates = members.filter((m) => {
    if (m.id === callerUserId) return false;
    const s = membershipStatus(
      {
        active: m.active,
        joinedAt: iso(m.joinedAt),
        declinedAt: iso(m.declinedAt),
        invitedAt: m.invitedAt.toISOString(),
      },
      now,
    );
    return s === 'active' || s === 'invited';
  }).length;
  void tenantId;
  return {
    companies: cos,
    plants: pls,
    products: prod?.n ?? 0,
    customers: count('customer'),
    brokers: count('broker'),
    transporters: count('transporter'),
    teammates,
    firstOrderNumber: first?.number ?? null,
  };
}

/** The business's guide state: offered when created by sign-up; hidden and skipped as stored. */
export async function loadSetupStatus(
  tx: Tx,
  tenantId: string,
  callerUserId: string,
  now: number,
): Promise<SetupStatus> {
  const [t] = await tx
    .select({
      createdBy: tenants.createdByPersonId,
      dismissedAt: tenants.setupDismissedAt,
      skipped: tenants.setupSkipped,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  if (!t) throw new Error(`loadSetupStatus: no tenant ${tenantId}`);
  const facts = await loadSetupFacts(tx, tenantId, callerUserId, now);
  return setupStatus(facts, {
    offered: t.createdBy !== null,
    dismissed: t.dismissedAt !== null,
    skipped: t.skipped.filter((s): s is 'partners' | 'team' => s === 'partners' || s === 'team'),
  });
}

/** Writes the stored part (skips, hidden), locking the tenant row first so two writes never race. */
export async function updateSetupStored(
  tx: Tx,
  tenantId: string,
  now: number,
  change: (cur: {
    dismissedAt: Date | null;
    skipped: string[];
  }) => { dismissedAt: Date | null; skipped: string[] } | null,
): Promise<boolean> {
  const [cur] = await tx
    .select({ dismissedAt: tenants.setupDismissedAt, skipped: tenants.setupSkipped })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for('update');
  if (!cur) throw new Error(`updateSetupStored: no tenant ${tenantId}`);
  const next = change(cur);
  if (next === null) return false;
  await tx
    .update(tenants)
    .set({
      setupDismissedAt: next.dismissedAt,
      setupSkipped: next.skipped,
      updatedAt: new Date(now),
    })
    .where(and(eq(tenants.id, tenantId)));
  return true;
}
