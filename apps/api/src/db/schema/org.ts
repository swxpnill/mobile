import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { tenantId, timestamps, tstz } from './columns.ts';

/** No RLS: read by id only, from auth and the pipeline. */
export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  settings: jsonb('settings').notNull(),
  /** Who created it with sign-up; null for seeded and provisioned tenants. */
  createdByPersonId: uuid('created_by_person_id'),
  /** Stored now, enforced later (TON-62 §8). */
  plan: text('plan').notNull().default('trial'),
  trialEndsAt: tstz('trial_ends_at'),
  /** TON-62 PR 3a: when the owner hid the setup guide (null: shown). */
  setupDismissedAt: tstz('setup_dismissed_at'),
  /** Setup steps the owner skipped (only `partners`, `team`). */
  setupSkipped: text('setup_skipped').array().notNull().default(sql`'{}'::text[]`),
  ...timestamps,
});

export const companies = pgTable(
  'companies',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId().references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    gstin: text('gstin'),
    orderPrefix: text('order_prefix').notNull(),
    /** One of the 4 unit colour slots; null = automatic (TON-62 PR 3b). */
    colorSlot: smallint('color_slot'),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    unique('companies_tenant_id_id_key').on(t.tenantId, t.id),
    unique('companies_tenant_id_code_key').on(t.tenantId, t.code),
    check('companies_color_slot_check', sql`${t.colorSlot} between 0 and 3`),
  ],
);

export const plants = pgTable(
  'plants',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId().references(() => tenants.id),
    companyId: uuid('company_id').notNull(),
    name: text('name').notNull(),
    location: text('location').notNull(),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    unique('plants_tenant_id_id_key').on(t.tenantId, t.id),
    foreignKey({
      name: 'plants_company_fk',
      columns: [t.tenantId, t.companyId],
      foreignColumns: [companies.tenantId, companies.id],
    }),
  ],
);
