import { z } from 'zod';
import { idSchema, mobileInputSchema } from './common.ts';

/** `deviceId` lets the server limit sends per phone; older apps may leave it out. */
export const requestCodeBodySchema = z.object({ mobile: mobileInputSchema, deviceId: idSchema.optional() });
export type RequestCodeBody = z.output<typeof requestCodeBodySchema>;
export type RequestCodeBodyInput = z.input<typeof requestCodeBodySchema>;

export const verifyCodeBodySchema = z.object({
  mobile: mobileInputSchema,
  code: z.string().regex(/^\d{6}$/),
  deviceId: idSchema,
});
export type VerifyCodeBody = z.output<typeof verifyCodeBodySchema>;
export type VerifyCodeBodyInput = z.input<typeof verifyCodeBodySchema>;

export const tokenPairSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  accessExpiresAt: z.iso.datetime(),
  /** The business the access token is for; null for a person token (signed in, no business chosen). */
  tenantId: idSchema.nullable(),
});
export type TokenPair = z.infer<typeof tokenPairSchema>;

export const refreshBodySchema = z.object({
  refreshToken: z.string().min(1),
  deviceId: idSchema,
  /** Refresh into this business; the answer's `tenantId` is null when it is no longer theirs. */
  tenantId: idSchema.optional(),
});
export type RefreshBody = z.infer<typeof refreshBodySchema>;

export const signOutBodySchema = z.object({ refreshToken: z.string().min(1) });
export type SignOutBody = z.infer<typeof signOutBodySchema>;
