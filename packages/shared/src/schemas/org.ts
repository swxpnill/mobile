import { z } from 'zod';
import { idSchema, nameSchema, versionSchema } from './common.ts';

export const gstinSchema = z.string().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/);
export type Gstin = z.infer<typeof gstinSchema>;

const codeSchema = z.string().regex(/^[A-Z]{2,5}$/);
const orderPrefixSchema = z.string().trim().min(1).max(120);
/** A company's colour: one of the 4 unit colour slots, or null for automatic. */
export const colorSlotSchema = z.number().int().min(0).max(3).nullable();

export const companySchema = z.object({
  id: idSchema,
  code: codeSchema,
  name: nameSchema,
  gstin: gstinSchema.nullable(),
  orderPrefix: orderPrefixSchema,
  colorSlot: colorSlotSchema,
  active: z.boolean(),
  version: versionSchema,
});
export type Company = z.infer<typeof companySchema>;

export const createCompanyBodySchema = z.object({
  code: codeSchema,
  name: nameSchema,
  gstin: gstinSchema.nullable(),
  orderPrefix: orderPrefixSchema,
  /** Omitted = automatic (stored null). */
  colorSlot: colorSlotSchema.optional(),
});
export type CreateCompanyBody = z.infer<typeof createCompanyBodySchema>;

export const updateCompanyBodySchema = createCompanyBodySchema.partial().extend({
  version: versionSchema,
  active: z.boolean().optional(),
});
export type UpdateCompanyBody = z.infer<typeof updateCompanyBodySchema>;

export const plantSchema = z.object({
  id: idSchema,
  companyId: idSchema,
  name: nameSchema,
  location: nameSchema,
  active: z.boolean(),
  version: versionSchema,
});
export type Plant = z.infer<typeof plantSchema>;

export const createPlantBodySchema = z.object({
  companyId: idSchema,
  name: nameSchema,
  location: nameSchema,
});
export type CreatePlantBody = z.infer<typeof createPlantBodySchema>;

export const updatePlantBodySchema = createPlantBodySchema.partial().extend({
  version: versionSchema,
  active: z.boolean().optional(),
});
export type UpdatePlantBody = z.infer<typeof updatePlantBodySchema>;
