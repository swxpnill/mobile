import { CONFIRM_VALID_MS, type Role, lockNeed } from '@tonnage/shared';
import { useCallback } from 'react';
import { useMe } from '../../api/hooks/me';
import { useSession } from '../session';
import { authenticateWithPhone } from './phoneLock';

let confirmedAt: number | null = null;

/** Closes the 2-minute window (on lock and sign-out, and in tests). */
export function resetConfirmWindow(): void {
  confirmedAt = null;
}

useSession.subscribe((s, prev) => {
  if (s.status !== prev.status && (s.status === 'locked' || s.status === 'signedOut')) resetConfirmWindow();
});

/**
 * Canvas 60 (TON-62 PR 2): before a risky action, owner and city staff prove it is them with the
 * phone's own lock (they always have one). A success covers further risky actions for 2 minutes.
 * Other roles are not asked: none of the guarded actions are theirs, and the server's permission
 * checks are unchanged. This guards a borrowed, unlocked phone, not a hostile client.
 */
export async function confirmIdentity(role: Role, reason: string): Promise<boolean> {
  if (lockNeed([role]) !== 'phone_lock_required') return true;
  if (confirmedAt !== null && Date.now() - confirmedAt < CONFIRM_VALID_MS) return true;
  const r = await authenticateWithPhone(reason);
  if (r !== 'ok') return false;
  confirmedAt = Date.now();
  return true;
}

/** `confirm(reason)` for the signed-in role; resolves false when the person cancels. */
export function useConfirmIdentity(): (reason: string) => Promise<boolean> {
  const role = useMe().data?.role;
  // Unknown role (no profile yet): ask, as the strict roles would be asked.
  return useCallback((reason: string) => confirmIdentity(role ?? 'owner', reason), [role]);
}
