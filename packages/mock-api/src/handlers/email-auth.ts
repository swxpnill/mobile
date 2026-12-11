import { v7 } from 'uuid';
import {
  changePasswordBodySchema,
  forgotPasswordBodySchema,
  loginBodySchema,
  registerBodySchema,
  resendEmailCodeBodySchema,
  resetPasswordBodySchema,
  verifyEmailBodySchema,
} from '@tonnage/shared';
import {
  assertPasswordAllowed,
  passwordProblems,
  signInPhone,
  signOutOtherPhones,
} from '../account-security.ts';
import { toIso } from '../clock.ts';
import {
  RESEND_AFTER_SECONDS,
  checkCode,
  consumeCode,
  dropCodes,
  inSendWindow,
  issueCode,
  issueDecoyCode,
  refuseAsWrong,
  verifyCodeDevice,
  windowLeftSeconds,
} from '../email-codes.ts';
import { sendEmail } from '../email-outbox.ts';
import { ApiError } from '../errors.ts';
import { assertNotLocked, clearLoginThrottle, failLogin } from '../login-throttle.ts';
import { dummyHash, passwordHasher } from '../password.ts';
import { route, type RouteDef } from '../router.ts';
import { personByEmail } from '../store.ts';

/**
 * Email + password sign-in (TON-65, contract M8). None of these routes is `transactional`: a
 * refusal must still record its failure counter, lock or spent code. Each handler does its
 * awaits (hashing) and every refusal first, then changes state in one block that cannot throw,
 * so nothing is left half-made.
 */

const accepted = () => ({ status: 202, body: { resendAfterSeconds: RESEND_AFTER_SECONDS } });

