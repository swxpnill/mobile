import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLE_WORLD } from '@tonnage/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as drizzleMigrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { describe, expect, inject, it } from 'vitest';
import { migrate } from '../src/db/migrate.ts';

/**
 * Tables with a tenant_id column that are deliberately not under RLS. None since 0009 (refresh tokens
 * belong to a person). Keep in step with rls.sql.
 */
const RLS_EXEMPT: string[] = [];

/** The tenant tables so far, so the catalog check below can never pass vacuously. */
const TENANT_TABLES = [
  'activity_log',
  'broker_ledger',
  'companies',
  'contact_numbers',
  'digest_runs',
  'drafts',
  'idempotency_keys',
  'notification_outbox',
  'notifications',
  'number_series',
  'order_lines',
  'orders',
  'parties',
  'party_addresses',
  'party_contacts',
  'plants',
  'product_companies',
  'products',
  'push_devices',
  'sub_orders',
  'sync_events',
  'tenant_sync_clock',
  'truck_allocations',
  'truck_plan_lines',
  'truck_tombstones',
  'trucks',
  'user_plants',
  'users',
  'vehicle_request_lines',
  'vehicle_requests',
  'weighment_rejections',
  'weighments',
];

/** Every public table with a tenant_id column, and whether it has RLS on and how many tenant_isolation policies. */
async function tenantTableCatalog(client: pg.Client) {
  const r = await client.query<{ relname: string; rls: boolean; policies: number }>(
    `select c.relname, c.relrowsecurity as rls,
            (select count(*)::int from pg_policies p
              where p.schemaname = 'public' and p.tablename = c.relname
                and p.policyname = 'tenant_isolation') as policies
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')
        and exists (select 1 from pg_attribute a
                     where a.attrelid = c.oid and a.attname = 'tenant_id'
                       and a.attnum > 0 and not a.attisdropped)
      order by c.relname`,
  );
  return r.rows;
}

async function withOwner<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: inject('ownerDatabaseUrl') });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

