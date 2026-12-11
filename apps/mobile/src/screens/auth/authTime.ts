import { useEffect, useState } from 'react';

/** Whole minutes to wait, rounded up, never 0; undefined when the server gave no `Retry-After`. */
export function lockMinutes(retryAfterSeconds: number | undefined): number | undefined {
  return retryAfterSeconds === undefined
    ? undefined
    : Math.max(1, Math.ceil(retryAfterSeconds / 60));
}

/** Seconds left until `at` (ms), rounded up and never below 0: 10:00 at the send, 9:59 a second later. */
export function secondsUntil(at: number, now: number): number {
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/** 599 → "9:59", 30 → "0:30". */
export function mmss(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** `Date.now()`, refreshed every `intervalMs` while mounted (countdowns). */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
