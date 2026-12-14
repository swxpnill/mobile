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

  const addPerson = (email: string | null, mobile: string, verified = false) => {
    const id = uuidv7();
    return owner
      .query(
        `insert into people (id, email, email_verified_at, mobile, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $5)`,
        [id, email, verified ? NOW : null, mobile, NOW],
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
    expect(rows[0]).toMatchObject({ name: 'Rahul Mehta', email: 'rahul.mehta@acme.example' });
    expect(rows[0].email_verified_at).toBeInstanceOf(Date);
    expect(await createPasswordHasher().verify(rows[0].password_hash, DEV_PASSWORD)).toBe(true);
  });

  it('seeds an email and membership email for every joined sample person', async () => {
    const { rows } = await owner.query<{ email: string }>(`select email from people order by email`);
    const joined = SAMPLE_WORLD.users.filter((u) => u.status !== 'invited').map((u) => u.email).sort();
    expect(rows.map((r) => r.email)).toEqual(joined);
    // Every membership has its email, the seeded invitation (Dinesh) included (TON-65 Task 14).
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
    // Every person has an email (TON-65 Task 14: NOT NULL).
    await expect(addPerson(null, '9000000003')).rejects.toMatchObject({ code: '23502' });
  });

  it('allows any number of people to share a mobile (a contact number, never identity)', async () => {
    await addPerson('a@acme.example', '9000000010');
    await addPerson('b@acme.example', '9000000010');
    await addPerson('c@acme.example', '9000000010');
    const count = await owner.query(`select count(*)::int as n from people where mobile = '9000000010'`);
    expect(count.rows[0].n).toBe(3);
  });

  it('the phone sign-in functions and tables are gone', async () => {
    for (const fn of ['auth_lookup_mobile(text)', 'auth_ensure_person(uuid, text, timestamptz)']) {
      const r = await owner.query(`select to_regprocedure($1) as f`, [`public.${fn}`]);
      expect(r.rows[0].f, fn).toBeNull();
    }
    for (const table of ['otp_challenges', 'otp_sends']) {
      const r = await owner.query(`select to_regclass($1) as t`, [`public.${table}`]);
      expect(r.rows[0].t, table).toBeNull();
    }
    const col = await owner.query(
      `select 1 from information_schema.columns where table_name = 'people' and column_name = 'mobile_unproven'`,
    );
    expect(col.rows).toEqual([]);
  });

  describe('person_invitations_for (by verified email)', () => {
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
      const verified = await addPerson('New.Hire@acme.example', '9111111111', true);
      const unverified = await addPerson('new.hire2@acme.example', '9111111112', false);
      expect(await forPerson(verified)).toEqual([inv]);
      expect(await isFor(inv, verified)).toBe(true);
      await owner.query(`update people set email = 'new.hire@acme.example', email_verified_at = null where id = $1`, [verified]);
      expect(await forPerson(verified)).toEqual([]);
      expect(await isFor(inv, verified)).toBe(false);
      // The same mobile never matters.
      await owner.query(`update people set mobile = '9000000030' where id = $1`, [unverified]);
      expect(await forPerson(unverified)).toEqual([]);
    });

    it('an invitation without an email (phone era) is offered to nobody', async () => {
      const inv = await invite(null, '9000000040');
      const holder = await addPerson('t@acme.example', '9000000040', true);
      expect(await forPerson(holder)).toEqual([]);
      expect(await isFor(inv, holder)).toBe(false);
    });

    it('keeps the pending, declined and expiry rules, and the old function is gone', async () => {
      const inv = await invite('late@acme.example', '9000000050');
      const person = await addPerson('late@acme.example', '9000000051', true);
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

  const issue = (
    purpose: string,
    codeDevice: string,
    hash: string,
    sendDevice = 'phone-1',
    email = 'x@acme.example',
    id = uuidv7(),
    decoy = false,
  ) =>
    app.query(`select auth_email_code_issue($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [
      id, email, purpose, hash, codeDevice, sendDevice, NOW, new Date(TEST_NOW + 600_000), decoy,
    ]);

  it('email codes carry the phone that caused them; a real code replaces the real code of another phone', async () => {
    await issue('verify', 'device-1', 'h1');
    let live = await app.query(`select * from auth_email_code_live('x@acme.example', 'verify', 'device-1', true)`);
    expect(live.rows).toHaveLength(1);
    expect(live.rows[0]).toMatchObject({ device_id: 'device-1', code_hash: 'h1', attempts: 0 });
    await issue('verify', 'device-2', 'h2'); // replaces
    await issue('reset', '', 'h3');
    expect((await app.query(`select * from auth_email_code_live('x@acme.example', 'verify', 'device-1', false)`)).rows).toEqual([]);
    live = await app.query(`select * from auth_email_code_live('x@acme.example', 'verify', 'device-2', false)`);
    expect(live.rows).toMatchObject([{ device_id: 'device-2', code_hash: 'h2', decoy: false }]);
    const rowsInTable = await owner.query(`select purpose, device_id from email_codes order by purpose`);
    expect(rowsInTable.rows).toEqual([{ purpose: 'reset', device_id: '' }, { purpose: 'verify', device_id: 'device-2' }]);
    expect((await app.query(`select auth_email_code_bump($1) as n`, [live.rows[0].id])).rows[0].n).toBe(1);
    expect((await app.query(`select auth_email_code_consume($1, $2) as ok`, [live.rows[0].id, NOW])).rows[0].ok).toBe(true);
    expect((await app.query(`select auth_email_code_consume($1, $2) as ok`, [live.rows[0].id, NOW])).rows[0].ok).toBe(false);
    expect((await app.query(`select * from auth_email_code_live('x@acme.example', 'verify', 'device-2', false)`)).rows).toEqual([]);
  });

  it("a decoy replaces only its own phone's row; the holder is the phone of the live real code", async () => {
    const holder = async () => (await app.query(`select auth_email_code_holder('X@acme.example', 'verify') as d`)).rows[0].d;
    expect(await holder()).toBeNull();
    await issue('verify', 'owner', 'real', 'owner');
    await issue('verify', 'stranger', 'fake', 'stranger', 'x@acme.example', uuidv7(), true);
    await issue('verify', 'stranger', 'fake2', 'stranger', 'x@acme.example', uuidv7(), true);
    const rows = await owner.query(`select device_id, code_hash, decoy from email_codes order by device_id`);
    expect(rows.rows).toEqual([
      { device_id: 'owner', code_hash: 'real', decoy: false },
      { device_id: 'stranger', code_hash: 'fake2', decoy: true },
    ]);
    expect(await holder()).toBe('owner');
    // a real code elsewhere replaces the owner's real code and leaves the decoy
    await issue('verify', 'other', 'real2', 'other');
    const after = await owner.query(`select device_id, decoy from email_codes order by device_id`);
    expect(after.rows).toEqual([
      { device_id: 'other', decoy: false },
      { device_id: 'stranger', decoy: true },
    ]);
    expect(await holder()).toBe('other');
    expect((await owner.query(`select 1 from email_sends`)).rows).toHaveLength(4);
  });

  it('a second issue for the same pair is one upsert: one row, the second, attempts reset', async () => {
    const first = uuidv7();
    const second = uuidv7();
    await issue('verify', 'd1', 'h1', 'p', 'x@acme.example', first);
    await app.query(`select auth_email_code_bump($1)`, [first]);
    await issue('verify', 'd2', 'h2', 'p', 'x@acme.example', second);
    const rows = await owner.query(`select id, code_hash, device_id, attempts, used_at, decoy from email_codes`);
    expect(rows.rows).toEqual([{ id: second, code_hash: 'h2', device_id: 'd2', attempts: 0, used_at: null, decoy: false }]);
  });

  it('two sends at once for one (email, purpose) both succeed and leave one live row', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => issue('verify', `d${i}`, `h${i}`, `p${i}`)),
    );
    expect(results.map((r) => r.status)).toEqual(Array(6).fill('fulfilled'));
    const rows = await owner.query(`select 1 from email_codes where email = 'x@acme.example'`);
    expect(rows.rows).toHaveLength(1);
    const sends = await owner.query(`select 1 from email_sends where email = 'x@acme.example'`);
    expect(sends.rows).toHaveLength(6);
  });

  it('a reset send is logged under the real phone and counted for it; emails are lowered', async () => {
    await issue('reset', '', 'h', 'phone-real', 'X@Acme.Example');
    const log = await owner.query(`select email, device_id from email_sends`);
    expect(log.rows).toEqual([{ email: 'x@acme.example', device_id: 'phone-real' }]);
    const c = await app.query(`select * from auth_email_send_counts('reset', 'X@acme.example', 'phone-real', $1)`, [NOW]);
    expect(c.rows).toEqual([{ by_email: 1, by_device: 1 }]);
    expect((await app.query(`select * from auth_email_code_live('X@ACME.example', 'reset', '', false)`)).rows).toHaveLength(1);
  });

  it('issuing prunes that email\'s sends older than a day', async () => {
    await owner.query(
      `insert into email_sends (id, email, purpose, device_id, sent_at) values ($1, 'x@acme.example', 'verify', 'p', $2)`,
      [uuidv7(), new Date(TEST_NOW - 2 * 24 * 3600 * 1000)],
    );
    await issue('verify', 'd', 'h');
    expect((await owner.query(`select 1 from email_sends`)).rows).toHaveLength(1);
  });

  it('auth_email_codes_drop removes every code of the email and no other', async () => {
    await issue('verify', 'd', 'h1');
    await issue('reset', '', 'h2');
    await issue('verify', 'd', 'h3', 'p', 'other@acme.example');
    await app.query(`select auth_email_codes_drop('X@ACME.example')`);
    const left = await owner.query(`select email from email_codes`);
    expect(left.rows).toEqual([{ email: 'other@acme.example' }]);
  });

  it('purpose is checked on codes and sends', async () => {
    await expect(issue('other', 'd', 'h')).rejects.toMatchObject({ code: '23514' });
    await expect(
      app.query(`select auth_email_send_mark('a@acme.example', 'forgot', 'd', $1)`, [NOW]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('send windows exist for unknown emails and count per email and phone', async () => {
    await app.query(`select auth_email_send_mark('ghost@acme.example', 'reset', 'dev-a', $1)`, [NOW]);
    expect((await app.query(`select auth_email_send_last('Ghost@acme.example', 'reset') as at`)).rows[0].at).toEqual(NOW);
    const c = await app.query(`select * from auth_email_send_counts('reset', 'ghost@acme.example', 'dev-a', $1)`, [NOW]);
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
    // A failure while locked counts but does not extend the lock.
    const during = (await fail(new Date(TEST_NOW + 60_000))).rows[0];
    expect(during.failures).toBe(11);
    expect(during.locked_until).toEqual(new Date(TEST_NOW + 900_000));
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
    expect(p).toMatchObject({ name: 'Renamed', mobile: '9000000072' });
    expect(p).not.toHaveProperty('mobile_unproven');
    expect(p).not.toHaveProperty('password_hash');
    expect((await app.query(`select auth_person_password($1) as h`, [id])).rows[0].h).toBe('hash3');
    expect(p.email_verified_at).toEqual(LATER);
  });

  it('two memberships of one business may share a mobile', async () => {
    const add = (email: string) =>
      owner.query(
        `insert into users (id, tenant_id, name, mobile, email, role, invited_at, created_at, updated_at)
         values ($1, $2, 'X', '9000000080', $3, 'city_staff', $4, $4, $4)`,
        [uuidv7(), SAMPLE_WORLD.tenant.id, email, NOW],
      );
    await add('one@acme.example');
    await add('two@acme.example');
    expect((await owner.query(`select 1 from users where mobile = '9000000080'`)).rows).toHaveLength(2);
  });

  it('auth_set_person_mobile copies the mobile to every membership across tenants', async () => {
    const person = await addPerson('m@acme.example', '9000000090', true);
    const other = (await owner.query<{ id: string }>(`insert into tenants (id, name, settings, created_at, updated_at) values ($1, 'Other', '{}', $2, $2) returning id`, [uuidv7(), NOW])).rows[0]!.id;
    const member = (tenant: string) => {
      const id = uuidv7();
      return owner
        .query(
          `insert into users (id, tenant_id, name, mobile, role, invited_at, person_id, joined_at, created_at, updated_at)
           values ($1, $2, 'M', '9000000090', 'owner', $3, $4, $3, $3, $3)`,
          [id, tenant, NOW, person],
        )
        .then(() => id);
    };
    const a = await member(SAMPLE_WORLD.tenant.id);
    const b = await member(other);
    const bystander = await addPerson('by@acme.example', '9000000091', true);
    await app.query(`select auth_set_person_mobile($1, '9000000099', $2)`, [person, LATER]);
    const ps = (await owner.query(`select mobile from people where id = $1`, [person])).rows[0];
    expect(ps).toEqual({ mobile: '9000000099' });
    const us = await owner.query(`select id, mobile, version from users where id = any($1) order by id`, [[a, b]]);
    expect(us.rows.map((r) => r.mobile)).toEqual(['9000000099', '9000000099']);
    expect(us.rows.every((r) => r.version === 2)).toBe(true);
    expect((await owner.query(`select mobile from people where id = $1`, [bystander])).rows[0].mobile).toBe('9000000091');
  });

  it('auth_set_profile: auth_set_person_profile is closed to PUBLIC, open to tonnage_app and updates every membership', async () => {
    const acl = await owner.query<{ pub: boolean; app: boolean }>(
      `select has_function_privilege('public', 'auth_set_person_profile(uuid, text, text, text, boolean, timestamptz)', 'execute') as pub,
              has_function_privilege('tonnage_app', 'auth_set_person_profile(uuid, text, text, text, boolean, timestamptz)', 'execute') as app`,
    );
    expect(acl.rows[0]).toEqual({ pub: false, app: true });
    const person = await addPerson('prof@acme.example', '9000000120', true);
    const other = (await owner.query<{ id: string }>(`insert into tenants (id, name, settings, created_at, updated_at) values ($1, 'Other', '{}', $2, $2) returning id`, [uuidv7(), NOW])).rows[0]!.id;
    const ids: string[] = [];
    for (const tenant of [SAMPLE_WORLD.tenant.id, other]) {
      const id = uuidv7();
      ids.push(id);
      await owner.query(
        `insert into users (id, tenant_id, name, mobile, role, invited_at, person_id, joined_at, created_at, updated_at)
         values ($1, $2, 'Old', '9000000120', 'owner', $3, $4, $3, $3, $3)`,
        [id, tenant, NOW, person],
      );
    }
    await app.query(`select auth_set_person_profile($1, 'New Name', null, 'Director', true, $2)`, [person, LATER]);
    const p = (await owner.query(`select name, mobile, designation from people where id = $1`, [person])).rows[0];
    expect(p).toEqual({ name: 'New Name', mobile: '9000000120', designation: 'Director' });
    const us = await owner.query(`select name, mobile, version from users where id = any($1)`, [ids]);
    expect(us.rows.every((r) => r.name === 'New Name' && r.mobile === '9000000120' && r.version === 2)).toBe(true);
    // A designation-only edit leaves the memberships alone; null with the flag clears it.
    await app.query(`select auth_set_person_profile($1, null, null, null, true, $2)`, [person, LATER]);
    expect((await owner.query(`select designation from people where id = $1`, [person])).rows[0].designation).toBeNull();
    expect((await owner.query(`select version from users where id = any($1)`, [ids])).rows.every((r) => r.version === 2)).toBe(true);
  });

  it('auth_set_password sets and clears the hash', async () => {
    const id = await addPerson('pw@acme.example', '9000000100', true);
    await app.query(`select auth_set_password($1, 'new-hash', $2)`, [id, LATER]);
    let row = (await owner.query(`select password_hash, password_changed_at from people where id = $1`, [id])).rows[0];
    expect(row).toEqual({ password_hash: 'new-hash', password_changed_at: LATER });
    await app.query(`select auth_set_password($1, null, $2)`, [id, new Date(TEST_NOW + 5000)]);
    row = (await owner.query(`select password_hash, password_changed_at from people where id = $1`, [id])).rows[0];
    expect(row).toEqual({ password_hash: null, password_changed_at: new Date(TEST_NOW + 5000) });
  });

  it('auth_link_identity links once; auth_person_by_identity finds the person without a password hash', async () => {
    const id = await addPerson('g@acme.example', '9000000110', true);
    const link = (subject: string, person: string) =>
      app.query(`select auth_link_identity('google', $1, $2, 'g@acme.example', $3) as ok`, [subject, person, NOW]);
    expect((await link('sub-1', id)).rows[0].ok).toBe(true);
    expect((await link('sub-1', id)).rows[0].ok).toBe(false);
    const found = await app.query(`select * from auth_person_by_identity('google', 'sub-1')`);
    expect(found.rows).toHaveLength(1);
    expect(found.rows[0]).toMatchObject({ id, email: 'g@acme.example' });
    expect(found.rows[0]).not.toHaveProperty('password_hash');
    expect((await app.query(`select * from auth_person_by_identity('google', 'nope')`)).rows).toEqual([]);
    // Only the by-email lookup carries the hash.
    expect((await app.query(`select * from auth_person_by_email('g@acme.example', false)`)).rows[0]).toHaveProperty('password_hash');
  });

  it('auth_revoke_other_devices revokes and returns only the live other devices', async () => {
    const person = await addPerson('d@acme.example', '9000000120', true);
    const [keep, live, dead, expired] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    for (const d of [keep, live, dead, expired]) {
      await owner.query(`insert into person_devices (id, person_id, created_at, last_seen_at) values ($1, $2, $3, $3)`, [d, person, NOW]);
    }
    const token = (device: string, revoked: Date | null, expires: Date) =>
      owner.query(
        `insert into refresh_tokens (id, person_id, device_id, token_hash, expires_at, revoked_at, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $7)`,
        [uuidv7(), person, device, uuidv7(), expires, revoked, NOW],
      );
    const future = new Date(TEST_NOW + 86_400_000);
    await token(keep, null, future);
    await token(live, null, future);
    await token(dead, NOW, future); // already revoked
    await token(expired, null, new Date(TEST_NOW - 1000)); // lapsed
    const other = await addPerson('o@acme.example', '9000000121', true);
    const otherDevice = uuidv7();
    await owner.query(`insert into person_devices (id, person_id, created_at, last_seen_at) values ($1, $2, $3, $3)`, [otherDevice, other, NOW]);
    await owner.query(
      `insert into refresh_tokens (id, person_id, device_id, token_hash, expires_at, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $6)`,
      [uuidv7(), other, otherDevice, uuidv7(), future, NOW],
    );
    await app.query(`select * from auth_person($1, true)`, [person]); // the person lock the caller holds first
    const res = await app.query(`select * from auth_revoke_other_devices($1, $2, $3)`, [person, keep, LATER]);
    expect(res.rows).toEqual([{ device_id: live }]);
    const devices = await owner.query(`select id, revoked_at from person_devices where person_id = $1`, [person]);
    const revoked = new Map(devices.rows.map((r) => [r.id, r.revoked_at]));
    expect(revoked.get(live)).toEqual(LATER);
    expect(revoked.get(keep)).toBeNull();
    expect(revoked.get(dead)).toBeNull();
    expect(revoked.get(expired)).toBeNull();
    const tokens = await owner.query(`select device_id, revoked_at from refresh_tokens where person_id = $1`, [person]);
    const tk = new Map(tokens.rows.map((r) => [r.device_id, r.revoked_at]));
    expect(tk.get(live)).toEqual(LATER);
    expect(tk.get(keep)).toBeNull();
    // Another person's device is never touched.
    expect((await owner.query(`select revoked_at from refresh_tokens where person_id = $1`, [other])).rows[0].revoked_at).toBeNull();
    // A null keep (no phone to spare) revokes every live device of the person.
    const all = await app.query(`select * from auth_revoke_other_devices($1, null, $2)`, [person, LATER]);
    expect(all.rows).toEqual([{ device_id: keep }]);
  });
});
