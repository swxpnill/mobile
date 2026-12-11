import { z } from 'zod';
import { displayNameSchema, idSchema, normalizedMobileSchema, roleSchema } from './common.ts';
import { tokenPairSchema } from './auth.ts';

/** A person: one per mobile number, across every business. `name` is null until they give one. */
export const personSchema = z.object({
  id: idSchema,
  mobile: normalizedMobileSchema,
  /** The sign-in email; null or absent until a later task makes it required. */
  email: z.email().nullable().optional(),
  name: displayNameSchema.nullable(),
});
export type Person = z.infer<typeof personSchema>;

/** A business the person has joined and may enter. */
export const membershipSchema = z.object({
  tenantId: idSchema,
  tenantName: z.string().min(1),
  userId: idSchema,
  role: roleSchema,
  plantIds: z.array(idSchema),
  lastUsedAt: z.iso.datetime().nullable(),
});
export type Membership = z.infer<typeof membershipSchema>;

/** A pending invitation to the person's number; `id` is the invited user's id in that business. */
export const invitationSchema = z.object({
  id: idSchema,
  tenantId: idSchema,
  tenantName: z.string().min(1),
  role: roleSchema,
  plantIds: z.array(idSchema),
  plantNames: z.array(z.string()),
  invitedByName: z.string().nullable(),
  invitedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export type Invitation = z.infer<typeof invitationSchema>;

/**
 * `GET /v1/session`: who is signed in on this phone and where they can go. Businesses are sorted by
 * last use (most recent first, never-used last), then by name.
 */
export const sessionSchema = z.object({
  person: personSchema,
  tenants: z.array(membershipSchema),
  invitations: z.array(invitationSchema),
});
export type Session = z.infer<typeof sessionSchema>;

/** `200` of `POST /v1/auth/verify`: a person token pair plus the session. */
export const verifyResponseSchema = tokenPairSchema.extend({ session: sessionSchema });
export type VerifyResponse = z.infer<typeof verifyResponseSchema>;

/** `200` of the password reset: a person token pair plus how many other phones were signed out. */
export const resetResponseSchema = verifyResponseSchema.extend({ signedOutPhones: z.number().int().min(0) });
export type ResetResponse = z.infer<typeof resetResponseSchema>;

export const tenantSessionBodySchema = z.object({ tenantId: idSchema });
export type TenantSessionBody = z.infer<typeof tenantSessionBodySchema>;

/** An access token for one business (the refresh token is unchanged). */
export const tenantAccessSchema = z.object({
  accessToken: z.string().min(1),
  accessExpiresAt: z.iso.datetime(),
  tenantId: idSchema,
});
export type TenantAccess = z.infer<typeof tenantAccessSchema>;

export const createTenantBodySchema = z.object({
  personName: displayNameSchema,
  tenantName: displayNameSchema,
});
export type CreateTenantBody = z.output<typeof createTenantBodySchema>;

export const createTenantResponseSchema = tenantAccessSchema.extend({
  tenant: z.object({ id: idSchema, name: z.string().min(1) }),
});
export type CreateTenantResponse = z.infer<typeof createTenantResponseSchema>;
