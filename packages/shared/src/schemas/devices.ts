import { z } from 'zod';
import { idSchema } from './common.ts';

/** "Samsung SM-A125F": 1–60 printable characters, trimmed. */
export const deviceNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}]+$/u, 'No control characters');

/** A phone the person is signed in on (Settings → Security → Signed-in phones). */
export const deviceSchema = z.object({
  id: idSchema,
  name: z.string().nullable(),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
  /** The phone this request came from. */
  current: z.boolean(),
});
export type Device = z.infer<typeof deviceSchema>;

export const deviceListSchema = z.object({ items: z.array(deviceSchema) });
export type DeviceList = z.infer<typeof deviceListSchema>;
