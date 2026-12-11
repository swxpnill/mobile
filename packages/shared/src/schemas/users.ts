import { z } from 'zod';
import {
  idSchema,
  mobileInputSchema,
  nameSchema,
  normalizedMobileSchema,
  roleSchema,
  versionSchema,
} from './common.ts';
import { emailInputSchema } from '../email.ts';

export const USER_STATUSES = ['active', 'invited', 'declined', 'expired', 'inactive'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const userSchema = z.object({
  id: idSchema,
  name: nameSchema,
  /** Null or absent until the person has an email (later tasks make it required). */
  email: z.email().nullable().optional(),
  mobile: normalizedMobileSchema,
  role: roleSchema,
  plantIds: z.array(idSchema),
  active: z.boolean(),
  status: z.enum(USER_STATUSES),
  version: versionSchema,
});
export type User = z.infer<typeof userSchema>;

// Plant-count rules depend on role and are enforced server-side (PLANT_RULE), not here.
export const inviteUserBodySchema = z.object({
  name: nameSchema,
  /** They sign in with it (TON-65): an invitation is offered to the person who verified it. */
  email: emailInputSchema,
  mobile: mobileInputSchema,
  role: roleSchema,
  plantIds: z.array(idSchema),
});
export type InviteUserBody = z.output<typeof inviteUserBodySchema>;
export type InviteUserBodyInput = z.input<typeof inviteUserBodySchema>;

export const updateUserBodySchema = z.object({
  name: nameSchema.optional(),
  role: roleSchema.optional(),
  plantIds: z.array(idSchema).optional(),
  version: versionSchema,
});
export type UpdateUserBody = z.infer<typeof updateUserBodySchema>;

/** `PATCH /v1/me/person`: change the person's own mobile number. */
export const updatePersonBodySchema = z.object({ mobile: mobileInputSchema });
export type UpdatePersonBody = z.output<typeof updatePersonBodySchema>;
