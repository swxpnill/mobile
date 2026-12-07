import type { Role, Session } from '@tonnage/shared';
import type { useRouter } from 'expo-router';
import { useSession } from '../../auth/session';
import { nextAccountRoute } from '../../nav/accountRoute';
import { firstTab } from '../../nav/tabs';

type Router = ReturnType<typeof useRouter>;

/** After entering a business from the account screens: that role's first tab, with no way back. */
export function landIn(router: Router, role: Role): void {
  router.replace(`/${firstTab(role)}`);
}

/**
 * Where the account screens send the person after the session changed (Check again, a decline):
 * one business → into it; else the next account screen.
 */
export async function routeOnward(router: Router, session: Session): Promise<void> {
  const next = nextAccountRoute(session);
  if (next.kind === 'tenant') {
    const m = session.tenants.find((x) => x.tenantId === next.tenantId);
    await useSession.getState().chooseTenant(next.tenantId);
    landIn(router, m?.role ?? 'owner');
    return;
  }
  router.replace(next.href);
}
