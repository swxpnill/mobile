import { z } from 'zod';
import { displayNameSchema, idSchema, mobileInputSchema } from './common.ts';
import { deviceNameSchema } from './devices.ts';
import { emailInputSchema } from '../email.ts';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../rules/password.ts';

/** `deviceId` lets the server limit sends per phone; older apps may leave it out. */
export const requestCodeBodySchema = z.object({ mobile: mobileInputSchema, deviceId: idSchema.optional() });
export type RequestCodeBody = z.output<typeof requestCodeBodySchema>;
export type RequestCodeBodyInput = z.input<typeof requestCodeBodySchema>;

export const verifyCodeBodySchema = z.object({
  mobile: mobileInputSchema,
  code: z.string().regex(/^\d{6}$/),
  deviceId: idSchema,
  /** The phone's model, shown in Signed-in phones (TON-62 PR 2); older apps send none. */
  deviceName: deviceNameSchema.optional(),
});
export type VerifyCodeBody = z.output<typeof verifyCodeBodySchema>;
export type VerifyCodeBodyInput = z.input<typeof verifyCodeBodySchema>;

export const tokenPairSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  accessExpiresAt: z.iso.datetime(),
  /** The business the access token is for; null for a person token (signed in, no business chosen). */
  tenantId: idSchema.nullable(),
  /** `sync`: the access token works only on the sync routes (refresh with `scope: 'sync'`). */
  scope: z.literal('sync').optional(),
});
export type TokenPair = z.infer<typeof tokenPairSchema>;

export const refreshBodySchema = z.object({
  refreshToken: z.string().min(1),
  deviceId: idSchema,
  /** Refresh into this business; the answer's `tenantId` is null when it is no longer theirs. */
  tenantId: idSchema.optional(),
  /** A sync-only access token, for a locked phone's sync (TON-62 PR 2); needs `tenantId`. */
  scope: z.literal('sync').optional(),
}).superRefine((b, ctx) => {
  if (b.scope === 'sync' && !b.tenantId) {
    ctx.addIssue({ code: 'custom', path: ['tenantId'], message: 'A sync refresh names the business' });
  }
});
export type RefreshBody = z.infer<typeof refreshBodySchema>;

export const signOutBodySchema = z.object({ refreshToken: z.string().min(1) });
export type SignOutBody = z.infer<typeof signOutBodySchema>;

/** A password as typed: 8–128 characters, never trimmed. Strength rules are `passwordProblems`. */
export const passwordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

/** `POST /v1/auth/register`: a new account; the server emails a code. */
export const registerBodySchema = z.object({
  name: displayNameSchema,
  email: emailInputSchema,
  mobile: mobileInputSchema,
  password: passwordSchema,
  deviceId: idSchema,
});
export type RegisterBody = z.output<typeof registerBodySchema>;
export type RegisterBodyInput = z.input<typeof registerBodySchema>;

export const verifyEmailBodySchema = z.object({
  email: emailInputSchema,
  code: z.string().regex(/^\d{6}$/),
  deviceId: idSchema,
  deviceName: deviceNameSchema.optional(),
});
export type VerifyEmailBody = z.output<typeof verifyEmailBodySchema>;

export const resendEmailCodeBodySchema = z.object({ email: emailInputSchema, deviceId: idSchema });
export type ResendEmailCodeBody = z.output<typeof resendEmailCodeBodySchema>;

export const loginBodySchema = z.object({
  email: emailInputSchema,
  password: passwordSchema,
  deviceId: idSchema,
  deviceName: deviceNameSchema.optional(),
});
export type LoginBody = z.output<typeof loginBodySchema>;

export const forgotPasswordBodySchema = z.object({ email: emailInputSchema, deviceId: idSchema });
export type ForgotPasswordBody = z.output<typeof forgotPasswordBodySchema>;

export const resetPasswordBodySchema = z.object({
  email: emailInputSchema,
  code: z.string().regex(/^\d{6}$/),
  newPassword: passwordSchema,
  deviceId: idSchema,
  deviceName: deviceNameSchema.optional(),
});
export type ResetPasswordBody = z.output<typeof resetPasswordBodySchema>;

export const changePasswordBodySchema = z.object({ current: passwordSchema, new: passwordSchema });
export type ChangePasswordBody = z.output<typeof changePasswordBodySchema>;

/** `200` of register and resend: when the next code may be asked for. */
export const registerResponseSchema = z.object({ resendAfterSeconds: z.number().int().min(0) });
export type RegisterResponse = z.infer<typeof registerResponseSchema>;

/** `200` of `POST /v1/me/password` and the reset: how many other phones were signed out. */
export const changePasswordResponseSchema = z.object({ signedOutPhones: z.number().int().min(0) });
export type ChangePasswordResponse = z.infer<typeof changePasswordResponseSchema>;

/** `details` of `INVALID_CREDENTIALS`. */
export const invalidCredentialsDetailsSchema = z.object({ triesLeft: z.number().int().min(0) });
export type InvalidCredentialsDetails = z.infer<typeof invalidCredentialsDetailsSchema>;
