import { verifyResponseSchema } from '@tonnage/shared';
import { useSession } from '../src/auth/session';
import { nextAccountRoute } from '../src/nav/accountRoute';

/**
 * What the Verify screen does with a verify answer (TON-62): sign the person in, then enter their
 * business when they have exactly one. Several businesses, an invitation or none leave the session
 * at `person` (the account screens' job).
 */
export async function enterAfterVerify(body: unknown): Promise<void> {
  const v = verifyResponseSchema.parse(body);
  const next = nextAccountRoute(v.session);
  if (next.kind === 'tenant') await useSession.getState().signInTo(v, next.tenantId);
  else await useSession.getState().signIn(v);
}
