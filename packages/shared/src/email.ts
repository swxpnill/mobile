import { z } from 'zod';

/** Longest email address (RFC 5321). */
export const EMAIL_MAX_LENGTH = 254;

/** An email as stored and compared: trimmed and lowercased, nothing else (no plus or dot rewriting). */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** An email as typed by a user; the output is the normalised form. */
export const emailInputSchema = z.string().trim().toLowerCase().pipe(z.email().max(EMAIL_MAX_LENGTH));
