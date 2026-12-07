import { OTP_SEND_LIMITS, type ErrorCode, type VerifyResponse } from '@tonnage/shared';
import { and, asc, eq, gte, lt, or } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { Db, Tx } from '../db/client.ts';
import { otpChallenges, otpSends } from '../db/schema/index.ts';
import type { Env } from '../env.ts';
import { AppError } from '../http/errors.ts';
import { createOtpHasher } from './crypto.ts';
import { newOtpCode, type OtpProvider } from './otp-provider.ts';
import { ensurePerson, loadSession, touchDevice } from './people.ts';
import type { Tokens } from './tokens.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Same values as the mock (`mock-api/src/handlers/auth.ts`). Every window is half-open. */
export const OTP_TTL_MS = 5 * MINUTE;
export const RESEND_AFTER_SECONDS = 30;
export const MAX_FAILURES = 5;
export const LOCK_MS = 15 * MINUTE;

export interface VerifyInput {
  mobile: string;
  code: string;
  deviceId: string;
  /** The phone's model, for Signed-in phones. */
  deviceName?: string;
}

export interface OtpService {
  /** Texts a code to any number (anyone may sign up), within the send limits (TON-62). */
  requestCode(mobile: string, deviceId: string | undefined, now: number): Promise<{ resendAfterSeconds: number }>;
  /** Signs the person in on the phone: a person token pair and where they can go. */
  verify(input: VerifyInput, now: number): Promise<VerifyResponse>;
}

/** A refusal, returned from the transaction so its writes commit, then thrown (Ruling 5). */
class Refusal {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    readonly retryAfterSeconds?: number,
  ) {}
  toError(): AppError {
    return new AppError(this.status, this.code, undefined, this.retryAfterSeconds);
  }
}

const otpInvalid = () => new Refusal(401, 'OTP_INVALID');
const otpLocked = () => new Refusal(429, 'OTP_LOCKED');

type Challenge = typeof otpChallenges.$inferSelect;

/** Locks the challenge row for this transaction; clears a lock that has run out (and its failures). */
async function lockChallenge(tx: Tx, mobile: string, now: number): Promise<Challenge | undefined> {
  const [rec] = await tx
    .select()
    .from(otpChallenges)
    .where(eq(otpChallenges.mobile, mobile))
    .for('update');
  if (rec?.lockedUntil && now >= rec.lockedUntil.getTime()) {
    const cleared = { lockedUntil: null, failures: 0, updatedAt: new Date(now) };
    await tx.update(otpChallenges).set(cleared).where(eq(otpChallenges.mobile, mobile));
    return { ...rec, ...cleared };
  }
  return rec;
}

/**
 * Seconds until a send limit allows one more, or null when every limit has room. Only unused codes
 * count (a sign-in clears its number's and phone's sends), against SMS pumping (Task 3 ruling).
 */
async function sendLimitWait(tx: Tx, mobile: string, deviceId: string | undefined, now: number): Promise<number | null> {
  const since = new Date(now - DAY);
  await tx.delete(otpSends).where(lt(otpSends.sentAt, since));
  const byNumber = await tx
    .select({ at: otpSends.sentAt })
    .from(otpSends)
    .where(and(eq(otpSends.mobile, mobile), gte(otpSends.sentAt, since)))
    .orderBy(asc(otpSends.sentAt));
  const byPhone = deviceId
    ? await tx
        .select({ at: otpSends.sentAt })
        .from(otpSends)
        .where(and(eq(otpSends.deviceId, deviceId), gte(otpSends.sentAt, since)))
        .orderBy(asc(otpSends.sentAt))
    : [];
  const waits: number[] = [];
  const check = (sends: { at: Date }[], windowMs: number, limit: number) => {
    const inWindow = sends.filter((s) => now - s.at.getTime() < windowMs);
    if (inWindow.length < limit) return;
    // One more is allowed once enough of the oldest have left the window.
    const leaving = inWindow[inWindow.length - limit];
    if (leaving) waits.push(leaving.at.getTime() + windowMs - now);
  };
  check(byNumber, HOUR, OTP_SEND_LIMITS.perNumberHour);
  check(byNumber, DAY, OTP_SEND_LIMITS.perNumberDay);
  check(byPhone, DAY, OTP_SEND_LIMITS.perDeviceDay);
  if (waits.length === 0) return null;
  return Math.max(1, Math.ceil(Math.max(...waits) / 1000));
}

