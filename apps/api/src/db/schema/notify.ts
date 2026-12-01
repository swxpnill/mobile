import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, unique, uuid } from 'drizzle-orm/pg-core';
import { NOTIFICATION_KINDS, type NotificationKind } from '@tonnage/shared';
import { tenantId, tstz } from './columns.ts';
import { tenants } from './org.ts';
import { users } from './users.ts';

/**
 * A person's notification (B4 Ruling 2; F5 Ruling 3): `kind` + `data` only, because copy is rendered
 * on the phone in the viewer's unit basis. No FK on `order_id`: a hard delete removes the rows
 * explicitly (Ruling 7).
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId().references(() => tenants.id),
    userId: uuid('user_id').notNull(),
    kind: text('kind').$type<NotificationKind>().notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    deepLink: text('deep_link').notNull(),
    orderId: uuid('order_id'),
    readAt: tstz('read_at'),
    createdAt: tstz('created_at').notNull(),
  },
  (t) => [
    unique('notifications_tenant_id_id_key').on(t.tenantId, t.id),
    index('notifications_tenant_user_created_idx').on(t.tenantId, t.userId, t.createdAt.desc(), t.id.desc()),
    index('notifications_tenant_order_idx').on(t.tenantId, t.orderId),
    check(
      'notifications_kind_check',
      sql`${t.kind} in (${sql.join(
        NOTIFICATION_KINDS.map((k) => sql.raw(`'${k}'`)),
        sql`, `,
      )})`,
    ),
    foreignKey({ name: 'notifications_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
  ],
);

/** What the worker still has to send, written in the business transaction (spec §5.7). */
export const notificationOutbox = pgTable(
  'notification_outbox',
  {
    id: uuid('id').primaryKey(),
    tenantId: tenantId().references(() => tenants.id),
    channel: text('channel').$type<'push' | 'whatsapp'>().notNull(),
    userId: uuid('user_id'),
    notificationId: uuid('notification_id'),
    orderId: uuid('order_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').$type<'pending' | 'sent' | 'failed'>().notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: tstz('next_attempt_at').notNull(),
    lastError: text('last_error'),
    ticketIds: jsonb('ticket_ids').$type<string[]>(),
    createdAt: tstz('created_at').notNull(),
    sentAt: tstz('sent_at'),
  },
  (t) => [
    index('notification_outbox_status_next_idx').on(t.status, t.nextAttemptAt),
    index('notification_outbox_tenant_order_idx').on(t.tenantId, t.orderId),
    check('notification_outbox_channel_check', sql`${t.channel} in ('push', 'whatsapp')`),
    check('notification_outbox_status_check', sql`${t.status} in ('pending', 'sent', 'failed')`),
    foreignKey({
      name: 'notification_outbox_notification_fk',
      columns: [t.tenantId, t.notificationId],
      foreignColumns: [notifications.tenantId, notifications.id],
    }).onDelete('cascade'),
  ],
);

/** One Expo push token per phone (`device_id`); registering a token moves it to the new person. */
export const pushDevices = pgTable(
  'push_devices',
  {
    tenantId: tenantId().references(() => tenants.id),
    userId: uuid('user_id').notNull(),
    deviceId: text('device_id').notNull(),
    token: text('token').notNull(),
    updatedAt: tstz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'push_devices_pkey', columns: [t.tenantId, t.deviceId] }),
    unique('push_devices_tenant_token_key').on(t.tenantId, t.token),
    index('push_devices_tenant_user_idx').on(t.tenantId, t.userId),
    foreignKey({ name: 'push_devices_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
  ],
);

/** The claim for a tenant's aged-orders digest on an IST day (Ruling 6): one row, one digest. */
export const digestRuns = pgTable(
  'digest_runs',
  {
    tenantId: tenantId().references(() => tenants.id),
    istDate: date('ist_date', { mode: 'string' }).notNull(),
    createdAt: tstz('created_at').notNull(),
  },
  (t) => [primaryKey({ name: 'digest_runs_pkey', columns: [t.tenantId, t.istDate] })],
);