export const emailAuthRoutes: RouteDef[] = [
  route('POST', '/v1/auth/register', {
    public: true,
    body: registerBodySchema,
    async handler({ body, state, now }) {
      const { email } = body;
      assertPasswordAllowed('password', passwordProblems(body.password, { name: body.name, email }));
      // Hashed on every path, so a known email costs the same as a new one.
      const passwordHash = await passwordHasher.hash(body.password);
      const at = toIso(now);
      const person = personByEmail(state, email);
      if (!person) {
        state.people.push({
          id: v7(),
          mobile: body.mobile,
          name: body.name,
          email,
          emailVerifiedAt: null,
          passwordHash,
          passwordChangedAt: at,
          mobileUnproven: true,
          createdAt: at,
        });
        issueCode(state, email, 'verify', now, body.deviceId);
      } else if (person.emailVerifiedAt === null) {
        // An unproven account belongs to whoever proves the email: replace it (pre-hijack defence).
        Object.assign(person, {
          name: body.name,
          mobile: body.mobile,
          mobileUnproven: true,
          passwordHash,
          passwordChangedAt: at,
        });
        // Bound to this phone: a code mailed because of this registration works only here.
        issueCode(state, email, 'verify', now, body.deviceId);
      } else {
        if (!inSendWindow(state, email, 'verify', now)) sendEmail(state, email, 'exists', now);
        // A decoy where a new or pending email gets a real code, so wrong-code answers reveal nothing.
        issueDecoyCode(state, email, 'verify', now, body.deviceId);
      }
      return { status: 201, body: { resendAfterSeconds: RESEND_AFTER_SECONDS } };
    },
  }),

  route('POST', '/v1/auth/verify-email', {
    public: true,
    body: verifyEmailBodySchema,
    async handler({ body, state, now }) {
      const rec = checkCode(state, body.email, 'verify', body.code, now, body.deviceId);
      const person = personByEmail(state, body.email);
      // A match on a decoy (no person, or an account already verified) is refused like a wrong code.
      if (!person || person.emailVerifiedAt !== null) refuseAsWrong(rec);
      consumeCode(rec, now);
      person.emailVerifiedAt = toIso(now);
      return { body: signInPhone(state, person, body.deviceId, body.deviceName ?? null, now) };
    },
  }),

  route('POST', '/v1/auth/verify-email/resend', {
    public: true,
    body: resendEmailCodeBodySchema,
    async handler({ body, state, now }) {
      const { email } = body;
      if (inSendWindow(state, email, 'verify', now)) {
        throw new ApiError(429, 'RESEND_TOO_SOON').withHeaders({
          'retry-after': String(windowLeftSeconds(state, email, 'verify', now)),
        });
      }
      const person = personByEmail(state, email);
      // A code is issued whenever a real request would be: a real one to the phone that holds the pending
      // code (or when none is pending); a decoy for an unknown or verified email, or for a phone that does
      // not hold the pending code (the owner's code is left alone). Every case looks the same from this phone.
      const owner = verifyCodeDevice(state, email);
      const mayRenew = owner === undefined || owner === body.deviceId;
      if (person && person.emailVerifiedAt === null && mayRenew) issueCode(state, email, 'verify', now, body.deviceId);
      else issueDecoyCode(state, email, 'verify', now, body.deviceId);
      return accepted();
    },
  }),

  route('POST', '/v1/auth/login', {
    public: true,
    body: loginBodySchema,
    async handler({ body, state, now }) {
      const { email } = body;
      assertNotLocked(state, email, now);
      const person = personByEmail(state, email);
      // An unknown email verifies against a constant hash: the same work, the same answer.
      const stored = person?.passwordHash ?? null;
      const ok = await passwordHasher.verify(stored ?? dummyHash(), body.password);
      if (!person || stored === null || !ok) failLogin(state, email, now);
      clearLoginThrottle(state, email);
      if (person.emailVerifiedAt === null) {
        // Only after the password matched, so this reveals nothing to a guesser.
        if (!inSendWindow(state, email, 'verify', now)) issueCode(state, email, 'verify', now, body.deviceId);
        throw new ApiError(403, 'EMAIL_UNVERIFIED');
      }
      return { body: signInPhone(state, person, body.deviceId, body.deviceName ?? null, now) };
    },
  }),

  route('POST', '/v1/auth/password/forgot', {
    public: true,
    body: forgotPasswordBodySchema,
    async handler({ body, state, now }) {
      const { email } = body;
      if (!inSendWindow(state, email, 'reset', now)) {
        if (personByEmail(state, email)) issueCode(state, email, 'reset', now);
        else issueDecoyCode(state, email, 'reset', now);
      }
      return accepted();
    },
  }),

  route('POST', '/v1/auth/password/reset', {
    public: true,
    body: resetPasswordBodySchema,
    async handler({ body, state, now }) {
      const { email } = body;
      // The code first, so a wrong code never learns whether the password rules would have passed.
      const rec = checkCode(state, email, 'reset', body.code, now);
      const person = personByEmail(state, email);
      if (!person) refuseAsWrong(rec); // a decoy never succeeds
      const problems = passwordProblems(body.newPassword, { name: person.name, email });
      if (person.passwordHash && (await passwordHasher.verify(person.passwordHash, body.newPassword))) problems.push('same');
      assertPasswordAllowed('newPassword', problems); // a refusal here leaves the code unspent
      const passwordHash = await passwordHasher.hash(body.newPassword);

      consumeCode(rec, now);
      dropCodes(state, email);
      Object.assign(person, { passwordHash, passwordChangedAt: toIso(now) });
      person.emailVerifiedAt ??= toIso(now); // the code proved the email
      clearLoginThrottle(state, email);
      const signedOutPhones = signOutOtherPhones(state, person.id, body.deviceId, now);
      sendEmail(state, email, 'password_changed', now);
      const session = signInPhone(state, person, body.deviceId, body.deviceName ?? null, now);
      return { body: { ...session, signedOutPhones } };
    },
  }),

  route('POST', '/v1/auth/password/change', {
    person: true,
    body: changePasswordBodySchema,
    async handler({ body, state, now, person: auth }) {
      if (!auth) throw new ApiError(401, 'UNAUTHENTICATED');
      const { person } = auth;
      const email = person.email;
      if (email) assertNotLocked(state, email, now);
      const stored = person.passwordHash;
      const ok = await passwordHasher.verify(stored ?? dummyHash(), body.current);
      if (stored === null || !ok) {
        // A wrong current password counts toward the same lock as a wrong login.
        if (email) failLogin(state, email, now);
        throw new ApiError(401, 'INVALID_CREDENTIALS');
      }
      assertPasswordAllowed('new', passwordProblems(body.new, { name: person.name, email, oldPassword: body.current }));
      const passwordHash = await passwordHasher.hash(body.new);

      if (email) clearLoginThrottle(state, email);
      Object.assign(person, { passwordHash, passwordChangedAt: toIso(now) });
      const signedOutPhones = signOutOtherPhones(state, person.id, auth.deviceId, now);
      if (email) sendEmail(state, email, 'password_changed', now);
      return { body: { signedOutPhones } };
    },
  }),
];
