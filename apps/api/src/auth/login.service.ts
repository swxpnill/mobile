import {
  passwordProblems,
  type ChangePasswordBody,
  type ChangePasswordResponse,
  type ForgotPasswordBody,
  type LoginBody,
  type PasswordProblem,
  type RegisterBody,
  type RegisterResponse,
  type ResendEmailCodeBody,
  type ResetPasswordBody,
  type ResetResponse,
  type VerifyEmailBody,
  type VerifyResponse,
} from '@tonnage/shared';
import { sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { Db, Tx } from '../db/client.ts';
import { AppError } from '../http/errors.ts';
import type { PersonAuth } from '../http/route.ts';
import { EmailSendError, type EmailMessage, type EmailSender } from '../services/email/sender.ts';
import { RESEND_AFTER_SECONDS, type EmailCodeService } from './email-code.service.ts';
import type { PasswordHasher } from './password.ts';
import {
  loadSession,
  personById,
  personByEmail,
  personPasswordHash,
  touchDevice,
  type PersonRow,
} from './people.ts';
import { Refusal } from './refusal.ts';
import type { Tokens } from './tokens.ts';

/**
 * Email + password sign-in (TON-65, contract M8; spec 5.2 and 5.3). Public routes, so no request
 * transaction: each step opens its own, refusals that must count (a wrong code, a failed login)
 * commit before they are thrown, and emails go out only after the commit. Argon2 runs outside every
 * transaction, so no row lock is held while hashing. The observable behaviour is the mock's
 * (`mock-api/src/handlers/email-auth.ts`).
 *
 * Lock order, everywhere: the per-email send lock (advisory), then the person row, then the code row,
 * then the login throttle row. Refresh tokens come after the person row, as in `tokens.ts`.
 */

export const MAX_LOGIN_FAILURES = 10;
export const LOGIN_LOCK_SECONDS = 15 * 60;

/** Minimal logger (pino's `error`), so a failed send is logged without failing the request. */
export interface ServiceLog {
  error(obj: object, msg?: string): void;
}

export interface LoginService {
  register(body: RegisterBody, now: number, log: ServiceLog): Promise<RegisterResponse>;
  verifyEmail(body: VerifyEmailBody, now: number, log: ServiceLog): Promise<VerifyResponse>;
  resend(body: ResendEmailCodeBody, now: number, log: ServiceLog): Promise<RegisterResponse>;
  login(body: LoginBody, now: number, log: ServiceLog): Promise<VerifyResponse>;
  forgot(body: ForgotPasswordBody, now: number, log: ServiceLog): Promise<RegisterResponse>;
  reset(body: ResetPasswordBody, now: number, log: ServiceLog): Promise<ResetResponse>;
  change(person: PersonAuth, body: ChangePasswordBody, now: number, log: ServiceLog): Promise<ChangePasswordResponse>;
}

const PROBLEM_MESSAGES: Record<PasswordProblem, string> = {
  length: 'Use 8 to 128 characters',
  common: 'That password is too common',
  personal: 'Leave your name and email out of the password',
  same: 'Choose a password you have not used before',
};

/** 422 VALIDATION for a password the shared rules refuse, at `field` (the mock's details). */
function passwordRefused(field: 'password' | 'newPassword' | 'new', problems: PasswordProblem[]): AppError | null {
  if (problems.length === 0) return null;
  return new AppError(
    422,
    'VALIDATION',
    problems.map((p) => ({ path: [field], message: PROBLEM_MESSAGES[p] })),
  );
}

const accepted = (): RegisterResponse => ({ resendAfterSeconds: RESEND_AFTER_SECONDS });
const codeInvalid = () => new Refusal(401, 'CODE_INVALID');

export function createLoginService(deps: {
  db: Db;
  tokens: Tokens;
  hasher: PasswordHasher;
  /** A real hash of a password nobody has: an unknown email verifies against it (equal timing). */
  dummyHash: string;
  needsRehash(stored: string): boolean;
  codes: EmailCodeService;
  email: EmailSender;
}): LoginService {
  const { db, tokens, hasher, codes } = deps;

  /**
   * Sends after the commit and never fails the request (a lost email is answered as sent). Not
   * awaited: a known email must not answer slower than an unknown one because a provider was called.
   * Only `{ provider, message }` is logged: the message of an `EmailSendError` never holds a code.
   */
  function deliver(mail: readonly EmailMessage[], log: ServiceLog): void {
    const failed = (e: unknown) => {
      if (e instanceof EmailSendError) log.error({ provider: e.provider, message: e.message }, 'email send failed');
      else log.error({ provider: 'unknown', message: e instanceof Error ? e.name : 'unknown error' }, 'email send failed');
    };
    for (const msg of mail) {
      // On a later turn: not even a provider's synchronous work runs before the reply.
      setImmediate(() => {
        try {
          deps.email.send(msg).catch(failed);
        } catch (e) {
          failed(e);
        }
      });
    }
  }

  /** One transaction; its emails go after the commit (also with a refusal, e.g. EMAIL_UNVERIFIED's code). */
  async function run<T>(log: ServiceLog, fn: (tx: Tx, mail: EmailMessage[]) => Promise<T | Refusal>): Promise<T> {
    let mail: EmailMessage[] = [];
    const outcome = await db.transaction(async (tx) => {
      mail = [];
      return fn(tx, mail);
    });
    deliver(mail, log);
    if (outcome instanceof Refusal) throw outcome.toError();
    return outcome;
  }

  /** Serialises sends for one email (known or not): the 30 s window and the hourly counts are decided exactly. */
  const lockSends = (tx: Tx, email: string) =>
    tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`email-send:${email}`}, 0))`);

  /** The email's live login lock as a 423, or null. An ended lock reads as clear (half-open). */
  async function lockedRefusal(runner: Db | Tx, email: string, now: number): Promise<Refusal | null> {
    const res = await runner.execute<{ locked_until: Date | null }>(
      sql`select locked_until from auth_login_throttle_get(${email}, ${new Date(now)})`,
    );
    const until = res.rows[0]?.locked_until;
    if (until === null || until === undefined) return null;
    return new Refusal(423, 'LOGIN_LOCKED', Math.max(1, Math.ceil((new Date(until).getTime() - now) / 1000)));
  }

  /** Counts one failure (one atomic statement, its own commit): 401 with the tries left, or 423 from the 10th. */
  async function failLogin(runner: Db | Tx, email: string, now: number): Promise<Refusal> {
    const res = await runner.execute<{ failures: number; locked_until: Date | null }>(
      sql`select failures, locked_until from auth_login_throttle_fail(${email}, ${new Date(now)}, ${MAX_LOGIN_FAILURES}, ${LOGIN_LOCK_SECONDS})`,
    );
    const row = res.rows[0];
    if (!row) throw new Error('auth_login_throttle_fail returned no row');
    if (row.locked_until !== null && new Date(row.locked_until).getTime() > now) {
      return new Refusal(423, 'LOGIN_LOCKED', Math.max(1, Math.ceil((new Date(row.locked_until).getTime() - now) / 1000)));
    }
    return new Refusal(401, 'INVALID_CREDENTIALS', undefined, { triesLeft: Math.max(0, MAX_LOGIN_FAILURES - row.failures) });
  }

  const clearThrottle = (tx: Tx, email: string) => tx.execute(sql`select auth_login_throttle_clear(${email})`);

  /** A phone signs in as the person: the device recorded (a signed-out phone listed again), a person token pair, the session. */
  async function signInPhone(tx: Tx, person: PersonRow, deviceId: string, deviceName: string | undefined, now: number): Promise<VerifyResponse> {
    await touchDevice(tx, deviceId, person.id, now, { name: deviceName ?? null, revive: true });
    const pair = await tokens.issuePair(tx, person.id, deviceId, null, now);
    return { ...pair, session: await loadSession(tx, person, now) };
  }

  const register: LoginService['register'] = async (body, now, log) => {
    const { email } = body;
    const refused = passwordRefused('password', passwordProblems(body.password, { name: body.name, email }));
    if (refused) throw refused;
    // Hashed on every path, so a known email costs the same as a new one.
    const passwordHash = await hasher.hash(body.password);
    return run(log, async (tx, mail) => {
      await lockSends(tx, email);
      const limited = await codes.sendLimit(tx, email, 'verify', body.deviceId, now);
      if (limited) return limited;
      const at = new Date(now);
      const created = await tx.execute<{ id: string }>(
        sql`select id from auth_create_person(${uuidv7()}, ${email}, ${body.name}, ${body.mobile}, ${passwordHash}, ${at})`,
      );
      if (created.rows.length > 0) {
        mail.push({ ...(await codes.issue(tx, email, 'verify', body.deviceId, body.deviceId, now)), name: body.name });
        return accepted();
      }
      const person = await personByEmail(tx, email, true);
      if (!person) throw new Error('register: the email has a person but none was found');
      if (!person.verified) {
        // An unproven account belongs to whoever proves the email: replace it (pre-hijack defence),
        // and bind the new code to this phone.
        await tx.execute(
          sql`select auth_update_unverified_person(${person.id}, ${body.name}, ${body.mobile}, ${passwordHash}, ${at})`,
        );
        mail.push({ ...(await codes.issue(tx, email, 'verify', body.deviceId, body.deviceId, now)), name: body.name });
        return accepted();
      }
      // A verified account: tell its owner (at most once per window), change nothing, answer the same.
      if ((await codes.windowLeft(tx, email, 'verify', now)) === 0) mail.push({ to: email, kind: 'exists', name: person.name });
      // A decoy where a new or pending email gets a real code, so wrong-code answers reveal nothing (spec 5.2).
      await codes.issueDecoy(tx, email, 'verify', body.deviceId, body.deviceId, now);
      return accepted();
    });
  };

  const verifyEmail: LoginService['verifyEmail'] = (body, now, log) =>
    run(log, async (tx) => {
      const { email } = body;
      const person = await personByEmail(tx, email, true);
      const checked = await codes.check(tx, email, 'verify', body.code, body.deviceId, now);
      if (checked instanceof Refusal) return checked;
      // A match on a decoy (no person, or an account already verified) is refused like a wrong code.
      if (!person || person.verified) return codes.wrongTry(tx, checked.id);
      if (!(await codes.consume(tx, checked.id, now))) return codeInvalid();
      await tx.execute(sql`select auth_mark_verified(${person.id}, ${new Date(now)})`);
      return signInPhone(tx, person, body.deviceId, body.deviceName, now);
    });

  const resend: LoginService['resend'] = (body, now, log) =>
    run(log, async (tx, mail) => {
      const { email } = body;
      await lockSends(tx, email);
      const left = await codes.windowLeft(tx, email, 'verify', now);
      if (left > 0) return new Refusal(429, 'RESEND_TOO_SOON', left);
      const limited = await codes.sendLimit(tx, email, 'verify', body.deviceId, now);
      if (limited) return limited;
      const person = await personByEmail(tx, email, true);
      // A code is issued whenever a real request would be: a real one (mailed) to the phone holding the
      // pending code, or when none is pending; a decoy (not mailed) for an unknown or verified email, or for
      // a phone that does not hold the pending code (the owner's code is left alone). From this phone every
      // case looks the same: the answer, the window and what its wrong codes do afterwards.
      const holder = await codes.liveVerifyDevice(tx, email);
      const mayRenew = holder === undefined || holder === body.deviceId;
      if (person && !person.verified && mayRenew) {
        mail.push({ ...(await codes.issue(tx, email, 'verify', body.deviceId, body.deviceId, now)), name: person.name });
      } else {
        await codes.issueDecoy(tx, email, 'verify', body.deviceId, body.deviceId, now);
      }
      return accepted();
    });

  const login: LoginService['login'] = async (body, now, log) => {
    const { email } = body;
    // A refused try while locked changes nothing, so it never extends the lock.
    const locked = await lockedRefusal(db, email, now);
    if (locked) throw locked.toError();
    const found = await personByEmail(db, email);
    const stored = found?.passwordHash ?? null;
    // An unknown email (or one without a password) verifies against a constant hash: the same work, the same answer.
    const ok = await hasher.verify(stored ?? deps.dummyHash, body.password);
    if (!found || stored === null || !ok) throw (await failLogin(db, email, now)).toError();
    const rehash = deps.needsRehash(stored) ? await hasher.hash(body.password) : null;

    return run(log, async (tx, mail) => {
      await lockSends(tx, email);
      const person = await personByEmail(tx, email, true);
      // A reset or change committed while the password was being checked: the checked one is no longer it.
      if (!person || person.passwordHash !== stored) return failLogin(tx, email, now);
      // Locked by other guesses meanwhile: the lock wins.
      const lockedNow = await lockedRefusal(tx, email, now);
      if (lockedNow) return lockedNow;
      await clearThrottle(tx, email);
      // Stored at an older Argon2 cost: store it at the current one (password_changed_at unchanged).
      if (rehash) await tx.execute(sql`select auth_rehash_password(${person.id}, ${stored}, ${rehash})`);
      if (!person.verified) {
        // Only after the password matched, so this reveals nothing to a guesser.
        const inWindow = (await codes.windowLeft(tx, email, 'verify', now)) > 0;
        const limited = inWindow ? null : await codes.sendLimit(tx, email, 'verify', body.deviceId, now);
        if (!inWindow && !limited) {
          mail.push({ ...(await codes.issue(tx, email, 'verify', body.deviceId, body.deviceId, now)), name: person.name });
        }
        return new Refusal(403, 'EMAIL_UNVERIFIED');
      }
      return signInPhone(tx, person, body.deviceId, body.deviceName, now);
    });
  };

  const forgot: LoginService['forgot'] = (body, now, log) =>
    run(log, async (tx, mail) => {
      const { email } = body;
      await lockSends(tx, email);
      // Inside the window nothing is sent or logged, for every email alike.
      if ((await codes.windowLeft(tx, email, 'reset', now)) > 0) return accepted();
      const limited = await codes.sendLimit(tx, email, 'reset', body.deviceId, now);
      if (limited) return limited;
      const person = await personByEmail(tx, email, true);
      if (person) mail.push({ ...(await codes.issue(tx, email, 'reset', null, body.deviceId, now)), name: person.name });
      else await codes.issueDecoy(tx, email, 'reset', null, body.deviceId, now);
      return accepted();
    });

  const reset: LoginService['reset'] = async (body, now, log) => {
    const { email } = body;
    // 1. The code first (a wrong try commits), so a wrong code never learns whether the password rules would pass.
    const checked = await db.transaction(async (tx) => {
      const person = await personByEmail(tx, email, true);
      const c = await codes.check(tx, email, 'reset', body.code, null, now);
      if (c instanceof Refusal) return c;
      if (!person) return codes.wrongTry(tx, c.id); // a decoy never succeeds
      return { person, codeId: c.id };
    });
    if (checked instanceof Refusal) throw checked.toError();
    const { person } = checked;

    // 2. The rules, outside any transaction (Argon2). A refusal here leaves the code unspent.
    const problems = passwordProblems(body.newPassword, { name: person.name, email });
    if (person.passwordHash !== null && (await hasher.verify(person.passwordHash, body.newPassword))) problems.push('same');
    const refused = passwordRefused('newPassword', problems);
    if (refused) throw refused;
    const passwordHash = await hasher.hash(body.newPassword);

    // 3. Use the code up (checked again under its lock: another request may have used or replaced it) and apply.
    return run(log, async (tx, mail) => {
      const current = await personByEmail(tx, email, true);
      const again = await codes.check(tx, email, 'reset', body.code, null, now);
      if (again instanceof Refusal) return again;
      if (!current || current.id !== person.id || again.id !== checked.codeId) return codeInvalid();
      if (!(await codes.consume(tx, again.id, now))) return codeInvalid();
      const at = new Date(now);
      await codes.dropAll(tx, email);
      await tx.execute(sql`select auth_set_password(${current.id}, ${passwordHash}, ${at})`);
      await tx.execute(sql`select auth_mark_verified(${current.id}, ${at})`); // the code proved the email
      await clearThrottle(tx, email);
      const signedOutPhones = await tokens.revokeOtherDevices(tx, current.id, body.deviceId, now);
      mail.push({ to: email, kind: 'password_changed', name: current.name });
      const session = await signInPhone(tx, current, body.deviceId, body.deviceName, now);
      return { ...session, signedOutPhones };
    });
  };

  const change: LoginService['change'] = async (person, body, now, log) => {
    const { email } = person;
    if (email) {
      const locked = await lockedRefusal(db, email, now);
      if (locked) throw locked.toError();
    }
    const stored = await personPasswordHash(db, person.id);
    const ok = await hasher.verify(stored ?? deps.dummyHash, body.current);
    if (stored === null || !ok) {
      // A wrong current password counts toward the same lock as a wrong login.
      if (email) throw (await failLogin(db, email, now)).toError();
      throw new AppError(401, 'INVALID_CREDENTIALS');
    }
    const refused = passwordRefused(
      'new',
      passwordProblems(body.new, { name: person.name, email, oldPassword: body.current }),
    );
    if (refused) throw refused;
    const passwordHash = await hasher.hash(body.new);

    return run(log, async (tx, mail) => {
      await personById(tx, person.id, true);
      // Changed (or reset) meanwhile: the checked current password is no longer it.
      if ((await personPasswordHash(tx, person.id)) !== stored) return new Refusal(401, 'INVALID_CREDENTIALS');
      await tx.execute(sql`select auth_set_password(${person.id}, ${passwordHash}, ${new Date(now)})`);
      if (email) await clearThrottle(tx, email);
      const signedOutPhones = await tokens.revokeOtherDevices(tx, person.id, person.deviceId, now);
      if (email) mail.push({ to: email, kind: 'password_changed', name: person.name });
      return { signedOutPhones };
    });
  };

  return { register, verifyEmail, resend, login, forgot, reset, change };
}
