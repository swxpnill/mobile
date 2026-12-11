import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { timestamps, tstz } from './columns.ts';

/**
 * One row per mobile number, across every business (TON-62). No tenant_id, so no RLS: only the
 * auth code (`src/auth`) and `services/identity.ts` read or write it, like `refresh_tokens`.
 */
export const people = pgTable(
  'people',
  {
    id: uuid('id').primaryKey(),
    /**
     * A profile field for Call and WhatsApp. Proven mobiles (phone OTP, the seed) are unique; one
     * typed at register or in the profile is `mobileUnproven` and may repeat. Never identity.
     */
    mobile: text('mobile').notNull(),
    /** True once the mobile was typed by the person; nothing sets it back. Removed with phone OTP (TON-65 Task 14). */
    mobileUnproven: boolean('mobile_unproven').notNull().default(false),
    name: text('name'),
    /** Normalised (trim, lower case). Null only for a phone-OTP person, until TON-65 Task 14 deletes them. */
    email: text('email'),
    emailVerifiedAt: tstz('email_verified_at'),
    /** Argon2id PHC string; null for a person who only uses Google. */
    passwordHash: text('password_hash'),
    passwordChangedAt: tstz('password_changed_at'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('people_email_lower_key').on(sql`lower(${t.email})`).where(sql`${t.email} is not null`),
    uniqueIndex('people_mobile_proven_key').on(t.mobile).where(sql`not ${t.mobileUnproven}`),
  ],
);

/**
 * A linked sign-in provider (Google, PR 3). Auth code only, through `auth_*` functions.
 */
export const personIdentities = pgTable(
  'person_identities',
  {
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    email: text('email').notNull(),
    createdAt: tstz('created_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'person_identities_pkey', columns: [t.provider, t.subject] }),
    index('person_identities_person_idx').on(t.personId),
  ],
);

/**
 * One live code per (email, purpose); only its keyed hash is stored. `deviceId` is the phone that
 * caused the send (empty for a reset code, which is not bound to a phone). No tenant, no RLS;
 * reached only through `auth_email_code_*`.
 */
export const emailCodes = pgTable(
  'email_codes',
  {
    id: uuid('id').primaryKey(),
    email: text('email').notNull(),
    purpose: text('purpose').notNull(),
    codeHash: text('code_hash').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    usedAt: tstz('used_at'),
    deviceId: text('device_id').notNull(),
    sentAt: tstz('sent_at').notNull(),
    /** A decoy (spec 5.2): stored like a real code, never mailed, never succeeds. */
    decoy: boolean('decoy').notNull().default(false),
  },
  (t) => [
    // One live code per (email, purpose, phone): a stranger's decoy never replaces the owner's real code.
    uniqueIndex('email_codes_email_purpose_device_key').on(t.email, t.purpose, t.deviceId),
    check('email_codes_purpose_check', sql`${t.purpose} in ('verify', 'reset')`),
  ],
);

/**
 * Every email send attempt, for the 30 s window and the hourly limits (like `otp_sends`). Rows exist
 * for unknown emails too, so known and unknown answer alike. Kept a day. Via `auth_email_send_*`.
 */
export const emailSends = pgTable(
  'email_sends',
  {
    id: uuid('id').primaryKey(),
    email: text('email').notNull(),
    purpose: text('purpose').notNull(),
    deviceId: text('device_id').notNull(),
    sentAt: tstz('sent_at').notNull(),
  },
  (t) => [
    index('email_sends_email_idx').on(t.email, t.purpose, t.sentAt),
    index('email_sends_device_idx').on(t.deviceId, t.purpose, t.sentAt),
    check('email_sends_purpose_check', sql`${t.purpose} in ('verify', 'reset')`),
  ],
);

/** Failed-login counter per normalised email, whether or not an account exists. Via `auth_login_throttle_*`. */
export const loginThrottle = pgTable('login_throttle', {
  email: text('email').primaryKey(),
  failures: integer('failures').notNull().default(0),
  lockedUntil: tstz('locked_until'),
  updatedAt: tstz('updated_at').notNull(),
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
