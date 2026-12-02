import { index, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { timestamps, tstz } from './columns.ts';

/**
 * One row per mobile number, across every business (TON-62). No tenant_id, so no RLS: only the
 * auth code (`src/auth`) and `services/identity.ts` read or write it, like `refresh_tokens`.
 */
export const people = pgTable('people', {
  id: uuid('id').primaryKey(),
  mobile: text('mobile').notNull().unique('people_mobile_key'),
  name: text('name'),
  ...timestamps,
});

/** A phone a person signed in on: "Signed-in phones" (PR 2) and per-device revoke. Auth code only. */
export const personDevices = pgTable(
  'person_devices',
  {
    id: uuid('id').notNull(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    name: text('name'),
    createdAt: tstz('created_at').notNull(),
    lastSeenAt: tstz('last_seen_at').notNull(),
    revokedAt: tstz('revoked_at'),
  },
  (t) => [
    primaryKey({ name: 'person_devices_pkey', columns: [t.id, t.personId] }),
    index('person_devices_person_idx').on(t.personId),
  ],
);
