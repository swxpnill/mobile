import { z } from 'zod';
import { SETUP_STEPS, SKIPPABLE_STEPS } from '../rules/setup.ts';

const stepKey = z.enum(SETUP_STEPS);

/** `GET /v1/setup` and every setup write (TON-62 PR 3a). */
export const setupStatusSchema = z.object({
  offered: z.boolean(),
  dismissed: z.boolean(),
  complete: z.boolean(),
  doneCount: z.number().int().min(0).max(7),
  total: z.literal(7),
  next: stepKey.nullable(),
  steps: z.array(
    z.object({
      key: stepKey,
      state: z.enum(['done', 'skipped', 'todo']),
      summary: z.string().nullable(),
      skippable: z.boolean(),
      waitingFor: z.array(stepKey),
    }),
  ),
});

/** `POST /v1/setup/skip` and `/unskip`: only the skippable steps (D4). */
export const setupSkipBodySchema = z.object({ step: z.enum(SKIPPABLE_STEPS) });
export type SetupSkipBody = z.infer<typeof setupSkipBodySchema>;
