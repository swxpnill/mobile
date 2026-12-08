import {
  OTP_SEND_LIMITS,
  can,
  refreshBodySchema,
  requestCodeBodySchema,
  signOutBodySchema,
  verifyCodeBodySchema,
} from '@tonnage/shared';
import { dropDevice } from '../notifications.ts';
import { DAY, MINUTE, SECOND, fromIso, toIso } from '../clock.ts';
import { ApiError, unauthenticated } from '../errors.ts';
import { route, type RouteDef } from '../router.ts';
import { memberships, sessionOf } from '../people.ts';
import { REFRESH_GRACE_MS, issueTokens, pruneTokens, revokeDevice, touchDevice } from '../sessions.ts';
import { type MockState, type OtpRec, ensurePerson } from '../store.ts';

export const DEV_OTP_CODE = '123456';
export const RESEND_AFTER_SECONDS = 30;
const OTP_TTL_MS = 5 * MINUTE;
const HOUR = 60 * MINUTE;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * MINUTE;

/** OTP record for a mobile, clearing an expired lock. */
function otpFor(state: MockState, mobile: string, now: number): OtpRec {
  const rec = (state.otp[mobile] ??= {
    issuedAt: null,
    consumed: false,
    failures: 0,
    lockedUntil: null,
  });
  if (rec.lockedUntil !== null && now >= fromIso(rec.lockedUntil)) {
    rec.lockedUntil = null;
    rec.failures = 0;
  }
  return rec;
}

const locked = () => new ApiError(429, 'OTP_LOCKED');
const otpInvalid = () => new ApiError(401, 'OTP_INVALID');

const rateLimited = () => new ApiError(429, 'RATE_LIMITED');

/**
 * Refuses a send past the per-number (hour, day) or per-phone (day) limits. Only codes nobody used
 * count (SMS pumping): refusals are not recorded, and a successful verify clears its number and phone.
 */
function checkSendLimits(state: MockState, mobile: string, deviceId: string | undefined, now: number): void {
  const within = (ms: number) => state.otpSends.filter((s) => now - fromIso(s.at) < ms);
  const day = within(DAY);
  if (within(HOUR).filter((s) => s.mobile === mobile).length >= OTP_SEND_LIMITS.perNumberHour) throw rateLimited();
  if (day.filter((s) => s.mobile === mobile).length >= OTP_SEND_LIMITS.perNumberDay) throw rateLimited();
  if (deviceId && day.filter((s) => s.deviceId === deviceId).length >= OTP_SEND_LIMITS.perDeviceDay) throw rateLimited();
}

export const authRoutes: RouteDef[] = [
  route('POST', '/v1/auth/request-code', {
    public: true,
    body: requestCodeBodySchema,
    async handler({ body, state, now }) {
      // Identical for known and unknown numbers: anyone may sign up.
      const otp = otpFor(state, body.mobile, now);
      if (otp.lockedUntil !== null) throw locked();
      if (otp.issuedAt !== null && now - fromIso(otp.issuedAt) < RESEND_AFTER_SECONDS * SECOND) {
        throw new ApiError(429, 'OTP_RESEND_TOO_SOON');
      }
      pruneTokens(state, now);
      checkSendLimits(state, body.mobile, body.deviceId, now);
      state.otpSends.push({ mobile: body.mobile, deviceId: body.deviceId ?? null, at: toIso(now) });
      otp.issuedAt = toIso(now);
      otp.consumed = false;
      return { body: { resendAfterSeconds: RESEND_AFTER_SECONDS } };
    },
  }),

  route('POST', '/v1/auth/verify', {
    public: true,
    body: verifyCodeBodySchema,
    async handler({ body, state, now }) {
      const otp = otpFor(state, body.mobile, now);
      if (otp.lockedUntil !== null) throw locked();
      if (otp.issuedAt === null || otp.consumed) throw otpInvalid();
      if (now - fromIso(otp.issuedAt) >= OTP_TTL_MS) throw new ApiError(401, 'OTP_EXPIRED');
      if (body.code !== DEV_OTP_CODE) {
        otp.failures += 1;
        if (otp.failures >= MAX_FAILURES) {
          otp.lockedUntil = toIso(now + LOCK_MS);
          throw locked();
        }
        throw otpInvalid();
      }

      otp.consumed = true;
      otp.failures = 0;
      state.otpSends = state.otpSends.filter((s) => s.mobile !== body.mobile && s.deviceId !== body.deviceId);
      pruneTokens(state, now);
      const person = ensurePerson(state, body.mobile, null, toIso(now));
      touchDevice(state, person.id, body.deviceId, body.deviceName ?? null, now, true);
      const pair = issueTokens(state, person.id, body.deviceId, null, now);
      return { body: { ...pair, session: sessionOf(state, person, now) } };
    },
  }),

  route('POST', '/v1/auth/refresh', {
    public: true,
    body: refreshBodySchema,
    async handler({ body, state, now }) {
      const rec = state.refreshTokens[body.refreshToken];
      if (!rec || rec.deviceId !== body.deviceId) throw unauthenticated();
      if (!state.people.some((p) => p.id === rec.personId)) throw unauthenticated();
      if (rec.rotatedAt !== null) {
        const successor = rec.successor;
        const successorLive =
          successor !== null && state.refreshTokens[successor.refreshToken]?.revokedAt === null;
        if (now - fromIso(rec.rotatedAt) < REFRESH_GRACE_MS && successorLive) {
          return { body: successor }; // identical retry within the grace window
        }
        revokeDevice(state, rec.personId, rec.deviceId, now); // reuse after grace: treat this phone as stolen
        throw unauthenticated();
      }
      if (rec.revokedAt !== null || now >= fromIso(rec.expiresAt)) throw unauthenticated();

      const membership = body.tenantId
        ? (memberships(state, rec.personId).find((u) => u.tenantId === body.tenantId) ?? null)
        : null;
      // A sync-only token (a locked phone's sync) is for people who capture weights in that business.
      if (body.scope === 'sync' && !(membership && can(membership.role, 'weighment.capture'))) {
        throw new ApiError(403, 'FORBIDDEN');
      }
      touchDevice(state, rec.personId, rec.deviceId, null, now, false);
      const pair = issueTokens(state, rec.personId, rec.deviceId, membership, now, body.scope);
      rec.rotatedAt = toIso(now);
      rec.successor = pair;
      pruneTokens(state, now);
      return { body: pair };
    },
  }),

  route('POST', '/v1/auth/sign-out', {
    public: true,
    body: signOutBodySchema,
    async handler({ body, state, now }) {
      const rec = state.refreshTokens[body.refreshToken];
      if (rec && rec.revokedAt === null) {
        rec.revokedAt = toIso(now);
        for (const u of state.users) if (u.personId === rec.personId) dropDevice(state, u.id, rec.deviceId);
        // Signed out on that phone: it leaves Signed-in phones (its other tokens are already dead or rotate).
        revokeDevice(state, rec.personId, rec.deviceId, now);
      }
      return { status: 204 };
    },
  }),
];
