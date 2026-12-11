import { customType, index, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { timestamps, tstz } from './columns.ts';
import { people } from './people.ts';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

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
