import { hmac } from '@noble/hashes/hmac.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { MINUTE, SECOND, fromIso, toIso } from './clock.ts';
import { ApiError } from './errors.ts';
import { sendEmail } from './email-outbox.ts';
import { timingSafeEqualStrings } from './password.ts';
import type { MockState } from './store.ts';

export type CodePurpose = 'verify' | 'reset';

/** Dev and test: every email code is this (the API's `DEV_EMAIL_CODE`). */
export const DEV_EMAIL_CODE = '123456';
export const RESEND_AFTER_SECONDS = 30;
export const CODE_TTL_MS = 10 * MINUTE;
export const MAX_CODE_ATTEMPTS = 5;

/** One live code per (email, purpose); only its keyed hash is stored. */
export interface EmailCodeRec {
  email: string;
  purpose: CodePurpose;
  codeHash: string;
  expiresAt: string;
  attempts: number;
  usedAt: string | null;
  sentAt: string;
  /** Verify codes: the phone whose request caused the send (register, or a right-password login); only it may use the code. */
  deviceId: string | null;
}

const enc = new TextEncoder();

/** A uniform integer in [0, n) from the platform CSPRNG (no Node `crypto`: the mock also runs in the app). */
function randomInt(n: number): number {
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  for (;;) {
    const b = randomBytes(4);
    const v = ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0;
    if (v < limit) return v % n;
  }
}
const hashCode = (state: MockState, email: string, purpose: CodePurpose, code: string) =>
  bytesToHex(hmac(sha256, enc.encode(state.codeSecret), enc.encode(`${purpose}\n${email}\n${code}`)));

const windowKey = (email: string, purpose: CodePurpose) => `${purpose}:${email}`;

/**
 * True while a send for (email, purpose) is inside its 30 s window. The window is kept per email
 * whether or not an account exists, so known and unknown emails answer alike.
 */
export function inSendWindow(state: MockState, email: string, purpose: CodePurpose, now: number): boolean {
  const at = state.emailSendAt[windowKey(email, purpose)];
  return at !== undefined && now - fromIso(at) < RESEND_AFTER_SECONDS * SECOND;
}

/** Seconds left of the window (at least 1 while it is open). */
export function windowLeftSeconds(state: MockState, email: string, purpose: CodePurpose, now: number): number {
  const at = state.emailSendAt[windowKey(email, purpose)];
  if (at === undefined) return 0;
  return Math.max(0, Math.ceil((RESEND_AFTER_SECONDS * SECOND - (now - fromIso(at))) / SECOND));
}

/** Opens the window without sending (unknown emails, accounts that get no code). */
export function markSendWindow(state: MockState, email: string, purpose: CodePurpose, now: number): void {
  state.emailSendAt[windowKey(email, purpose)] = toIso(now);
}

/** Issues a code for (email, purpose), replacing any live one, and "emails" it. */
export function issueCode(
  state: MockState,
  email: string,
  purpose: CodePurpose,
  now: number,
  deviceId: string | null = null,
): void {
  state.emailCodes = state.emailCodes.filter((c) => !(c.email === email && c.purpose === purpose));
  state.emailCodes.push({
    email,
    purpose,
    codeHash: hashCode(state, email, purpose, DEV_EMAIL_CODE),
    expiresAt: toIso(now + CODE_TTL_MS),
    attempts: 0,
    usedAt: null,
    sentAt: toIso(now),
    deviceId,
  });
  markSendWindow(state, email, purpose, now);
  sendEmail(state, email, purpose, now, DEV_EMAIL_CODE);
}

/**
 * A decoy code (spec 5.2 "Decoy codes"): stored exactly like a real one (a random code nobody is told,
 * hashed, bound like a real one, 10 min, 5 tries) and the window opened, but nothing is sent. Issued
 * wherever a real request would have mailed a code but none goes out (forgot for an unknown email,
 * register for a verified one), so wrong-code answers are the same for every email.
 */
export function issueDecoyCode(
  state: MockState,
  email: string,
  purpose: CodePurpose,
  now: number,
  deviceId: string | null = null,
): void {
  state.emailCodes = state.emailCodes.filter((c) => !(c.email === email && c.purpose === purpose));
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  state.emailCodes.push({
    email,
    purpose,
    codeHash: hashCode(state, email, purpose, code),
    expiresAt: toIso(now + CODE_TTL_MS),
    attempts: 0,
    usedAt: null,
    sentAt: toIso(now),
    deviceId,
  });
  markSendWindow(state, email, purpose, now);
}

/** A code that matched but must not succeed (a decoy: no person, or an account already verified) counts as a wrong try. */
export function refuseAsWrong(rec: EmailCodeRec): never {
  rec.attempts += 1;
  throw rec.attempts >= MAX_CODE_ATTEMPTS ? new ApiError(429, 'CODE_LOCKED') : new ApiError(401, 'CODE_INVALID');
}

/** The live verify code's phone, or undefined when there is none (an unused code, expired or not). */
export function verifyCodeDevice(state: MockState, email: string): string | null | undefined {
  return state.emailCodes.find((c) => c.email === email && c.purpose === 'verify' && c.usedAt === null)?.deviceId;
}

/** Drops every code for the email (after a reset: the email is proven and nothing old may work). */
export function dropCodes(state: MockState, email: string): void {
  state.emailCodes = state.emailCodes.filter((c) => c.email !== email);
}

/**
 * Checks a submitted code without using it up. No live code is 401 `CODE_INVALID` (the same for an
 * email with no account); five wrong tries lock the code (429 `CODE_LOCKED`, the right one is then
 * refused too); a verify code used from another phone is 401 `CODE_INVALID` without counting (a stranger
 * cannot burn the owner's tries); expiry is half-open (expired at exactly 10:00). Call `consumeCode` once the
 * caller's other checks pass, so a refusal that is not the code's fault does not burn it.
 */
export function checkCode(
  state: MockState,
  email: string,
  purpose: CodePurpose,
  code: string,
  now: number,
  deviceId: string | null = null,
): EmailCodeRec {
  const rec = state.emailCodes.find((c) => c.email === email && c.purpose === purpose && c.usedAt === null);
  if (!rec) throw new ApiError(401, 'CODE_INVALID');
  if (purpose === 'verify' && rec.deviceId !== deviceId) throw new ApiError(401, 'CODE_INVALID');
  if (rec.attempts >= MAX_CODE_ATTEMPTS) throw new ApiError(429, 'CODE_LOCKED');
  if (now >= fromIso(rec.expiresAt)) throw new ApiError(401, 'CODE_EXPIRED');
  if (!timingSafeEqualStrings(hashCode(state, email, purpose, code), rec.codeHash)) refuseAsWrong(rec);
  return rec;
}

export function consumeCode(rec: EmailCodeRec, now: number): void {
  rec.usedAt = toIso(now);
}
