import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Role, UnitBasis } from '@tonnage/shared';
import { tenantId, timestamps, tstz } from './columns.ts';
import { plants, tenants } from './org.ts';
import { people } from './people.ts';

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId().references(() => tenants.id),
    name: text('name').notNull(),
    mobile: text('mobile').notNull(),
    /** Normalised; an invitation to this email is for the person who has proven it. Null for phone-era rows. */
    email: text('email'),
    role: text('role').$type<Role>().notNull(),
    active: boolean('active').notNull().default(true),
    invitedAt: tstz('invited_at').notNull(),
    /** Last time this membership was entered: "Last used" on Choose business. */
    lastSeenAt: tstz('last_seen_at'),
    /** The person this membership belongs to; null while it is a pending invitation. */
    personId: uuid('person_id').references(() => people.id),
    joinedAt: tstz('joined_at'),
    declinedAt: tstz('declined_at'),
    /** The user who sent (or last re-sent) the invitation, in the same tenant. */
    invitedBy: uuid('invited_by'),
    preferences: jsonb('preferences')
      .$type<{ unitBasis: UnitBasis }>()
      .notNull()
      .default({ unitBasis: 'mt' }),
    version: integer('version').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    // Not unique (TON-65): two memberships of a business may share a mobile; invites check it in code.
    index('users_tenant_mobile_idx').on(t.tenantId, t.mobile),
    unique('users_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('users_tenant_email_lower_key').on(t.tenantId, sql`lower(${t.email})`).where(sql`${t.email} is not null`),
    index('users_mobile_idx').on(t.mobile),
    index('users_person_idx').on(t.personId),
    check(
      'users_role_check',
      sql`${t.role} in ('owner', 'city_staff', 'plant_head', 'supervisor')`,
    ),
  ],
);

export const userPlants = pgTable(
  'user_plants',
  {
    tenantId: tenantId().references(() => tenants.id),
    userId: uuid('user_id').notNull(),
    plantId: uuid('plant_id').notNull(),
    ...timestamps,
  },
  (t) => [
    primaryKey({ name: 'user_plants_pkey', columns: [t.userId, t.plantId] }),
    index('user_plants_plant_idx').on(t.plantId),
    foreignKey({
      name: 'user_plants_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'user_plants_plant_fk',
      columns: [t.tenantId, t.plantId],
      foreignColumns: [plants.tenantId, plants.id],
    }).onDelete('cascade'),
  ],
);

