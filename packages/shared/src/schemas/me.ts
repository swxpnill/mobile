import { z } from 'zod';
import {
  designationSchema,
  displayNameSchema,
  idSchema,
  mobileInputSchema, nameSchema,
  normalizedMobileSchema,
  roleSchema,
  unitBasisSchema,
} from './common.ts';

export const meSchema = z.object({
  id: idSchema,
  name: nameSchema,
  mobile: normalizedMobileSchema,
  email: z.email(),
  designation: z.string().nullable(),
  joinedAt: z.iso.datetime().nullable(),
  role: roleSchema,
  plantIds: z.array(idSchema),
  preferences: z.object({ unitBasis: unitBasisSchema }),
  tenant: z.object({ id: idSchema, name: nameSchema }),
});
export type Me = z.infer<typeof meSchema>;

export const updatePreferencesBodySchema = z.object({ unitBasis: unitBasisSchema });
export type UpdatePreferencesBody = z.infer<typeof updatePreferencesBodySchema>;

export const updateMeBodySchema = z
  .object({
    name: displayNameSchema.optional(),
    mobile: mobileInputSchema.optional(),
    designation: designationSchema.optional(),
  })
  .strict()
  .refine((b) => b.name !== undefined || b.mobile !== undefined || b.designation !== undefined, {
    message: 'Nothing to change',
  });
export type UpdateMeBody = z.output<typeof updateMeBodySchema>;
