import { type Role, lockNeed } from '@tonnage/shared';
import { onSignedIn, useSession } from '../session';
import { readNeed, rememberPerson, writeNeed } from './storage';
import { useUnlock } from './store';

/** The parts of a session (`GET /v1/session`, the verify answer) the lock needs. */
export interface SessionForLock {
  person: { mobile: string; name: string | null };
  tenants: { role: Role }[];
}

/**
 * Remembers who is on this phone and the strictest lock rule over their businesses (TON-62 PR 2).
 * The full session can loosen the rule (a business was left); see `tightenFor` for a single role.
 */
export async function rememberSession(s: SessionForLock): Promise<void> {
  await rememberPerson({ name: s.person.name, mobile: s.person.mobile });
  const before = await readNeed();
  const need = lockNeed(s.tenants.map((t) => t.role));
  await writeNeed(need);
  if (need !== before) recheckWhileIn();
}

// Every sign-in with a verify answer remembers who it is and the rule (registered once, on import).
onSignedIn((s) => rememberSession(s));

/** A role seen in one business (e.g. `/v1/me`): can only make the rule stricter, never looser. */
export async function tightenFor(role: Role): Promise<void> {
  if (lockNeed([role]) === 'phone_lock_required' && (await readNeed()) !== 'phone_lock_required') {
    await writeNeed('phone_lock_required');
    recheckWhileIn();
  }
}

/** The rule changed while the person is in the app: a lockless phone may now need a lock or a PIN. */
function recheckWhileIn(): void {
  const { status } = useSession.getState();
  if (status === 'signedIn' || status === 'person') void useUnlock.getState().checkSetup();
}
