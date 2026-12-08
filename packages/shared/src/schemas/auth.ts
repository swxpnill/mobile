import { z } from 'zod';
import { idSchema, mobileInputSchema } from './common.ts';
import { deviceNameSchema } from './devices.ts';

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
