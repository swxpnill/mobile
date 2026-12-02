import { boolean, customType, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { timestamps, tstz } from './columns.ts';
import { people } from './people.ts';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/** No RLS: one row per mobile, read before the tenant is known (the mock's `OtpRec`). */
export const otpChallenges = pgTable('otp_challenges', {
  mobile: text('mobile').primaryKey(),
  /** HMAC-SHA256 of `mobile:code` (key derived from JWT_SECRET), hex. Never the code itself. */
  codeHash: text('code_hash'),
  issuedAt: tstz('issued_at'),
  consumed: boolean('consumed').notNull().default(false),
  failures: integer('failures').notNull().default(0),
  lockedUntil: tstz('locked_until'),
  ...timestamps,
});

/**
 * One code sent (TON-62 send limits): kept a day, counted per number and per phone. Codes that led
 * to a sign-in are removed then (only unused codes count). No tenant, no RLS; `src/auth` only.
 */
export const otpSends = pgTable(
  'otp_sends',
  {
    id: uuid('id').primaryKey(),
    mobile: text('mobile').notNull(),
    deviceId: uuid('device_id'),
    sentAt: tstz('sent_at').notNull(),
  },
  (t) => [index('otp_sends_mobile_idx').on(t.mobile, t.sentAt), index('otp_sends_device_idx').on(t.deviceId, t.sentAt)],
);

/**
 * A person's session on one phone (TON-62): no tenant, so no RLS; looked up by hash, and only
 * `src/auth` touches it. Each refresh names the business it wants an access token for.
 */
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    deviceId: uuid('device_id').notNull(),
    /** SHA-256 of the token, hex. Never the token itself. */
    tokenHash: text('token_hash').notNull().unique('refresh_tokens_token_hash_key'),
    expiresAt: tstz('expires_at').notNull(),
    revokedAt: tstz('revoked_at'),
    rotatedAt: tstz('rotated_at'),
    /** The successor pair, AES-256-GCM sealed, kept for the refresh grace window. */
    successorEnc: bytea('successor_enc'),
    ...timestamps,
  },
  (t) => [index('refresh_tokens_person_device_idx').on(t.personId, t.deviceId)],
);
