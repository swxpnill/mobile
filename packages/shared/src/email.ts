import { z } from 'zod';

/** Longest email address (RFC 5321). */
export const EMAIL_MAX_LENGTH = 254;

/** How long an emailed code (verify or reset) works after it is sent: 10 minutes (spec 5.3). */
export const EMAIL_CODE_TTL_MS = 10 * 60_000;

/** An email as stored and compared: trimmed and lowercased, nothing else (no plus or dot rewriting). */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** An email as typed by a user; the output is the normalised form. */
export const emailInputSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(EMAIL_MAX_LENGTH));
