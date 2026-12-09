import { DEV_PASSWORD, SAMPLE_WORLD } from '@tonnage/shared';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPasswordHasher } from '../src/auth/password.ts';
import { seed } from '../src/db/seed.ts';
import { buildTestApp, closeTestApps, TEST_NOW, type TestApp } from './helpers.ts';

afterEach(closeTestApps);

const NOW = new Date(TEST_NOW);
const LATER = new Date(TEST_NOW + 1000);

describe('email auth data (migration 0013)', () => {
  let t: TestApp;
  let app: TestApp['db']['$client'];
  let owner: TestApp['ownerDb']['$client'];
  beforeEach(async () => {
    t = await buildTestApp();
    await t.reset();
    await seed(t.ownerDb, t.clock);
    app = t.db.$client;
    owner = t.ownerDb.$client;
  });

  const addPerson = (email: string | null, mobile: string, unproven = false, verified = false) => {
    const id = uuidv7();
    return owner
      .query(
        `insert into people (id, email, email_verified_at, mobile, mobile_unproven, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $6)`,
        [id, email, verified ? NOW : null, mobile, unproven, NOW],
      )
      .then(() => id);
  };

  it('closes people and every email table to the runtime role', async () => {
    for (const table of ['people', 'person_identities', 'email_codes', 'email_sends', 'login_throttle']) {
      await expect(app.query(`select * from ${table}`), table).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('auth_person_by_email is case-insensitive and returns the seeded owner, verified, with a password hash', async () => {
    const { rows } = await app.query(`select * from auth_person_by_email('RAHUL.MEHTA@acme.example', false)`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Rahul Mehta', email: 'rahul.mehta@acme.example', mobile_unproven: false });
    expect(rows[0].email_verified_at).toBeInstanceOf(Date);
    expect(await createPasswordHasher().verify(rows[0].password_hash, DEV_PASSWORD)).toBe(true);
  });

  it('seeds an email and membership email for every sample person', async () => {
    const { rows } = await owner.query<{ email: string }>(`select email from people order by email`);
    const joined = SAMPLE_WORLD.users.filter((u) => u.status !== 'invited').map((u) => u.email).sort();
    expect(rows.map((r) => r.email)).toEqual(joined);
    const u = await owner.query(`select count(*)::int as n from users where email is not null`);
    expect(u.rows[0].n).toBe(SAMPLE_WORLD.users.length);
  });

  it('seeding twice keeps one person per email and refuses production', async () => {
    await seed(t.ownerDb, t.clock);
    const n = await owner.query(`select count(*)::int as n from people`);
    expect(n.rows[0].n).toBe(SAMPLE_WORLD.users.filter((u) => u.status !== 'invited').length);
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(seed(t.ownerDb, t.clock)).rejects.toThrow(/production/);
    } finally {
      process.env.NODE_ENV = was;
    }
  });

  it('refuses two people whose emails differ only in case', async () => {
    await addPerson('Case.Test@acme.example', '9000000001');
    await expect(addPerson('case.test@ACME.example', '9000000002')).rejects.toMatchObject({ code: '23505' });
    // Two phone-only people (no email) are fine.
    await addPerson(null, '9000000003');
    await addPerson(null, '9000000004');
  });

  it('allows a repeated mobile only while one side is unproven', async () => {
    await addPerson('a@acme.example', '9000000010', true);
    await addPerson('b@acme.example', '9000000010', true);
    await addPerson('c@acme.example', '9000000010', false);
    await expect(addPerson('d@acme.example', '9000000010', false)).rejects.toMatchObject({ code: '23505' });
  });

  it('the phone lookup skips a person whose mobile is unproven', async () => {
    const proven = await addPerson('p@acme.example', '9000000020', false);
    await addPerson('q@acme.example', '9000000020', true);
    const found = await app.query(`select id from auth_ensure_person($1, '9000000020', $2)`, [uuidv7(), NOW]);
    expect(found.rows).toEqual([{ id: proven }]);
    // With only an unproven holder, the phone makes its own, separate person.
    await addPerson('r@acme.example', '9000000021', true);
    const own = await app.query(`select id from auth_ensure_person($1, '9000000021', $2)`, [uuidv7(), NOW]);
    expect(own.rows).toHaveLength(1);
    const count = await owner.query(`select count(*)::int as n from people where mobile = '9000000021'`);
    expect(count.rows[0].n).toBe(2);
    // auth_lookup_mobile does not find memberships of an unproven person.
    const unproven = await addPerson('s@acme.example', '9000000022', true);
    await owner.query(
      `insert into users (id, tenant_id, name, mobile, role, invited_at, person_id, joined_at, created_at, updated_at)
       values ($1, $2, 'S', '9000000022', 'owner', $3, $4, $3, $3, $3)`,
      [uuidv7(), SAMPLE_WORLD.tenant.id, NOW, unproven],
    );
    expect((await app.query(`select * from auth_lookup_mobile('9000000022')`)).rows).toEqual([]);
  });

  describe('person_invitations_for (the hybrid rule)', () => {
    const invite = async (email: string | null, mobile: string) => {
      const id = uuidv7();
      await owner.query(
        `insert into users (id, tenant_id, name, mobile, email, role, invited_at, created_at, updated_at)
         values ($1, $2, 'Invitee', $3, $4, 'city_staff', $5, $5, $5)`,
        [id, SAMPLE_WORLD.tenant.id, mobile, email, NOW],
      );
      return id;
    };
    const forPerson = async (person: string, at = LATER) =>
      (await app.query<{ user_id: string }>(`select user_id from person_invitations_for($1, $2)`, [person, at])).rows.map(
        (r) => r.user_id,
      );
    const isFor = async (user: string, person: string) =>
      (await app.query<{ ok: boolean }>(`select invitation_is_for($1, $2) as ok`, [user, person])).rows[0]!.ok;

    it('an email invitation matches the verified email only', async () => {
      const inv = await invite('new.hire@acme.example', '9000000030');
      const verified = await addPerson('New.Hire@acme.example', '9111111111', true, true);
      const unverified = await addPerson('new.hire2@acme.example', '9111111112', true, false);
      expect(await forPerson(verified)).toEqual([inv]);
      expect(await isFor(inv, verified)).toBe(true);
      await owner.query(`update people set email = 'new.hire@acme.example', email_verified_at = null where id = $1`, [verified]);
      expect(await forPerson(verified)).toEqual([]);
      expect(await isFor(inv, verified)).toBe(false);
      // The same mobile never matters for an invitation that has an email.
      await owner.query(`update people set mobile = '9000000030', mobile_unproven = false where id = $1`, [unverified]);
      expect(await forPerson(unverified)).toEqual([]);
    });

    it('an invitation without an email matches a proven mobile and not an unproven one', async () => {
      const inv = await invite(null, '9000000040');
      const typed = await addPerson('t@acme.example', '9000000040', true, true);
      expect(await forPerson(typed)).toEqual([]);
      expect(await isFor(inv, typed)).toBe(false);
      await owner.query(`update people set mobile_unproven = false where id = $1`, [typed]);
      expect(await forPerson(typed)).toEqual([inv]);
      expect(await isFor(inv, typed)).toBe(true);
    });

    it('keeps the pending, declined and expiry rules, and the old function is gone', async () => {
      const inv = await invite('late@acme.example', '9000000050');
      const person = await addPerson('late@acme.example', '9000000051', true, true);
      expect(await forPerson(person, new Date(NOW.getTime() + 7 * 24 * 3600 * 1000))).toEqual([]);
      await owner.query(`update users set declined_at = $1 where id = $2`, [NOW, inv]);
      expect(await forPerson(person)).toEqual([]);
      await expect(app.query(`select * from person_invitations('9000000050', $1)`, [NOW])).rejects.toMatchObject({ code: '42883' });
    });
  });

  it('a membership email is unique within a business, case-insensitively', async () => {
    const add = (email: string, mobile: string) =>
      owner.query(
        `insert into users (id, tenant_id, name, mobile, email, role, invited_at, created_at, updated_at)
         values ($1, $2, 'X', $3, $4, 'city_staff', $5, $5, $5)`,
        [uuidv7(), SAMPLE_WORLD.tenant.id, mobile, email, NOW],
      );
    await add('dup@acme.example', '9000000060');
    await expect(add('DUP@acme.example', '9000000061')).rejects.toMatchObject({ code: '23505' });
  });

  it('email codes carry the phone that caused them, one live code per (email, purpose)', async () => {
    const issue = (purpose: string, device: string, hash: string) =>
      app.query(`select auth_email_code_issue($1, 'x@acme.example', $2, $3, $4, $5, $6)`, [
        uuidv7(), purpose, hash, device, NOW, new Date(TEST_NOW + 600_000),
      ]);
    await issue('verify', 'device-1', 'h1');
    let live = await app.query(`select * from auth_email_code_live('x@acme.example', 'verify', true)`);
    expect(live.rows).toHaveLength(1);
    expect(live.rows[0]).toMatchObject({ device_id: 'device-1', code_hash: 'h1', attempts: 0 });
    await issue('verify', 'device-2', 'h2'); // replaces
    await issue('reset', '', 'h3');
    live = await app.query(`select * from auth_email_code_live('x@acme.example', 'verify', false)`);
    expect(live.rows).toMatchObject([{ device_id: 'device-2', code_hash: 'h2' }]);
    const rowsInTable = await owner.query(`select purpose, device_id from email_codes order by purpose`);
    expect(rowsInTable.rows).toEqual([{ purpose: 'reset', device_id: '' }, { purpose: 'verify', device_id: 'device-2' }]);
    expect((await app.query(`select auth_email_code_bump($1) as n`, [live.rows[0].id])).rows[0].n).toBe(1);
    await app.query(`select auth_email_code_consume($1, $2)`, [live.rows[0].id, NOW]);
    expect((await app.query(`select * from auth_email_code_live('x@acme.example', 'verify', false)`)).rows).toEqual([]);
    await expect(
      owner.query(`insert into email_codes (id, email, purpose, code_hash, expires_at, device_id, sent_at)
                   values ($1, 'y@acme.example', 'other', 'h', $2, '', $2)`, [uuidv7(), NOW]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('send windows exist for unknown emails and count per email and phone', async () => {
    await app.query(`select auth_email_send_mark('ghost@acme.example', 'forgot', 'dev-a', $1)`, [NOW]);
    expect((await app.query(`select auth_email_send_last('ghost@acme.example', 'forgot') as at`)).rows[0].at).toEqual(NOW);
    const c = await app.query(`select * from auth_email_send_counts('forgot', 'ghost@acme.example', 'dev-a', $1)`, [NOW]);
    expect(c.rows).toEqual([{ by_email: 1, by_device: 1 }]);
  });

  it('login throttle counts, locks on the 10th failure, and clears; unknown emails too', async () => {
    const fail = (at: Date) =>
      app.query(`select * from auth_login_throttle_fail('nobody@acme.example', $1, 10, 900)`, [at]);
    for (let i = 1; i < 10; i++) expect((await fail(NOW)).rows[0]).toEqual({ failures: i, locked_until: null });
    const tenth = (await fail(NOW)).rows[0];
    expect(tenth.failures).toBe(10);
    expect(tenth.locked_until).toEqual(new Date(TEST_NOW + 900_000));
    const get = (at: Date) => app.query(`select * from auth_login_throttle_get('nobody@acme.example', $1)`, [at]);
    expect((await get(NOW)).rows).toHaveLength(1);
    expect((await get(new Date(TEST_NOW + 900_000))).rows).toEqual([]); // half-open: ended at exactly 15:00
    // The first failure after an ended lock starts a new count.
    expect((await fail(new Date(TEST_NOW + 900_000))).rows[0]).toEqual({ failures: 1, locked_until: null });
    await app.query(`select auth_login_throttle_clear('nobody@acme.example')`);
    expect((await get(NOW)).rows).toEqual([]);
  });

  it('creates, updates and verifies a person through the functions', async () => {
    const id = uuidv7();
    const created = await app.query(`select * from auth_create_person($1, 'New@Acme.example', 'New', '9000000070', 'hash1', $2)`, [id, NOW]);
    expect(created.rows).toEqual([{ id }]);
    const again = await app.query(`select * from auth_create_person($1, 'new@acme.example', 'Dup', '9000000071', 'hash2', $2)`, [uuidv7(), NOW]);
    expect(again.rows).toEqual([]);
    const upd = await app.query(`select auth_update_unverified_person($1, 'Renamed', '9000000072', 'hash3', $2) as ok`, [id, LATER]);
    expect(upd.rows[0].ok).toBe(true);
    await app.query(`select auth_mark_verified($1, $2)`, [id, LATER]);
    expect((await app.query(`select auth_update_unverified_person($1, 'X', '9000000073', 'h', $2) as ok`, [id, LATER])).rows[0].ok).toBe(false);
    const p = (await app.query(`select * from auth_person($1, false)`, [id])).rows[0];
    expect(p).toMatchObject({ name: 'Renamed', mobile: '9000000072', mobile_unproven: true, password_hash: 'hash3' });
    expect(p.email_verified_at).toEqual(LATER);
  });
});
