import { sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../src/db/client.ts';
import { buildTestApp, closeTestApps, ownerInsertTenant, ownerInsertUser, TEST_NOW, type TestApp } from './helpers.ts';

const at = new Date(TEST_NOW).toISOString();

let t: TestApp;
let tenantA: string;
let tenantB: string;
let userA: string;
let userB: string;

beforeAll(async () => {
  t = await buildTestApp();
});
afterAll(closeTestApps);

beforeEach(async () => {
  await t.reset();
  tenantA = await ownerInsertTenant(t.ownerDb, 'Tenant A');
  tenantB = await ownerInsertTenant(t.ownerDb, 'Tenant B');
  userA = await ownerInsertUser(t.ownerDb, tenantA, { mobile: '9100000001', name: 'A' });
  userB = await ownerInsertUser(t.ownerDb, tenantB, { mobile: '9100000002', name: 'B' });
});

const q = (text: string, values: unknown[] = []) => t.ownerDb.$client.query(text, values);

const insertNotification = (tenant: string, user: string, kind = 'order.created', id = uuidv7()) =>
  q(
    `insert into notifications (id, tenant_id, user_id, kind, data, deep_link, order_id, read_at, created_at)
     values ($1, $2, $3, $4, '{}'::jsonb, '/orders/x', null, null, $5)`,
    [id, tenant, user, kind, at],
  ).then(() => id);

const insertOutbox = (tenant: string, status: string, nextAt: string, notificationId: string | null = null) =>
  q(
    `insert into notification_outbox (id, tenant_id, channel, user_id, notification_id, order_id, payload, status,
       attempts, next_attempt_at, created_at)
     values ($1, $2, 'push', null, $3, null, '{}'::jsonb, $4, 0, $5, $6)`,
    [uuidv7(), tenant, notificationId, status, nextAt, at],
  );

const insertDevice = (tenant: string, user: string, device: string, token: string) =>
  q(`insert into push_devices (tenant_id, user_id, device_id, token, updated_at) values ($1, $2, $3, $4, $5)`, [
    tenant,
    user,
    device,
    token,
    at,
  ]);

describe('notifications schema (B4 Task 1)', () => {
  it('tonnage_app sees only its own tenant’s rows in every new table', async () => {
    const na = await insertNotification(tenantA, userA);
    await insertNotification(tenantB, userB);
    await insertOutbox(tenantA, 'pending', at, na);
    await insertOutbox(tenantB, 'pending', at);
    await insertDevice(tenantA, userA, 'd1', 'tok-a');
    await insertDevice(tenantB, userB, 'd1', 'tok-b');
    await q(`insert into digest_runs (tenant_id, ist_date, created_at) values ($1, '2026-11-03', $3), ($2, '2026-11-03', $3)`, [
      tenantA,
      tenantB,
      at,
    ]);
    for (const table of ['notifications', 'notification_outbox', 'push_devices', 'digest_runs']) {
      const rows = await withTenant(t.db, tenantA, (tx) =>
        tx.execute<{ tenant_id: string }>(sql.raw(`select tenant_id from ${table}`)),
      );
      expect(
        rows.rows.map((r) => r.tenant_id),
        table,
      ).toEqual([tenantA]);
    }
  });

  it('a cross-tenant user_id fails the composite FK in notifications and push_devices', async () => {
    await expect(insertNotification(tenantA, userB)).rejects.toThrow(/notifications_user_fk/);
    await expect(insertDevice(tenantA, userB, 'd1', 'tok')).rejects.toThrow(/push_devices_user_fk/);
  });

  it('refuses a kind that is not a notification kind', async () => {
    await expect(insertNotification(tenantA, userA, 'bogus.kind')).rejects.toThrow(/notifications_kind_check/);
  });

  it('deleting a notification cascades to its outbox rows', async () => {
    const n = await insertNotification(tenantA, userA);
    await insertOutbox(tenantA, 'pending', at, n);
    await insertOutbox(tenantA, 'pending', at, null);
    await q(`delete from notifications where id = $1`, [n]);
    const r = await q(`select count(*)::int as c from notification_outbox`);
    expect(r.rows[0].c).toBe(1);
  });

  it('a device id and a token are each unique within a tenant', async () => {
    await insertDevice(tenantA, userA, 'd1', 'tok1');
    await expect(insertDevice(tenantA, userA, 'd1', 'tok2')).rejects.toThrow(/push_devices_pkey/);
    await expect(insertDevice(tenantA, userA, 'd2', 'tok1')).rejects.toThrow(/push_devices_tenant_token_key/);
  });

  it('a second digest_runs row for the same tenant and date fails', async () => {
    const ins = (d: string) => q(`insert into digest_runs (tenant_id, ist_date, created_at) values ($1, $2, $3)`, [tenantA, d, at]);
    await ins('2026-11-03');
    await expect(ins('2026-11-03')).rejects.toThrow(/digest_runs_pkey/);
    await ins('2026-11-04');
  });

  it('outbox_due_tenants(now), as tonnage_app, returns only tenants with due pending rows, across tenants', async () => {
    const past = '2026-11-03T04:00:00.000Z';
    const future = '2026-11-03T05:00:00.000Z';
    await insertOutbox(tenantA, 'pending', past);
    await insertOutbox(tenantA, 'pending', future);
    await insertOutbox(tenantB, 'pending', future);
    await insertOutbox(tenantB, 'sent', past);
    const due = async () =>
      (await t.db.execute<{ id: string }>(sql`select outbox_due_tenants as id from outbox_due_tenants(${at}::timestamptz)`)).rows
        .map((r) => r.id)
        .sort();
    expect(await due()).toEqual([tenantA]);
    await insertOutbox(tenantB, 'pending', past);
    expect(await due()).toEqual([tenantA, tenantB].sort());
  });

  it('active_tenant_ids() lists both tenants, as tonnage_app', async () => {
    const r = await t.db.execute<{ id: string }>(sql`select active_tenant_ids as id from active_tenant_ids()`);
    expect(r.rows.map((x) => x.id).sort()).toEqual([tenantA, tenantB].sort());
  });
});
