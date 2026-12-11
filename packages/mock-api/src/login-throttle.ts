import { MINUTE, SECOND, fromIso, toIso } from './clock.ts';
import { ApiError } from './errors.ts';
import type { MockState } from './store.ts';

export const MAX_LOGIN_FAILURES = 10;
export const LOGIN_LOCK_MS = 15 * MINUTE;

/** Failed-login counter per normalised email, kept for unknown emails too so nothing is revealed. */
export interface LoginThrottleRec {
  failures: number;
  lockedUntil: string | null;
}

const retryAfter = (ms: number) => ({ 'retry-after': String(Math.max(1, Math.ceil(ms / SECOND))) });

const locked = (ms: number) => new ApiError(423, 'LOGIN_LOCKED').withHeaders(retryAfter(ms));

/** Refuses while the email is locked (a refused try changes nothing, so it never extends the lock); clears an ended lock. */
export function assertNotLocked(state: MockState, email: string, now: number): void {
  const rec = state.loginThrottle[email];
  if (!rec || rec.lockedUntil === null) return;
  const until = fromIso(rec.lockedUntil);
  if (now >= until) {
    delete state.loginThrottle[email];
    return;
  }
  throw locked(until - now);
}

/** Counts one failure and throws: 401 with the tries left, or 423 on the 10th. */
export function failLogin(state: MockState, email: string, now: number): never {
  const rec = (state.loginThrottle[email] ??= { failures: 0, lockedUntil: null });
  rec.failures += 1;
  if (rec.failures >= MAX_LOGIN_FAILURES) {
    rec.lockedUntil = toIso(now + LOGIN_LOCK_MS);
    throw locked(LOGIN_LOCK_MS);
  }
  throw new ApiError(401, 'INVALID_CREDENTIALS', { triesLeft: MAX_LOGIN_FAILURES - rec.failures });
}

export function clearLoginThrottle(state: MockState, email: string): void {
  delete state.loginThrottle[email];
}