export function createOtpService(deps: {
  db: Db;
  env: Pick<Env, 'OTP_PROVIDER' | 'DEV_OTP_CODE' | 'JWT_SECRET'>;
  otp: OtpProvider;
  tokens: Tokens;
}): OtpService {
  const { db, otp, tokens } = deps;
  const hasher = createOtpHasher(deps.env.JWT_SECRET);

  async function requestCode(mobile: string, deviceId: string | undefined, now: number) {
    const outcome = await db.transaction(async (tx): Promise<Refusal | { code: string }> => {
      const at = new Date(now);
      await tx
        .insert(otpChallenges)
        .values({ mobile, createdAt: at, updatedAt: at })
        .onConflictDoNothing({ target: otpChallenges.mobile });
      // The row lock serialises this number's sends, so its limits are counted exactly.
      const rec = await lockChallenge(tx, mobile, now);
      if (!rec) throw new Error('otp challenge row missing after upsert');
      if (rec.lockedUntil !== null) return otpLocked();
      if (rec.issuedAt !== null && now - rec.issuedAt.getTime() < RESEND_AFTER_SECONDS * 1000) {
        return new Refusal(429, 'OTP_RESEND_TOO_SOON');
      }
      const wait = await sendLimitWait(tx, mobile, deviceId, now);
      if (wait !== null) return new Refusal(429, 'RATE_LIMITED', wait); // not recorded
      await tx.insert(otpSends).values({ id: uuidv7(), mobile, deviceId: deviceId ?? null, sentAt: at });
      const code = newOtpCode(deps.env);
      await tx
        .update(otpChallenges)
        .set({ codeHash: hasher.hashCode(mobile, code), issuedAt: at, consumed: false, updatedAt: at })
        .where(eq(otpChallenges.mobile, mobile));
      return { code };
    });
    if (outcome instanceof Refusal) throw outcome.toError();
    // After the commit: the provider is never called while the row is locked.
    await otp.send(mobile, outcome.code);
    return { resendAfterSeconds: RESEND_AFTER_SECONDS };
  }

  async function verify(input: VerifyInput, now: number): Promise<VerifyResponse> {
    const outcome = await db.transaction(async (tx): Promise<Refusal | VerifyResponse> => {
      // The row lock serialises concurrent verifies, so no failure is lost (Review Focus 3).
      const rec = await lockChallenge(tx, input.mobile, now);
      if (!rec) return otpInvalid();
      if (rec.lockedUntil !== null) return otpLocked();
      if (rec.issuedAt === null || rec.consumed || rec.codeHash === null) return otpInvalid();
      if (now - rec.issuedAt.getTime() >= OTP_TTL_MS) return new Refusal(401, 'OTP_EXPIRED');

      const at = new Date(now);
      if (!hasher.codeMatches(rec.codeHash, input.mobile, input.code)) {
        const failures = rec.failures + 1;
        const lockedUntil = failures >= MAX_FAILURES ? new Date(now + LOCK_MS) : null;
        await tx
          .update(otpChallenges)
          .set({ failures, lockedUntil, updatedAt: at })
          .where(eq(otpChallenges.mobile, input.mobile));
        return lockedUntil ? otpLocked() : otpInvalid();
      }

      await tx
        .update(otpChallenges)
        .set({ consumed: true, failures: 0, updatedAt: at })
        .where(eq(otpChallenges.mobile, input.mobile));
      // The code was used: its number's and phone's sends no longer count against the limits.
      await tx
        .delete(otpSends)
        .where(or(eq(otpSends.mobile, input.mobile), eq(otpSends.deviceId, input.deviceId)));
      // Anyone may sign up: the number's person, created on first sign-in.
      const person = await ensurePerson(tx, uuidv7(), input.mobile, now);
      await touchDevice(tx, input.deviceId, person.id, now, { name: input.deviceName ?? null, revive: true });
      const pair = await tokens.issuePair(tx, person.id, input.deviceId, null, now);
      return { ...pair, session: await loadSession(tx, person, now) };
    });
    if (outcome instanceof Refusal) throw outcome.toError();
    return outcome;
  }

  return { requestCode, verify };
}
