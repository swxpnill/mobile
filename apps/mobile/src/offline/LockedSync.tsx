import { useSync } from './useSync';

/**
 * Runs the sync loop while a cold start sits on the lock screen (no app screens are mounted yet).
 * Once unlocked, the signed-in layout runs it instead. TON-62 PR 2.
 */
export function LockedSync() {
  useSync();
  return null;
}
