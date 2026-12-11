import { toIso } from './clock.ts';
import type { MockState } from './store.ts';

export type EmailKind = 'verify' | 'reset' | 'exists' | 'password_changed';

/** An email the mock "sent". Dev only: Demo tools read the latest code from it. */
export interface SentEmail {
  to: string;
  kind: EmailKind;
  code?: string;
  at: string;
}

const KEEP = 50;

/** Records a sent email (newest last); nothing is logged to the console. */
export function sendEmail(state: MockState, to: string, kind: EmailKind, now: number, code?: string): void {
  state.emailOutbox.push({ to, kind, ...(code ? { code } : {}), at: toIso(now) });
  if (state.emailOutbox.length > KEEP) state.emailOutbox.splice(0, state.emailOutbox.length - KEEP);
}

/** The newest email with a code, to anyone (Demo tools), or null. */
export function latestCode(state: MockState): SentEmail | null {
  for (let i = state.emailOutbox.length - 1; i >= 0; i -= 1) {
    const m = state.emailOutbox[i];
    if (m?.code) return { ...m };
  }
  return null;
}

/** The newest email sent to `to` (already normalised), or null. */
export function lastEmail(state: MockState, to: string): SentEmail | null {
  for (let i = state.emailOutbox.length - 1; i >= 0; i -= 1) {
    const m = state.emailOutbox[i];
    if (m && m.to === to) return { ...m };
  }
  return null;
}
