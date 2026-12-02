import type { Session } from '@tonnage/shared';

export type AccountRoute =
  | { kind: 'tenant'; tenantId: string }
  | { kind: 'route'; href: '/invitations' | '/choose-business' | '/new-here' };

/**
 * Where a signed-in person goes next (TON-62): a pending invitation first; then several businesses
 * → Choose business (the last used one is marked there, never entered silently); exactly one →
 * straight into it; none → New here. `lastTenantId` is for the chooser; it does not skip it.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the chooser marks it; the rule never skips the chooser
export function nextAccountRoute(session: Session, _lastTenantId?: string): AccountRoute {
  if (session.invitations.length > 0) return { kind: 'route', href: '/invitations' };
  if (session.tenants.length > 1) return { kind: 'route', href: '/choose-business' };
  const only = session.tenants[0];
  if (only) return { kind: 'tenant', tenantId: only.tenantId };
  return { kind: 'route', href: '/new-here' };
}
