import { asc, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb, withTenant, type Db } from '../src/db/client.ts';
import { companies, plants } from '../src/db/schema/index.ts';
import {
  buildTestApp,
  closeTestApps,
  ownerInsertCompany,
  ownerInsertTenant,
  ownerInsertUser,
  type TestApp,
} from './helpers.ts';

/** Drizzle wraps the driver error (`Failed query: ...`); the Postgres message is its `cause`. */
const pgError = (message: RegExp) => ({
  cause: expect.objectContaining({ message: expect.stringMatching(message) }),
});

let t: TestApp;
let db: Db;
let tenantA: string;
let tenantB: string;

beforeAll(async () => {
  t = await buildTestApp();
  db = t.db;
});
afterAll(closeTestApps);

beforeEach(async () => {
  await t.reset();
  tenantA = await ownerInsertTenant(t.ownerDb, 'Tenant A');
  tenantB = await ownerInsertTenant(t.ownerDb, 'Tenant B');
});

describe('row-level security as tonnage_app', () => {
  it('Review Focus 4: app role without a tenant sees no rows', async () => {
    await ownerInsertCompany(t.ownerDb, tenantA, 'ALP');
    expect(await db.select().from(companies)).toEqual([]);
  });

  it('withTenant sees only its own rows', async () => {
    await ownerInsertCompany(t.ownerDb, tenantA, 'ALP');
    await ownerInsertCompany(t.ownerDb, tenantB, 'XYZ');
    const codesA = await withTenant(db, tenantA, (tx) =>
      tx.select({ code: companies.code }).from(companies).orderBy(asc(companies.code)),
    );
    expect(codesA.map((r) => r.code)).toEqual(['ALP']);
    const codesB = await withTenant(db, tenantB, (tx) =>
      tx.select({ code: companies.code }).from(companies),
    );
    expect(codesB.map((r) => r.code)).toEqual(['XYZ']);
  });

  it('cannot insert a row for another tenant', async () => {
    const now = new Date('2026-11-03T04:30:00Z');
    await expect(
      withTenant(db, tenantA, (tx) =>
        tx.insert(companies).values({
          id: '019a4b1e-0000-7000-8000-0000000000c1',
          tenantId: tenantB,
          code: 'BAD',
          name: 'Bad',
          orderPrefix: 'BAD',
          createdAt: now,
          updatedAt: now,
        }),
      ),
    ).rejects.toMatchObject(pgError(/row-level security/));
  });

  it('composite FK blocks a plant pointing at another tenant’s company', async () => {
    const companyB = await ownerInsertCompany(t.ownerDb, tenantB, 'XYZ');
    const now = new Date('2026-11-03T04:30:00Z');
    await expect(
      withTenant(db, tenantA, (tx) =>
        tx.insert(plants).values({
          id: '019a4b1e-0000-7000-8000-0000000000d1',
          tenantId: tenantA,
          companyId: companyB,
          name: 'Birchwood',
          location: 'Raipur',
          createdAt: now,
          updatedAt: now,
        }),
      ),
    ).rejects.toMatchObject(pgError(/foreign key/));
  });

  it('tenant setting does not leak to the next transaction on the same connection', async () => {
    await ownerInsertCompany(t.ownerDb, tenantA, 'ALP');
    const single = createDb(inject('appDatabaseUrl'), { max: 1 });
    try {
      const inside = await withTenant(single.db, tenantA, (tx) => tx.select().from(companies));
      expect(inside).toHaveLength(1);
      expect(await single.db.select().from(companies)).toEqual([]);
    } finally {
      await single.close();
    }
  });

  it('auth_lookup_mobile finds users across tenants for login only', async () => {
    await ownerInsertUser(t.ownerDb, tenantA, { mobile: '9100000012', name: 'Rahul' });
    await ownerInsertUser(t.ownerDb, tenantB, {
      mobile: '9100000012',
      name: 'Rahul B',
      active: false,
    });
    await ownerInsertUser(t.ownerDb, tenantB, { mobile: '9100000099', name: 'Someone else' });
    const res = await db.$client.query<{ tenant_name: string; active: boolean }>(
      'select tenant_name, active from auth_lookup_mobile($1) order by tenant_name',
      ['9100000012'],
    );
    expect(res.rows).toEqual([
      { tenant_name: 'Tenant A', active: true },
      { tenant_name: 'Tenant B', active: false },
    ]);
    // The function is the only way across tenants: a direct read still sees nothing.
    expect(await db.execute(sql`select * from users`)).toMatchObject({ rows: [] });
  });

  it('tonnage_app has no direct access to people or person_devices', async () => {
    for (const table of ['people', 'person_devices']) {
      for (const stmt of [
        `select * from ${table}`,
        `delete from ${table}`,
        `update ${table} set id = id`,
      ]) {
        await expect(db.$client.query(stmt), stmt).rejects.toMatchObject({ code: '42501' });
      }
    }
    await expect(
      db.$client.query(`insert into people (id, mobile, created_at, updated_at) values (gen_random_uuid(), '9899900001', now(), now())`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('person_memberships and person_invitations read across tenants for one person only', async () => {
    const person = '019a4b1e-0000-7000-8000-0000000000f1';
    const now = new Date('2026-11-03T04:30:00Z');
    await t.ownerDb.$client.query(
      `insert into people (id, mobile, created_at, updated_at) values ($1, '9100000012', $2, $2)`,
      [person, now],
    );
    const a = await ownerInsertUser(t.ownerDb, tenantA, { mobile: '9100000012', name: 'Rahul' });
    const b = await ownerInsertUser(t.ownerDb, tenantB, { mobile: '9100000012', name: 'Rahul B' });
    await t.ownerDb.$client.query(`update users set person_id = $1, joined_at = $2 where id = any($3)`, [person, now, [a, b]]);
    await t.ownerDb.$client.query(`update users set active = false where id = $1`, [b]);
    const inviter = await ownerInsertUser(t.ownerDb, tenantB, { mobile: '9100000050', name: 'Inviter' });
    const invite = await ownerInsertUser(t.ownerDb, tenantB, { mobile: '9899900002', name: 'New' });
    await t.ownerDb.$client.query(`update users set person_id = null, joined_at = null, invited_by = $1, invited_at = $2 where id = $3`, [inviter, now, invite]);

    // The invited number's person (proven mobile): a phone-era invitation matches by it.
    const invitee = (await t.ownerDb.$client.query<{ id: string }>(`select id from people where mobile = '9899900002'`)).rows[0]!.id;
    const m = await db.$client.query<{ tenant_name: string; user_id: string; active: boolean }>(
      'select tenant_name, user_id, active from person_memberships($1) order by tenant_name',
      [person],
    );
    expect(m.rows).toEqual([
      { tenant_name: 'Tenant A', user_id: a, active: true },
      { tenant_name: 'Tenant B', user_id: b, active: false },
    ]);

    const inv = (at: Date) =>
      db.$client.query<{ user_id: string; tenant_name: string; invited_by_name: string }>(
        'select user_id, tenant_name, invited_by_name from person_invitations_for($1, $2)',
        [invitee, at],
      );
    expect((await inv(new Date(now.getTime() + 1000))).rows).toEqual([
      { user_id: invite, tenant_name: 'Tenant B', invited_by_name: 'Inviter' },
    ]);
    // Expired exactly 7 days after it was sent.
    expect((await inv(new Date(now.getTime() + 7 * 24 * 3600 * 1000))).rows).toEqual([]);
  });

  it('auth_list_devices returns one person live phones only; auth_touch_device names and revives', async () => {
    const [p1, p2] = ['019a4b1e-0000-7000-8000-0000000000f1', '019a4b1e-0000-7000-8000-0000000000f2'];
    const [d1, d2, d3] = [
      '019a4c00-00ff-7000-8000-0000000000d1',
      '019a4c00-00ff-7000-8000-0000000000d2',
      '019a4c00-00ff-7000-8000-0000000000d3',
    ];
    const now = new Date('2026-11-03T04:30:00Z');
    const later = new Date('2026-11-03T05:30:00Z');
    for (const [id, mobile] of [[p1, '9100000012'], [p2, '9100000013']] as const) {
      await t.ownerDb.$client.query(`insert into people (id, mobile, created_at, updated_at) values ($1, $2, $3, $3)`, [id, mobile, now]);
    }
    const touch = (d: string, p: string, at: Date, name: string | null, revive: boolean) =>
      db.$client.query('select auth_touch_device($1, $2, $3, $4, $5)', [d, p, at, name, revive]);
    await touch(d1, p1, now, 'Test Phone A', true);
    await touch(d2, p1, now, null, true);
    await touch(d3, p2, now, null, true);
    await db.$client.query('select auth_revoke_device($1, $2, $3)', [p1, d2, now]);
    // A refresh (no revive) keeps a signed-out phone signed out and keeps its name when none is given.
    await touch(d1, p1, later, null, false);
    await touch(d2, p1, later, null, false);

    const list = () =>
      db.$client.query<{ id: string; name: string | null; last_seen_at: Date }>(
        'select id, name, last_seen_at from auth_list_devices($1) order by id',
        [p1],
      );
    expect((await list()).rows).toEqual([{ id: d1, name: 'Test Phone A', last_seen_at: later }]);
    await touch(d2, p1, later, null, true); // signed in again with OTP
    expect((await list()).rows.map((r) => r.id)).toEqual([d1, d2]);
  });

  it('tonnage_app cannot turn RLS off', async () => {
    await expect(
      db.$client.query('alter table companies disable row level security'),
    ).rejects.toThrow(/must be owner/);
  });
});
