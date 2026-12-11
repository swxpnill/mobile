import { createHmac, randomInt } from 'node:crypto';
import { EMAIL_CODE_TTL_MS } from '@tonnage/shared';
import { sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { Tx } from '../db/client.ts';
import type { Env } from '../env.ts';
import type { EmailMessage } from '../services/email/sender.ts';
import { hashesEqual } from './crypto.ts';
import { Refusal } from './refusal.ts';

/**
 * Email codes (TON-65): one live code per (email, purpose), only its keyed hash stored, sends logged
 * per email whether or not an account exists. Same values and order of checks as the mock
 * (`mock-api/src/email-codes.ts`). Every method runs in the caller's transaction; a refusal is
 * returned (its counter commits with the transaction), never thrown.
 */

export type CodePurpose = 'verify' | 'reset';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

export const RESEND_AFTER_SECONDS = 30;
export const CODE_TTL_MS = EMAIL_CODE_TTL_MS;
export const MAX_CODE_ATTEMPTS = 5;
/** Register (and resend) and forgot: per email 3 an hour, per phone 10 an hour (spec 5.2). Rate limiting, so off with RATE_LIMIT=off. */
export const EMAIL_SEND_LIMITS = { perEmailHour: 3, perDeviceHour: 10 } as const;

/** A code row as `auth_email_code_live` returns it. */
interface LiveCode extends Record<string, unknown> {
  id: string;
  code_hash: string;
  expires_at: Date;
  attempts: number;
  device_id: string;
  sent_at: Date;
  decoy: boolean;
}

export interface EmailCodeService {
  /**
   * Issues a code for (email, purpose), replacing any live one, and logs the send (from
   * `sendDevice`). A verify code is bound to `codeDevice`; a reset code to none. Returns the message
   * to send once the transaction has committed.
   */
  issue(
    tx: Tx,
    email: string,
    purpose: CodePurpose,
    codeDevice: string | null,
    sendDevice: string,
    now: number,
  ): Promise<EmailMessage>;
  /**
   * A decoy code (spec 5.2): stored and logged exactly like `issue` (a random code nobody is told), but
   * nothing is mailed. Used wherever a real request would mail a code and none goes out.
   */
  issueDecoy(
    tx: Tx,
    email: string,
    purpose: CodePurpose,
    codeDevice: string | null,
    sendDevice: string,
    now: number,
  ): Promise<void>;
  /** Counts a try that matched a code that must not succeed (a decoy) as a wrong one. */
  wrongTry(tx: Tx, id: string): Promise<Refusal>;
  /** Seconds left of the 30 s window for (email, purpose); 0 when it is closed. Half-open. */
  windowLeft(tx: Tx, email: string, purpose: CodePurpose, now: number): Promise<number>;
  /** 429 RATE_LIMITED when the email or the phone has used up its hourly sends; null otherwise (and always with RATE_LIMIT=off). */
  sendLimit(tx: Tx, email: string, purpose: CodePurpose, sendDevice: string, now: number): Promise<Refusal | null>;
  /** The phone holding the live (unused, expired or not) real verify code, or undefined when there is none. */
  liveVerifyDevice(tx: Tx, email: string): Promise<string | undefined>;
  /**
   * Checks a submitted code without using it up, holding its row lock. The code is this phone's
   * (verify) or the email's (reset). None is 401 CODE_INVALID without counting (also when another
   * phone holds the code); five wrong tries lock it (429 CODE_LOCKED); expiry is half-open (401
   * CODE_EXPIRED); a wrong code counts, and so does any code on a decoy (it never succeeds).
   */
  check(
    tx: Tx,
    email: string,
    purpose: CodePurpose,
    code: string,
    deviceId: string | null,
    now: number,
  ): Promise<{ id: string } | Refusal>;
  /** Uses the code up; false when it was already used (another request won). */
  consume(tx: Tx, id: string, now: number): Promise<boolean>;
  /** Drops every code for the email (after a reset). */
  dropAll(tx: Tx, email: string): Promise<void>;
}

export function createEmailCodeService(deps: {
  env: Pick<Env, 'CODE_SECRET' | 'DEV_EMAIL_CODE' | 'RATE_LIMIT'>;
  /** Six random digits; tests stub it. Defaults to `crypto.randomInt`. */
  randomCode?: () => string;
}): EmailCodeService {
  const { env } = deps;

  const hashCode = (email: string, purpose: CodePurpose, code: string) =>
    createHmac('sha256', env.CODE_SECRET).update(`${purpose}\n${email}\n${code}`, 'utf8').digest('hex');

  const randomCode = deps.randomCode ?? (() => String(randomInt(0, 1_000_000)).padStart(6, '0'));
  // Six digits; the fixed dev code only where `loadEnv` keeps it (never in production).
  const newCode = () => env.DEV_EMAIL_CODE ?? randomCode();

  async function store(
    tx: Tx,
    email: string,
    purpose: CodePurpose,
    code: string,
    codeDevice: string | null,
    sendDevice: string,
    now: number,
    decoy: boolean,
  ) {
    await tx.execute(
      sql`select auth_email_code_issue(${uuidv7()}, ${email}, ${purpose}, ${hashCode(email, purpose, code)},
                                       ${codeDevice ?? ''}, ${sendDevice}, ${new Date(now)}, ${new Date(now + CODE_TTL_MS)}, ${decoy})`,
    );
  }

  const issue: EmailCodeService['issue'] = async (tx, email, purpose, codeDevice, sendDevice, now) => {
    const code = newCode();
    await store(tx, email, purpose, code, codeDevice, sendDevice, now, false);
    return { to: email, kind: purpose, code };
  };

  // Always random, also in dev and test: the fixed dev code must never open a decoy.
  const issueDecoy: EmailCodeService['issueDecoy'] = (tx, email, purpose, codeDevice, sendDevice, now) =>
    store(tx, email, purpose, randomCode(), codeDevice, sendDevice, now, true);

  const wrongTry: EmailCodeService['wrongTry'] = async (tx, id) => {
    const res = await tx.execute<{ n: number }>(sql`select auth_email_code_bump(${id}) as n`);
    const attempts = res.rows[0]?.n ?? MAX_CODE_ATTEMPTS;
    return attempts >= MAX_CODE_ATTEMPTS ? new Refusal(429, 'CODE_LOCKED') : new Refusal(401, 'CODE_INVALID');
  };

  const windowLeft: EmailCodeService['windowLeft'] = async (tx, email, purpose, now) => {
    const res = await tx.execute<{ last: Date | null }>(sql`select auth_email_send_last(${email}, ${purpose}) as last`);
    const last = res.rows[0]?.last;
    if (last === null || last === undefined) return 0;
    const left = RESEND_AFTER_SECONDS * SECOND - (now - new Date(last).getTime());
    return left > 0 ? Math.ceil(left / SECOND) : 0;
  };

  const sendLimit: EmailCodeService['sendLimit'] = async (tx, email, purpose, sendDevice, now) => {
    if (env.RATE_LIMIT !== 'on') return null;
    // Half-open, like every window: a send exactly an hour ago no longer counts (the function counts sent_at >= since).
    const res = await tx.execute<{ by_email: number; by_device: number }>(
      sql`select by_email, by_device from auth_email_send_counts(${purpose}, ${email}, ${sendDevice}, ${new Date(now - HOUR + 1)})`,
    );
    const row = res.rows[0];
    const byEmail = row?.by_email ?? 0;
    const byDevice = row?.by_device ?? 0;
    if (byEmail < EMAIL_SEND_LIMITS.perEmailHour && byDevice < EMAIL_SEND_LIMITS.perDeviceHour) return null;
    // The counts carry no times, so the wait is the whole window (the same for known and unknown emails).
    return new Refusal(429, 'RATE_LIMITED', HOUR / SECOND);
  };

  const live = async (tx: Tx, email: string, purpose: CodePurpose, device: string, lock: boolean): Promise<LiveCode | undefined> => {
    const res = await tx.execute<LiveCode>(
      sql`select id, code_hash, expires_at, attempts, device_id, sent_at, decoy
            from auth_email_code_live(${email}, ${purpose}, ${device}, ${lock})`,
    );
    return res.rows[0];
  };

  const liveVerifyDevice: EmailCodeService['liveVerifyDevice'] = async (tx, email) => {
    const res = await tx.execute<{ d: string | null }>(sql`select auth_email_code_holder(${email}, 'verify') as d`);
    return res.rows[0]?.d ?? undefined;
  };

  const check: EmailCodeService['check'] = async (tx, email, purpose, code, deviceId, now) => {
    // A stranger's phone finds no code: it cannot use, or burn the tries of, the registering phone's.
    const rec = await live(tx, email, purpose, purpose === 'verify' ? (deviceId ?? '') : '', true);
    if (!rec) return new Refusal(401, 'CODE_INVALID');
    if (rec.attempts >= MAX_CODE_ATTEMPTS) return new Refusal(429, 'CODE_LOCKED');
    if (now >= new Date(rec.expires_at).getTime()) return new Refusal(401, 'CODE_EXPIRED');
    if (rec.decoy) return wrongTry(tx, rec.id); // never succeeds, even on a matching code
    if (!hashesEqual(hashCode(email, purpose, code), rec.code_hash)) return wrongTry(tx, rec.id);
    return { id: rec.id };
  };

  const consume: EmailCodeService['consume'] = async (tx, id, now) => {
    const res = await tx.execute<{ ok: boolean }>(sql`select auth_email_code_consume(${id}, ${new Date(now)}) as ok`);
    return res.rows[0]?.ok === true;
  };

  const dropAll: EmailCodeService['dropAll'] = async (tx, email) => {
    await tx.execute(sql`select auth_email_codes_drop(${email})`);
  };

  return { issue, issueDecoy, wrongTry, windowLeft, sendLimit, liveVerifyDevice, check, consume, dropAll };
}
