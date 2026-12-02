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
    unique('users_tenant_id_mobile_key').on(t.tenantId, t.mobile),
    unique('users_tenant_id_id_key').on(t.tenantId, t.id),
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

/** One row per phone per tenant; `id` is the app's deviceId, so the same phone can sign into two tenants. */
export const devices = pgTable(
  'devices',
  {
    id: uuid('id').notNull(),
    tenantId: tenantId().references(() => tenants.id),
    userId: uuid('user_id').notNull(),
    pushToken: text('push_token'),
    appVersion: text('app_version'),
    lastSeenAt: tstz('last_seen_at').notNull(),
    ...timestamps,
  },
  (t) => [
    primaryKey({ name: 'devices_pkey', columns: [t.tenantId, t.id] }),
    index('devices_user_idx').on(t.userId),
    foreignKey({
      name: 'devices_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);