describe('migrate', () => {
  it('puts every public table with a tenant_id column under RLS with one tenant_isolation policy, except the exemptions', async () => {
    await withOwner(async (client) => {
      const rows = await tenantTableCatalog(client);
      const covered = rows.filter((r) => !RLS_EXEMPT.includes(r.relname));
      expect(covered.map((r) => r.relname)).toEqual(TENANT_TABLES);
      for (const row of covered) expect(row, row.relname).toMatchObject({ rls: true, policies: 1 });
    });
  });

  it('covers a table a later migration adds with tenant_id, without anyone listing it', async () => {
    await withOwner(async (client) => {
      await client.query(
        'create table public.zz_rls_probe (id uuid primary key, tenant_id uuid not null)',
      );
      try {
        await migrate(inject('ownerDatabaseUrl'), inject('appDatabaseUrl'));
        const rows = await tenantTableCatalog(client);
        expect(rows.find((r) => r.relname === 'zz_rls_probe')).toEqual({
          relname: 'zz_rls_probe',
          rls: true,
          policies: 1,
        });
      } finally {
        await client.query('drop table public.zz_rls_probe');
      }
    });
  });

  it('keeps the email sign-in lookup function closed to PUBLIC and open to tonnage_app', async () => {
    await withOwner(async (client) => {
      const fn = 'public.auth_person_by_email(text, boolean)';
      const r = await client.query<{ pub: boolean; app: boolean }>(
        `select has_function_privilege('public', $1, 'execute') as pub,
                has_function_privilege('tonnage_app', $1, 'execute') as app`,
        [fn],
      );
      expect(r.rows).toEqual([{ pub: false, app: true }]);
    });
  });

  it('tonnage_app may read tenants and update only settings, the setup guide fields and updated_at; never insert or delete', async () => {
    const check = () =>
      withOwner(async (client) => {
        const r = await client.query<{ privilege: string; granted: boolean }>(
          `select p as privilege, has_table_privilege('tonnage_app', 'public.tenants', p) as granted
             from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
           union all
           select 'UPDATE(' || a.attname || ')', has_column_privilege('tonnage_app', 'public.tenants', a.attname, 'UPDATE')
             from pg_attribute a
            where a.attrelid = 'public.tenants'::regclass and a.attnum > 0 and not a.attisdropped`,
        );
        return Object.fromEntries(r.rows.map((row) => [row.privilege, row.granted]));
      });
    const expected = {
      SELECT: true,
      INSERT: false,
      UPDATE: false,
      DELETE: false,
      TRUNCATE: false,
      'UPDATE(id)': false,
      'UPDATE(name)': false,
      'UPDATE(settings)': true,
      'UPDATE(created_at)': false,
      'UPDATE(updated_at)': true,
      'UPDATE(created_by_person_id)': false,
      'UPDATE(plan)': false,
      'UPDATE(trial_ends_at)': false,
      // TON-62 PR 3a: the owner hides the setup guide and skips steps.
      'UPDATE(setup_dismissed_at)': true,
      'UPDATE(setup_skipped)': true,
    };
    expect(await check()).toEqual(expected);
    // rls.sql re-grants DML on every table each run, then narrows tenants again: still the same.
    await migrate(inject('ownerDatabaseUrl'), inject('appDatabaseUrl'));
    expect(await check()).toEqual(expected);

    // And as the app role itself.
    const app = new pg.Client({ connectionString: inject('appDatabaseUrl') });
    await app.connect();
    try {
      for (const stmt of [
        `insert into tenants (id, name, settings, created_at, updated_at) values (gen_random_uuid(), 'X', '{}', now(), now())`,
        `delete from tenants`,
        `update tenants set name = 'X'`,
      ]) {
        await expect(app.query(stmt), stmt).rejects.toMatchObject({ code: '42501' });
      }
      await expect(app.query(`update tenants set settings = settings, updated_at = updated_at`)).resolves.toBeDefined();
      await expect(app.query(`update tenants set setup_dismissed_at = null, setup_skipped = '{}'`)).resolves.toBeDefined();
      const cols = await app.query<{ setup_dismissed_at: Date | null; setup_skipped: string[] }>(
        `select setup_dismissed_at, setup_skipped from tenants limit 1`,
      );
      expect(cols.rows.every((r) => r.setup_dismissed_at === null && Array.isArray(r.setup_skipped))).toBe(true);
    } finally {
      await app.end();
    }
  });

  it('companies.color_slot is a nullable smallint limited to 0–3', async () => {
    await withOwner(async (client) => {
      const col = await client.query<{ data_type: string; is_nullable: string }>(
        `select data_type, is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'companies' and column_name = 'color_slot'`,
      );
      expect(col.rows).toEqual([{ data_type: 'smallint', is_nullable: 'YES' }]);
      const check = await client.query<{ def: string }>(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'companies_color_slot_check'`,
      );
      expect(check.rows.map((r) => r.def)).toEqual([expect.stringMatching(/color_slot >= 0\) AND \(color_slot <= 3|BETWEEN 0 AND 3/i)]);
    });
  });

  it('running migrate twice is a no-op and leaves one tenant_isolation policy per table', async () => {
    // Global setup has already migrated once; run it twice more.
    await migrate(inject('ownerDatabaseUrl'), inject('appDatabaseUrl'));
    await migrate(inject('ownerDatabaseUrl'), inject('appDatabaseUrl'));

    const client = new pg.Client({ connectionString: inject('ownerDatabaseUrl') });
    await client.connect();
    try {
      const policies = await client.query<{ tablename: string; n: number }>(
        `select tablename, count(*)::int as n from pg_policies
         where schemaname = 'public' and policyname = 'tenant_isolation'
         group by tablename order by tablename`,
      );
      expect(policies.rows).toEqual(TENANT_TABLES.map((tablename) => ({ tablename, n: 1 })));

      const rls = await client.query<{ relname: string }>(
        `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity order by c.relname`,
      );
      expect(rls.rows.map((r) => r.relname)).toEqual(TENANT_TABLES);

      const role = await client.query<{
        rolbypassrls: boolean;
        rolsuper: boolean;
        rolcanlogin: boolean;
      }>(`select rolbypassrls, rolsuper, rolcanlogin from pg_roles where rolname = 'tonnage_app'`);
      expect(role.rows).toEqual([{ rolbypassrls: false, rolsuper: false, rolcanlogin: true }]);

      const owned = await client.query(
        `select tablename from pg_tables where schemaname = 'public' and tableowner = 'tonnage_app'`,
      );
      expect(owned.rows).toEqual([]);
    } finally {
      await client.end();
    }

    // The app role still logs in with the password from its URL.
    const app = new pg.Client({ connectionString: inject('appDatabaseUrl') });
    await app.connect();
    await app.end();
  });
});

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'drizzle');
const otherDb = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};

/** A fresh database migrated only up to `lastIdx` (a copy of the migrations with a cut journal). */
async function databaseAt(name: string, lastIdx: number): Promise<{ owner: string; app: string }> {
  const owner = otherDb(inject('ownerDatabaseUrl'), name);
  const app = otherDb(inject('appDatabaseUrl'), name);
  await withOwner(async (c) => {
    await c.query(`drop database if exists ${name} with (force)`);
    await c.query(`create database ${name}`);
  });
  await migrateThrough(owner, lastIdx);
  return { owner, app };
}

/** Applies the drizzle migrations up to and including `lastIdx` (no RLS file), as the owner. */
async function migrateThrough(owner: string, lastIdx: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'tonnage-migrations-'));
  try {
    cpSync(MIGRATIONS, dir, { recursive: true });
    const journalPath = join(dir, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= lastIdx);
    writeFileSync(journalPath, JSON.stringify(journal));
    const client = new pg.Client({ connectionString: owner });
    await client.connect();
    try {
      await drizzleMigrate(drizzle({ client }), { migrationsFolder: dir });
    } finally {
      await client.end();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('migration 0008 (people) on a B4 database', () => {
  it('links joined users to one person per mobile, leaves invitations unlinked, moves phones and drops refresh tokens', async () => {
    const db = await databaseAt('tonnage_migrate_0008', 7);
    const w = SAMPLE_WORLD;
    const rahul = w.users.find((u) => u.name === 'Rahul Mehta')!;
    const dinesh = w.users.find((u) => u.name === 'Dinesh Nair')!;
    const other = '019a4b1e-0000-7000-8000-00000000b001';
    const rahulInOther = '019a4b1e-0000-7000-8000-00000000b002';
    const invitedOnly = '019a4b1e-0000-7000-8000-00000000b003';
    const phone = '019a4b1e-0000-7000-8000-00000000d001';
    const created = new Date('2026-11-01T00:00:00Z');
    const later = new Date('2026-11-20T00:00:00Z');

    const c = new pg.Client({ connectionString: db.owner });
    await c.connect();
    try {
      // The B4 seed's org layer (no plants needed here), plus a second business holding Rahul's
      // number and an invitation for a number that never signed in anywhere.
      for (const [id, name] of [[w.tenant.id, w.tenant.name], [other, 'Other Group']]) {
        await c.query(
          `insert into tenants (id, name, settings, created_at, updated_at) values ($1, $2, '{}', $3, $3)`,
          [id, name, created],
        );
      }
      const insertUser = (id: string, tenantId: string, u: { name: string; mobile: string; role: string }, seen: Date | null) =>
        c.query(
          `insert into users (id, tenant_id, name, mobile, role, invited_at, last_seen_at, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, $7, $6, $6)`,
          [id, tenantId, u.name, u.mobile, u.role, created, seen],
        );
      for (const u of w.users) await insertUser(u.id, w.tenant.id, u, u.status === 'invited' ? null : created);
      await insertUser(rahulInOther, other, { ...rahul, name: 'Rahul A.' }, later);
      await insertUser(invitedOnly, other, { name: 'New Person', mobile: '9899900002', role: 'supervisor' }, null);
      // The same phone registered in both businesses (B4 kept devices per tenant).
      await c.query(
        `insert into devices (id, tenant_id, user_id, last_seen_at, created_at, updated_at)
         values ($1, $2, $3, $4, $4, $4), ($1, $5, $6, $7, $7, $7)`,
        [phone, w.tenant.id, rahul.id, created, other, rahulInOther, later],
      );
      await c.query(
        `insert into refresh_tokens (id, tenant_id, user_id, device_id, token_hash, expires_at, created_at, updated_at)
         values (gen_random_uuid(), $1, $2, $3, 'h1', $4, $4, $4)`,
        [w.tenant.id, rahul.id, phone, later],
      );

      // Through 0013: 0014 (TON-65) then removes these phone-era people, which has its own case below.
      await migrateThrough(db.owner, 13);

      const joinedMobiles = new Set(w.users.filter((u) => u.status !== 'invited').map((u) => u.mobile));
      const people = await c.query<{ id: string; mobile: string }>('select id, mobile from people');
      expect(people.rows.map((p) => p.mobile).sort()).toEqual([...joinedMobiles].sort());

      const users = await c.query<{ id: string; mobile: string; person_id: string | null; joined_at: Date | null }>(
        'select id, mobile, person_id, joined_at from users',
      );
      const byId = new Map(users.rows.map((u) => [u.id, u]));
      const personOf = new Map(people.rows.map((p) => [p.mobile, p.id]));
      for (const u of w.users.filter((x) => x.status !== 'invited')) {
        expect(byId.get(u.id)?.person_id, u.name).toBe(personOf.get(u.mobile));
        expect(byId.get(u.id)?.joined_at?.getTime(), u.name).toBe(created.getTime());
      }
      // One person for Rahul's number across both businesses.
      expect(byId.get(rahulInOther)?.person_id).toBe(personOf.get(rahul.mobile));
      expect(byId.get(dinesh.id)).toMatchObject({ person_id: null, joined_at: null });
      expect(byId.get(invitedOnly)).toMatchObject({ person_id: null, joined_at: null });

      const devices = await c.query('select id, person_id, last_seen_at from person_devices');
      expect(devices.rows).toEqual([{ id: phone, person_id: personOf.get(rahul.mobile), last_seen_at: later }]);
      expect((await c.query('select * from refresh_tokens')).rows).toEqual([]);

      const tenants = await c.query<{ plan: string; trial_ends_at: Date }>('select plan, trial_ends_at from tenants');
      for (const t of tenants.rows) {
        expect(t.plan).toBe('trial');
        expect(t.trial_ends_at.getTime()).toBe(created.getTime() + 60 * 24 * 3600 * 1000);
      }
    } finally {
      await c.end();
      await withOwner((o) => o.query('drop database if exists tonnage_migrate_0008 with (force)'));
    }
  });
});

describe('migration 0014 (phone OTP removed) on a 0013 database', () => {
  it('removes email-less people with their phones and tokens, keeps their memberships unlinked and inactive, makes email required', async () => {
    const db = await databaseAt('tonnage_migrate_0014', 13);
    const w = SAMPLE_WORLD;
    const at = new Date('2026-12-01T00:00:00Z');
    const phoneEra = '019a4b1e-0000-7000-8000-00000000c001';
    const emailPerson = '019a4b1e-0000-7000-8000-00000000c002';
    const phoneEraUser = '019a4b1e-0000-7000-8000-00000000c003';
    const emailUser = '019a4b1e-0000-7000-8000-00000000c004';
    const phone = '019a4b1e-0000-7000-8000-00000000d014';
    const c = new pg.Client({ connectionString: db.owner });
    await c.connect();
    try {
      await c.query(`insert into tenants (id, name, settings, created_by_person_id, created_at, updated_at)
                     values ($1, $2, '{}', $3, $4, $4)`, [w.tenant.id, w.tenant.name, phoneEra, at]);
      await c.query(
        `insert into people (id, mobile, email, email_verified_at, mobile_unproven, created_at, updated_at)
         values ($1, '+919899900011', null, null, false, $3, $3), ($2, '+919899900012', 'kept@acme.example', $3, true, $3, $3)`,
        [phoneEra, emailPerson, at],
      );
      for (const [id, person, mobile] of [[phoneEraUser, phoneEra, '+919899900011'], [emailUser, emailPerson, '+919899900012']]) {
        await c.query(
          `insert into users (id, tenant_id, name, mobile, role, invited_at, person_id, joined_at, created_at, updated_at)
           values ($1, $2, 'U', $3, 'owner', $4, $5, $4, $4, $4)`,
          [id, w.tenant.id, mobile, at, person],
        );
      }
      await c.query(`insert into person_devices (id, person_id, created_at, last_seen_at) values ($1, $2, $3, $3)`, [phone, phoneEra, at]);
      await c.query(
        `insert into refresh_tokens (id, person_id, device_id, token_hash, expires_at, created_at, updated_at)
         values (gen_random_uuid(), $1, $2, 'h14', $3, $3, $3)`,
        [phoneEra, phone, new Date('2027-01-01T00:00:00Z')],
      );

      await migrateThrough(db.owner, 14);

      expect((await c.query('select id from people')).rows).toEqual([{ id: emailPerson }]);
      expect((await c.query('select * from person_devices')).rows).toEqual([]);
      expect((await c.query('select * from refresh_tokens')).rows).toEqual([]);
      const users = await c.query<{ id: string; person_id: string | null; active: boolean }>(
        'select id, person_id, active from users order by id',
      );
      expect(users.rows).toEqual([
        { id: phoneEraUser, person_id: null, active: false },
        { id: emailUser, person_id: emailPerson, active: true },
      ]);
      expect((await c.query('select created_by_person_id from tenants')).rows).toEqual([{ created_by_person_id: null }]);
      await expect(
        c.query(`insert into people (id, mobile, created_at, updated_at) values (gen_random_uuid(), '+919899900013', $1, $1)`, [at]),
      ).rejects.toMatchObject({ code: '23502' });
      const cols = await c.query(`select 1 from information_schema.columns where table_name = 'people' and column_name = 'mobile_unproven'`);
      expect(cols.rows).toEqual([]);
      expect((await c.query(`select to_regclass('public.otp_challenges') as a, to_regclass('public.otp_sends') as b`)).rows).toEqual([
        { a: null, b: null },
      ]);
    } finally {
      await c.end();
      await withOwner((o) => o.query('drop database if exists tonnage_migrate_0014 with (force)'));
    }
  });
});
