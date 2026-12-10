import type { Role, Session, VerifyResponse } from '@tonnage/shared';
import type { useRouter } from 'expo-router';
import { setLastEmail } from '../../auth/lastEmail';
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

/** A number with no business and no pending invitation: the sign-up creates its first business. */
export function isNewPerson(verified: VerifyResponse): boolean {
  return verified.session.tenants.length === 0 && verified.session.invitations.length === 0;
}

/**
 * After a sign-in was accepted (email login or code, or sign-up for an account that already exists): one
 * business → straight in; otherwise the account screens (invitations, Choose business, New here).
 */
export async function completeVerify(router: Router, verified: VerifyResponse): Promise<void> {
  // Prefills Sign in next time (TON-65). Never the password; best effort, never blocks signing in.
  const email = verified.session.person.email;
  if (email) await setLastEmail(email);
  const next = nextAccountRoute(verified.session);
  if (next.kind === 'tenant') {
    await useSession.getState().signInTo(verified, next.tenantId);
    router.replace('/');
  } else {
    await useSession.getState().signIn(verified);
    router.replace(next.href);
  }
}
