import {
  type SetupFacts,
  type SetupStatus,
  type SetupStepKey,
  membershipStatus,
  setupSkipBodySchema,
  setupStatus,
} from '@tonnage/shared';
import { toIso } from '../clock.ts';
import { route, type RouteDef } from '../router.ts';
import type { MockState, TenantRec } from '../store.ts';
import { authed, logActivity } from '../views.ts';

const byCreated = <T extends { createdAt: string }>(a: T, b: T) =>
  a.createdAt.localeCompare(b.createdAt);

/** Counts of the business's active records for the setup guide (spec §3.2). */
export function setupFacts(
  state: MockState,
  tenantId: string,
  callerUserId: string,
  now: number,
): SetupFacts {
  const mine = <T extends { tenantId: string }>(list: T[]) =>
    list.filter((x) => x.tenantId === tenantId);
  const companies = mine(state.companies)
    .filter((c) => c.active)
    .sort(byCreated);
  const plants = mine(state.plants)
    .filter((p) => p.active)
    .sort(byCreated);
  const parties = mine(state.parties).filter((p) => p.active);
  const orders = mine(state.orders).sort(byCreated);
  const teammates = mine(state.users).filter((u) => {
    if (u.id === callerUserId) return false;
    const s = membershipStatus(u, now);
    return s === 'active' || s === 'invited';
  });
  return {
    companies: companies.map((c) => ({ name: c.name, code: c.code })),
    plants: plants.map((p) => ({ name: p.name, location: p.location })),
    products: mine(state.products).filter((p) => p.active).length,
    customers: parties.filter((p) => p.type === 'customer').length,
    brokers: parties.filter((p) => p.type === 'broker').length,
    transporters: parties.filter((p) => p.type === 'transporter').length,
    teammates: teammates.length,
    firstOrderNumber: orders[0]?.number ?? null,
  };
}

function statusFor(state: MockState, tenant: TenantRec, userId: string, now: number): SetupStatus {
  return setupStatus(setupFacts(state, tenant.id, userId, now), {
    offered: (tenant.createdByPersonId ?? null) !== null,
    dismissed: (tenant.setupDismissedAt ?? null) !== null,
    skipped: tenant.setupSkipped ?? [],
  });
}

/** TON-62 PR 3a: the owner's setup guide (`GET /v1/setup` and its four writes). */
export const setupRoutes: RouteDef[] = [
  route('GET', '/v1/setup', {
    action: 'settings.manage',
    async handler(ctx) {
      const a = authed(ctx);
      return { body: statusFor(ctx.state, a.tenant, a.user.id, ctx.now) };
    },
  }),

  route('POST', '/v1/setup/skip', {
    action: 'settings.manage',
    idempotent: true,
    transactional: true,
    body: setupSkipBodySchema,
    async handler(ctx) {
      const a = authed(ctx);
      const skipped = new Set<SetupStepKey>(a.tenant.setupSkipped ?? []);
      if (!skipped.has(ctx.body.step)) {
        skipped.add(ctx.body.step);
        a.tenant.setupSkipped = [...skipped];
        logActivity(ctx.state, a, ctx.now, {
          entityType: 'tenant',
          entityId: a.tenant.id,
          action: 'setup.step_skipped',
          meta: { step: ctx.body.step },
        });
      }
      return { body: statusFor(ctx.state, a.tenant, a.user.id, ctx.now) };
    },
  }),

  route('POST', '/v1/setup/unskip', {
    action: 'settings.manage',
    idempotent: true,
    transactional: true,
    body: setupSkipBodySchema,
    async handler(ctx) {
      const a = authed(ctx);
      const before = a.tenant.setupSkipped ?? [];
      if (before.includes(ctx.body.step)) {
        a.tenant.setupSkipped = before.filter((s) => s !== ctx.body.step);
        logActivity(ctx.state, a, ctx.now, {
          entityType: 'tenant',
          entityId: a.tenant.id,
          action: 'setup.step_unskipped',
          meta: { step: ctx.body.step },
        });
      }
      return { body: statusFor(ctx.state, a.tenant, a.user.id, ctx.now) };
    },
  }),

  route('POST', '/v1/setup/dismiss', {
    action: 'settings.manage',
    idempotent: true,
    transactional: true,
    async handler(ctx) {
      const a = authed(ctx);
      if ((a.tenant.setupDismissedAt ?? null) === null) {
        a.tenant.setupDismissedAt = toIso(ctx.now);
        logActivity(ctx.state, a, ctx.now, {
          entityType: 'tenant',
          entityId: a.tenant.id,
          action: 'setup.dismissed',
        });
      }
      return { body: statusFor(ctx.state, a.tenant, a.user.id, ctx.now) };
    },
  }),

  route('POST', '/v1/setup/show', {
    action: 'settings.manage',
    idempotent: true,
    transactional: true,
    async handler(ctx) {
      const a = authed(ctx);
      if ((a.tenant.setupDismissedAt ?? null) !== null) {
        a.tenant.setupDismissedAt = null;
        logActivity(ctx.state, a, ctx.now, {
          entityType: 'tenant',
          entityId: a.tenant.id,
          action: 'setup.shown',
        });
      }
      return { body: statusFor(ctx.state, a.tenant, a.user.id, ctx.now) };
    },
  }),
];
