-- Runs after the drizzle migrations, on every `migrate`, as the migration role (the table owner).
-- Idempotent: every statement can run again on an already-migrated database.
-- Expects the session setting `tonnage.app_password` (set by migrate.ts, as a bound parameter).

-- 1. The runtime role. Roles are cluster-wide, so it may already exist from another database.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'tonnage_app') then
    begin
      create role tonnage_app login nobypassrls;
    exception when duplicate_object then
      null; -- another database's migrate created it concurrently
    end;
  end if;
  if exists (select 1 from pg_roles where rolname = 'tonnage_app' and (rolsuper or rolbypassrls)) then
    raise exception 'tonnage_app must not be a superuser or BYPASSRLS';
  end if;
  execute format('alter role tonnage_app with login password %L', current_setting('tonnage.app_password'));
end
$$;

-- 2. DML on every table, now and for tables later migrations create. Never ownership.
grant usage on schema public to tonnage_app;
grant select, insert, update, delete on all tables in schema public to tonnage_app;
alter default privileges in schema public grant select, insert, update, delete on tables to tonnage_app;

-- 2b. `tenants` is the one table without RLS, so the runtime role gets only what it needs: read, and
-- update of the settings (PATCH /v1/settings). Tenants are created and removed by the owner role
-- (seed, provisioning), never by the API. Revoking table-level UPDATE also drops column grants, so
-- the column grant follows it; re-running after step 2 lands in the same state.
revoke insert, delete on public.tenants from tonnage_app;
revoke update on public.tenants from tonnage_app;
grant update (settings, setup_dismissed_at, setup_skipped, updated_at) on public.tenants to tonnage_app;

-- 3. Tenant isolation, on every public table with a tenant_id column, so a table a later migration
-- adds is covered without anyone listing it. Nothing is exempt today (refresh_tokens lost its
-- tenant_id in 0009: tokens belong to a person); keep the list in step with test/migrate.test.ts.
-- `tenants` has no tenant_id column. `nullif(..., '')`: once a transaction-local setting has ended,
-- the session reports '' rather than null, and ''::uuid would raise instead of matching nothing.
do $$
declare
  t text;
begin
  for t in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
       and c.relname <> all (array['refresh_tokens'])
       and exists (select 1 from pg_attribute a
                    where a.attrelid = c.oid and a.attname = 'tenant_id'
                      and a.attnum > 0 and not a.attisdropped)
     order by c.relname
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on public.%I', t);
    execute format(
      'create policy tenant_isolation on public.%I
         using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
         with check (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  end loop;
end
$$;

-- 4. Sign-in lookup across tenants (before the tenant is known). Runs as its owner, the migration
-- role, which owns the tables and so is not subject to RLS (no FORCE ROW LEVEL SECURITY).
create or replace function public.auth_lookup_mobile(p_mobile text)
returns table(tenant_id uuid, user_id uuid, active boolean, tenant_name text)
language sql
stable
security definer
set search_path = public
as $$
  select u.tenant_id, u.id, u.active, t.name
  from public.users u
  join public.tenants t on t.id = u.tenant_id
  where u.mobile = p_mobile
    -- a mobile typed by its person (never proven) is not identity: those memberships are not found by it
    and not exists (select 1 from public.people pe where pe.id = u.person_id and pe.mobile_unproven)
$$;
revoke all on function public.auth_lookup_mobile(text) from public;
grant execute on function public.auth_lookup_mobile(text) to tonnage_app;

-- 5. The worker's cross-tenant lookups (B4 Ruling 2). The functions are created by migration 0007
-- (owned by the migration role, security definer, closed to PUBLIC); the role only exists once this
-- file has run, so the grants live here.
grant execute on function public.outbox_due_tenants(timestamptz) to tonnage_app;
grant execute on function public.active_tenant_ids() to tonnage_app;

-- 6. People (TON-62): global, no tenant_id, no RLS. Only the auth code reaches them, through the
-- security-definer functions below and in later migrations; the runtime role has no direct access.
-- Step 2 grants DML on every table, so this runs after it each time.
revoke all on public.people, public.person_devices from tonnage_app;
-- TON-65: the email sign-in tables are closed the same way. They hold no tenant data, but `people` is
-- touched in the same steps as the codes and the throttle (register, verify, reset), so every one of
-- them goes through the `auth_*` functions below: one door, one place to read what the code may do.
revoke all on public.person_identities, public.email_codes, public.email_sends, public.login_throttle from tonnage_app;

-- 7. A signed-in person's businesses and invitations across tenants, and sign-up's business insert.
-- Defined here, not in a migration, so every migrate brings them up to date (drop first: a changed
-- result type cannot be replaced). Owned by the migration role, closed to PUBLIC.
drop function if exists public.person_memberships(uuid);
create function public.person_memberships(p_person uuid)
returns table(tenant_id uuid, tenant_name text, user_id uuid, role text, plant_ids uuid[],
              last_seen_at timestamptz, active boolean, joined_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select u.tenant_id, t.name, u.id, u.role,
         coalesce((select array_agg(up.plant_id order by up.plant_id) from public.user_plants up where up.user_id = u.id), '{}'),
         u.last_seen_at, u.active, u.joined_at
  from public.users u
  join public.tenants t on t.id = u.tenant_id
  where u.person_id = p_person and u.joined_at is not null
$$;
revoke all on function public.person_memberships(uuid) from public;
grant execute on function public.person_memberships(uuid) to tonnage_app;

-- Whether invitation `p_user` (a users row with no person yet) is for person `p_person`, the one rule
-- the offer and accept both use (mirrors the mock's `invitationIsFor`). An invitation WITH an email is
-- for the person whose VERIFIED email equals it; one WITHOUT (phone era) matches by mobile, but never
-- a mobile the person typed and nobody proved. Removed with the phone-era branch in TON-65 Task 14.
drop function if exists public.invitation_is_for(uuid, uuid);
create function public.invitation_is_for(p_user uuid, p_person uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
      from public.users u, public.people p
     where u.id = p_user and p.id = p_person and u.person_id is null
       and case
             when u.email is not null then p.email_verified_at is not null and lower(p.email) = lower(u.email)
             else u.mobile = p.mobile and not p.mobile_unproven
           end
  )
$$;
revoke all on function public.invitation_is_for(uuid, uuid) from public;
grant execute on function public.invitation_is_for(uuid, uuid) to tonnage_app;

-- Pending invitations for a person: not joined, not declined, active, sent less than 7 days ago.
drop function if exists public.person_invitations(text, timestamptz);
drop function if exists public.person_invitations_for(uuid, timestamptz);
create function public.person_invitations_for(p_person uuid, p_now timestamptz)
returns table(user_id uuid, tenant_id uuid, tenant_name text, role text, plant_ids uuid[], plant_names text[],
              invited_by_name text, invited_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select u.id, u.tenant_id, t.name, u.role,
         coalesce((select array_agg(up.plant_id order by up.plant_id) from public.user_plants up where up.user_id = u.id), '{}'),
         coalesce((select array_agg(p.name order by up.plant_id) from public.user_plants up
                    join public.plants p on p.id = up.plant_id where up.user_id = u.id), '{}'),
         (select b.name from public.users b where b.id = u.invited_by and b.tenant_id = u.tenant_id),
         u.invited_at
  from public.users u
  join public.tenants t on t.id = u.tenant_id
  where u.person_id is null and u.active
    and u.joined_at is null and u.declined_at is null
    and u.invited_at > p_now - interval '7 days'
    and public.invitation_is_for(u.id, p_person)
$$;
revoke all on function public.person_invitations_for(uuid, timestamptz) from public;
grant execute on function public.person_invitations_for(uuid, timestamptz) to tonnage_app;

-- An invitation's tenant and state by the invited user's id (accept and decline find its tenant).
drop function if exists public.invitation_by_id(uuid);
create function public.invitation_by_id(p_user uuid)
returns table(tenant_id uuid, mobile text, person_id uuid, active boolean, joined_at timestamptz,
              declined_at timestamptz, invited_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select u.tenant_id, u.mobile, u.person_id, u.active, u.joined_at, u.declined_at, u.invited_at
  from public.users u where u.id = p_user
$$;
revoke all on function public.invitation_by_id(uuid) from public;
grant execute on function public.invitation_by_id(uuid) to tonnage_app;

-- Sign-up creates a business: the one insert into tenants the runtime role may make.
drop function if exists public.create_tenant(uuid, text, jsonb, uuid, timestamptz, timestamptz);
create function public.create_tenant(p_id uuid, p_name text, p_settings jsonb, p_person uuid,
                                     p_now timestamptz, p_trial_ends timestamptz)
returns void
language sql volatile security definer set search_path = public
as $$
  insert into public.tenants (id, name, settings, created_by_person_id, plan, trial_ends_at, created_at, updated_at)
  values (p_id, p_name, p_settings, p_person, 'trial', p_trial_ends, p_now, p_now)
$$;
revoke all on function public.create_tenant(uuid, text, jsonb, uuid, timestamptz, timestamptz) from public;
grant execute on function public.create_tenant(uuid, text, jsonb, uuid, timestamptz, timestamptz) to tonnage_app;

-- 8. Sign-in's reads and writes of people and their phones (TON-62), for the auth code only. The
-- runtime role has no direct access to these tables (step 6); these functions are the way in.

-- The (phone OTP) person for a number, created on first use; a person whose mobile is unproven is never it. `on conflict do update` returns the row in both
-- cases and takes its row lock, so two first sign-ins of one number make one person.
drop function if exists public.auth_ensure_person(uuid, text, timestamptz);
create function public.auth_ensure_person(p_id uuid, p_mobile text, p_now timestamptz)
returns table(id uuid, mobile text, name text)
language sql volatile security definer set search_path = public
as $$
  insert into public.people as p (id, mobile, name, created_at, updated_at)
  values (p_id, p_mobile, null, p_now, p_now)
  on conflict (mobile) where not mobile_unproven do update set mobile = excluded.mobile
  returning p.id, p.mobile, p.name
$$;
revoke all on function public.auth_ensure_person(uuid, text, timestamptz) from public;
grant execute on function public.auth_ensure_person(uuid, text, timestamptz) to tonnage_app;

-- A person by id; with p_lock, holds the person's row lock for the transaction. That lock orders
-- every rotation and revoke of the person's refresh tokens (taken before any token row's).
drop function if exists public.auth_person(uuid, boolean);
-- No password hash here (it is read by email at login, or by auth_person_password): the hash does not
-- travel with every request's person lookup.
create function public.auth_person(p_id uuid, p_lock boolean)
returns table(id uuid, mobile text, name text, email text, email_verified_at timestamptz,
              password_changed_at timestamptz, mobile_unproven boolean)
language plpgsql volatile security definer set search_path = public
as $$
begin
  if p_lock then
    return query select p.id, p.mobile, p.name, p.email, p.email_verified_at,
                        p.password_changed_at, p.mobile_unproven
                   from public.people p where p.id = p_id for no key update;
  else
    return query select p.id, p.mobile, p.name, p.email, p.email_verified_at,
                        p.password_changed_at, p.mobile_unproven
                   from public.people p where p.id = p_id;
  end if;
end
$$;
revoke all on function public.auth_person(uuid, boolean) from public;
grant execute on function public.auth_person(uuid, boolean) to tonnage_app;

-- Sets the person's name (sign-up's "Your name").
drop function if exists public.auth_set_person_name(uuid, text, timestamptz);
create function public.auth_set_person_name(p_id uuid, p_name text, p_now timestamptz)
returns void
language sql volatile security definer set search_path = public
as $$
  update public.people set name = p_name, updated_at = p_now where id = p_id
$$;
revoke all on function public.auth_set_person_name(uuid, text, timestamptz) from public;
grant execute on function public.auth_set_person_name(uuid, text, timestamptz) to tonnage_app;

-- A phone the person used: created, or seen again. A name replaces the stored one (null keeps it).
-- `p_revive` (a fresh OTP sign-in) lists a signed-out phone again; a refresh never does.
drop function if exists public.auth_touch_device(uuid, uuid, timestamptz);
drop function if exists public.auth_touch_device(uuid, uuid, timestamptz, text, boolean);
create function public.auth_touch_device(
  p_device uuid, p_person uuid, p_now timestamptz, p_name text, p_revive boolean
)
returns void
language sql volatile security definer set search_path = public
as $$
  insert into public.person_devices (id, person_id, name, created_at, last_seen_at)
  values (p_device, p_person, p_name, p_now, p_now)
  on conflict (id, person_id) do update set
    last_seen_at = excluded.last_seen_at,
    name = coalesce(excluded.name, public.person_devices.name),
    revoked_at = case when p_revive then null else public.person_devices.revoked_at end
$$;
revoke all on function public.auth_touch_device(uuid, uuid, timestamptz, text, boolean) from public;
grant execute on function public.auth_touch_device(uuid, uuid, timestamptz, text, boolean) to tonnage_app;

-- The person's signed-in phones (Settings -> Security), newest use first; signed-out ones left out.
drop function if exists public.auth_list_devices(uuid);
create function public.auth_list_devices(p_person uuid)
returns table (id uuid, name text, created_at timestamptz, last_seen_at timestamptz)
language sql stable security definer set search_path = public
as $$
  select d.id, d.name, d.created_at, d.last_seen_at
    from public.person_devices d
   where d.person_id = p_person and d.revoked_at is null
   order by d.last_seen_at desc, d.id
$$;
revoke all on function public.auth_list_devices(uuid) from public;
grant execute on function public.auth_list_devices(uuid) to tonnage_app;

-- Whether the phone is (or was) the person's: signing out another phone checks it, signed out or not.
drop function if exists public.auth_has_device(uuid, uuid);
create function public.auth_has_device(p_person uuid, p_device uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.person_devices where person_id = p_person and id = p_device)
$$;
revoke all on function public.auth_has_device(uuid, uuid) from public;
grant execute on function public.auth_has_device(uuid, uuid) to tonnage_app;

-- Marks the person's phone signed out everywhere (reuse detection, sign out of a phone).
drop function if exists public.auth_revoke_device(uuid, uuid, timestamptz);
create function public.auth_revoke_device(p_person uuid, p_device uuid, p_now timestamptz)
returns void
language sql volatile security definer set search_path = public
as $$
  update public.person_devices set revoked_at = coalesce(revoked_at, p_now)
  where person_id = p_person and id = p_device
$$;
revoke all on function public.auth_revoke_device(uuid, uuid, timestamptz) from public;
grant execute on function public.auth_revoke_device(uuid, uuid, timestamptz) to tonnage_app;

-- 9. Email + password sign-in (TON-65, migration 0013). The runtime role has no table access to
-- people, person_identities, email_codes, email_sends or login_throttle (step 6): these are the way in.
-- Emails arrive normalised (trim, lower case) from the app; the lookups also compare case-insensitively.

-- The person with this email (null email never matches); with p_lock, holds the person's row lock.
drop function if exists public.auth_person_by_email(text, boolean);
create function public.auth_person_by_email(p_email text, p_lock boolean)
returns table(id uuid, mobile text, name text, email text, email_verified_at timestamptz,
              password_hash text, password_changed_at timestamptz, mobile_unproven boolean)
language plpgsql volatile security definer set search_path = public
as $$
begin
  if p_lock then
    return query select p.id, p.mobile, p.name, p.email, p.email_verified_at, p.password_hash,
                        p.password_changed_at, p.mobile_unproven
                   from public.people p where lower(p.email) = lower(p_email) for no key update;
  else
    return query select p.id, p.mobile, p.name, p.email, p.email_verified_at, p.password_hash,
                        p.password_changed_at, p.mobile_unproven
                   from public.people p where lower(p.email) = lower(p_email);
  end if;
end
$$;
revoke all on function public.auth_person_by_email(text, boolean) from public;
grant execute on function public.auth_person_by_email(text, boolean) to tonnage_app;

-- The stored password hash (null when none), for the one caller that checks a password after finding the
-- person another way (change password).
drop function if exists public.auth_person_password(uuid);
create function public.auth_person_password(p_id uuid)
returns text
language sql stable security definer set search_path = public
as $$
  select password_hash from public.people where id = p_id
$$;
revoke all on function public.auth_person_password(uuid) from public;
grant execute on function public.auth_person_password(uuid) to tonnage_app;

-- Register: a new unverified person with a typed (so unproven) mobile. Returns the id, or no row when
-- the email already has a person (two registers of one email make one person; the loser then takes the
-- existing row through auth_person_by_email).
drop function if exists public.auth_create_person(uuid, text, text, text, text, timestamptz);
create function public.auth_create_person(p_id uuid, p_email text, p_name text, p_mobile text,
                                          p_hash text, p_now timestamptz)
returns table(id uuid)
language sql volatile security definer set search_path = public
as $$
  insert into public.people as p (id, mobile, mobile_unproven, name, email, password_hash,
                                  password_changed_at, created_at, updated_at)
  values (p_id, p_mobile, true, p_name, lower(p_email), p_hash, p_now, p_now, p_now)
  on conflict ((lower(email))) where email is not null do nothing
  returning p.id
$$;
revoke all on function public.auth_create_person(uuid, text, text, text, text, timestamptz) from public;
grant execute on function public.auth_create_person(uuid, text, text, text, text, timestamptz) to tonnage_app;

-- Register again on an email nobody has proven: the new registration replaces name, mobile (unproven)
-- and password (pre-hijack defence). True when a row was changed; a verified person is never touched.
drop function if exists public.auth_update_unverified_person(uuid, text, text, text, timestamptz);
create function public.auth_update_unverified_person(p_person uuid, p_name text, p_mobile text,
                                                     p_hash text, p_now timestamptz)
returns boolean
language plpgsql volatile security definer set search_path = public
as $$
begin
  update public.people
     set name = p_name, mobile = p_mobile, mobile_unproven = true, password_hash = p_hash,
         password_changed_at = p_now, updated_at = p_now
   where id = p_person and email_verified_at is null;
  return found;
end
$$;
revoke all on function public.auth_update_unverified_person(uuid, text, text, text, timestamptz) from public;
grant execute on function public.auth_update_unverified_person(uuid, text, text, text, timestamptz) to tonnage_app;

-- Reset or change password (a null hash clears it: Google linking an unverified account).
drop function if exists public.auth_set_password(uuid, text, timestamptz);
create function public.auth_set_password(p_person uuid, p_hash text, p_now timestamptz)
returns void
language sql volatile security definer set search_path = public
as $$
  update public.people set password_hash = p_hash, password_changed_at = p_now, updated_at = p_now
   where id = p_person
$$;
revoke all on function public.auth_set_password(uuid, text, timestamptz) from public;
grant execute on function public.auth_set_password(uuid, text, timestamptz) to tonnage_app;

-- A login re-hashes a password stored at an older Argon2 cost: compare-and-set (only while the stored
-- hash is still p_old, so a reset or change committed meanwhile wins), and password_changed_at is kept
-- (the password itself did not change). True when the row was updated.
drop function if exists public.auth_rehash_password(uuid, text, text);
create function public.auth_rehash_password(p_person uuid, p_old text, p_new text)
returns boolean
language plpgsql volatile security definer set search_path = public
as $$
begin
  update public.people set password_hash = p_new where id = p_person and password_hash = p_old;
  return found;
end
$$;
revoke all on function public.auth_rehash_password(uuid, text, text) from public;
grant execute on function public.auth_rehash_password(uuid, text, text) to tonnage_app;

-- The email is proven (a code, or Google): keeps the first time.
drop function if exists public.auth_mark_verified(uuid, timestamptz);
create function public.auth_mark_verified(p_person uuid, p_now timestamptz)
returns void
language sql volatile security definer set search_path = public
as $$
  update public.people set email_verified_at = coalesce(email_verified_at, p_now), updated_at = p_now
   where id = p_person
$$;
revoke all on function public.auth_mark_verified(uuid, timestamptz) from public;
grant execute on function public.auth_mark_verified(uuid, timestamptz) to tonnage_app;

-- PATCH /v1/me/person: a new mobile is typed, so never proven (the flag is never cleared). It is copied
-- to every membership of the person, across tenants, as the mock does (a clash on a business's
-- (tenant, mobile) key surfaces as 23505 for the caller to answer).
drop function if exists public.auth_set_person_mobile(uuid, text, timestamptz);
create function public.auth_set_person_mobile(p_person uuid, p_mobile text, p_now timestamptz)
returns void
language plpgsql volatile security definer set search_path = public
as $$
begin
  -- The person first: its row lock queues this behind an accept in flight (which holds it), so the
  -- memberships update below, a new statement with a new snapshot, also sees the just-joined membership.
  update public.people set mobile = p_mobile, mobile_unproven = true, updated_at = p_now where id = p_person;
  update public.users set mobile = p_mobile, version = version + 1, updated_at = p_now where person_id = p_person;
end
$$;
revoke all on function public.auth_set_person_mobile(uuid, text, timestamptz) from public;
grant execute on function public.auth_set_person_mobile(uuid, text, timestamptz) to tonnage_app;

-- Reset and change password sign out every other phone: devices with a live session are marked
-- revoked and their refresh tokens revoked. Returns those devices (the caller drops their pushes).
-- Callers must hold the person's lock first (auth_person(p, true)), which orders this against every
-- token rotation of the person (the same lock order as refresh).
drop function if exists public.auth_revoke_other_devices(uuid, uuid, timestamptz);
create function public.auth_revoke_other_devices(p_person uuid, p_keep uuid, p_now timestamptz)
returns table(device_id uuid)
language plpgsql volatile security definer set search_path = public
as $$
begin
  return query
    with live as (
      select distinct r.device_id from public.refresh_tokens r
       where r.person_id = p_person and r.device_id is distinct from p_keep and r.revoked_at is null and r.expires_at > p_now
    ), r1 as (
      update public.refresh_tokens r set revoked_at = p_now
       where r.person_id = p_person and r.device_id is distinct from p_keep and r.revoked_at is null
      returning r.device_id
    ), d1 as (
      update public.person_devices d set revoked_at = coalesce(d.revoked_at, p_now)
       where d.person_id = p_person and d.id in (select l.device_id from live l)
      returning d.id
    )
    select l.device_id from live l;
end
$$;
revoke all on function public.auth_revoke_other_devices(uuid, uuid, timestamptz) from public;
grant execute on function public.auth_revoke_other_devices(uuid, uuid, timestamptz) to tonnage_app;

-- Email codes. One live code per (email, purpose, phone): a verify code belongs to the phone whose request
-- caused it (p_code_device; '' for a reset code). A real code replaces every real code of the email and
-- purpose (an older registration's code dies: the pre-hijack defence); a decoy (spec 5.2: stored like a
-- real code, never mailed, never succeeds) replaces only this phone's row, so a stranger's request never
-- touches the owner's real code. Issues of one (email, purpose) are serialised here. Every issue logs a
-- send for the 30 s window and hourly limits (p_send_device: always the phone that asked). Only the keyed
-- hash is stored; hashing and comparing happen in the app (it holds CODE_SECRET). Sends older than a day
-- for the email are pruned here.
drop function if exists public.auth_email_code_issue(uuid, text, text, text, text, timestamptz, timestamptz);
drop function if exists public.auth_email_code_issue(uuid, text, text, text, text, text, timestamptz, timestamptz);
drop function if exists public.auth_email_code_issue(uuid, text, text, text, text, text, timestamptz, timestamptz, boolean);
create function public.auth_email_code_issue(p_id uuid, p_email text, p_purpose text, p_code_hash text,
                                             p_code_device text, p_send_device text,
                                             p_now timestamptz, p_expires timestamptz, p_decoy boolean)
returns void
language plpgsql volatile security definer set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('email-code:' || lower(p_email) || ':' || p_purpose, 0));
  if not p_decoy then
    delete from public.email_codes c
     where c.email = lower(p_email) and c.purpose = p_purpose and c.device_id <> p_code_device and not c.decoy;
  end if;
  insert into public.email_codes as c (id, email, purpose, code_hash, expires_at, attempts, used_at, device_id, sent_at, decoy)
  values (p_id, lower(p_email), p_purpose, p_code_hash, p_expires, 0, null, p_code_device, p_now, p_decoy)
  on conflict (email, purpose, device_id) do update set
    id = excluded.id, code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0,
    used_at = null, sent_at = excluded.sent_at, decoy = excluded.decoy;
  delete from public.email_sends where email = lower(p_email) and sent_at < p_now - interval '1 day';
  insert into public.email_sends (id, email, purpose, device_id, sent_at)
  values (gen_random_uuid(), lower(p_email), p_purpose, p_send_device, p_now);
end
$$;
revoke all on function public.auth_email_code_issue(uuid, text, text, text, text, text, timestamptz, timestamptz, boolean) from public;
grant execute on function public.auth_email_code_issue(uuid, text, text, text, text, text, timestamptz, timestamptz, boolean) to tonnage_app;

-- The live (unused) code of (email, purpose) held by this phone ('' for a reset code), if any; with
-- p_lock, row-locked for the transaction so two submits of one code count their tries in turn.
drop function if exists public.auth_email_code_live(text, text, boolean);
drop function if exists public.auth_email_code_live(text, text, text, boolean);
create function public.auth_email_code_live(p_email text, p_purpose text, p_device text, p_lock boolean)
returns table(id uuid, code_hash text, expires_at timestamptz, attempts integer, device_id text, sent_at timestamptz,
              decoy boolean)
language plpgsql volatile security definer set search_path = public
as $$
begin
  if p_lock then
    return query select c.id, c.code_hash, c.expires_at, c.attempts, c.device_id, c.sent_at, c.decoy
                   from public.email_codes c
                  where c.email = lower(p_email) and c.purpose = p_purpose and c.device_id = p_device
                    and c.used_at is null for update;
  else
    return query select c.id, c.code_hash, c.expires_at, c.attempts, c.device_id, c.sent_at, c.decoy
                   from public.email_codes c
                  where c.email = lower(p_email) and c.purpose = p_purpose and c.device_id = p_device
                    and c.used_at is null;
  end if;
end
$$;
revoke all on function public.auth_email_code_live(text, text, text, boolean) from public;
grant execute on function public.auth_email_code_live(text, text, text, boolean) to tonnage_app;

-- The phone holding the live (unused, expired or not) real code of (email, purpose), or null: who may renew it.
drop function if exists public.auth_email_code_holder(text, text);
create function public.auth_email_code_holder(p_email text, p_purpose text)
returns text
language sql stable security definer set search_path = public
as $$
  select c.device_id from public.email_codes c
   where c.email = lower(p_email) and c.purpose = p_purpose and c.used_at is null and not c.decoy
   limit 1
$$;
revoke all on function public.auth_email_code_holder(text, text) from public;
grant execute on function public.auth_email_code_holder(text, text) to tonnage_app;

-- One more wrong try; returns the new count.
drop function if exists public.auth_email_code_bump(uuid);
create function public.auth_email_code_bump(p_id uuid)
returns integer
language sql volatile security definer set search_path = public
as $$
  update public.email_codes set attempts = attempts + 1 where id = p_id returning attempts
$$;
revoke all on function public.auth_email_code_bump(uuid) from public;
grant execute on function public.auth_email_code_bump(uuid) to tonnage_app;

-- The code is used up (the caller's other checks passed).
-- True when this call used the code up (false: already used, or gone).
drop function if exists public.auth_email_code_consume(uuid, timestamptz);
create function public.auth_email_code_consume(p_id uuid, p_now timestamptz)
returns boolean
language plpgsql volatile security definer set search_path = public
as $$
begin
  update public.email_codes set used_at = p_now where id = p_id and used_at is null;
  return found;
end
$$;
revoke all on function public.auth_email_code_consume(uuid, timestamptz) from public;
grant execute on function public.auth_email_code_consume(uuid, timestamptz) to tonnage_app;

-- Every code for the email goes (after a reset: the email is proven and nothing old may work).
drop function if exists public.auth_email_codes_drop(text);
create function public.auth_email_codes_drop(p_email text)
returns void
language sql volatile security definer set search_path = public
as $$
  delete from public.email_codes where email = lower(p_email)
$$;
revoke all on function public.auth_email_codes_drop(text) from public;
grant execute on function public.auth_email_codes_drop(text) to tonnage_app;

-- A send that mailed no code (an unknown email, a verified account on register) still opens the 30 s
-- window and counts toward the limits, so known and unknown emails answer alike. Sends older than a
-- day for this email are dropped here.
drop function if exists public.auth_email_send_mark(text, text, text, timestamptz);
create function public.auth_email_send_mark(p_email text, p_purpose text, p_device text, p_now timestamptz)
returns void
language plpgsql volatile security definer set search_path = public
as $$
begin
  delete from public.email_sends where email = lower(p_email) and sent_at < p_now - interval '1 day';
  insert into public.email_sends (id, email, purpose, device_id, sent_at)
  values (gen_random_uuid(), lower(p_email), p_purpose, p_device, p_now);
end
$$;
revoke all on function public.auth_email_send_mark(text, text, text, timestamptz) from public;
grant execute on function public.auth_email_send_mark(text, text, text, timestamptz) to tonnage_app;

-- The newest send for (email, purpose), or null: the 30 s window.
drop function if exists public.auth_email_send_last(text, text);
create function public.auth_email_send_last(p_email text, p_purpose text)
returns timestamptz
language sql stable security definer set search_path = public
as $$
  select max(sent_at) from public.email_sends where email = lower(p_email) and purpose = p_purpose
$$;
revoke all on function public.auth_email_send_last(text, text) from public;
grant execute on function public.auth_email_send_last(text, text) to tonnage_app;

-- Sends of a purpose since p_since, for this email and for this phone (hourly limits).
drop function if exists public.auth_email_send_counts(text, text, text, timestamptz);
create function public.auth_email_send_counts(p_purpose text, p_email text, p_device text, p_since timestamptz)
returns table(by_email integer, by_device integer)
language sql stable security definer set search_path = public
as $$
  select (count(*) filter (where email = lower(p_email)))::integer,
         (count(*) filter (where device_id = p_device))::integer
    from public.email_sends
   where purpose = p_purpose and sent_at >= p_since and (email = lower(p_email) or device_id = p_device)
$$;
revoke all on function public.auth_email_send_counts(text, text, text, timestamptz) from public;
grant execute on function public.auth_email_send_counts(text, text, text, timestamptz) to tonnage_app;

-- Login throttle, per normalised email, kept for unknown emails too. `get` reports the live state (an
-- ended lock reads as clear). `fail` is one atomic upsert, so ten parallel guesses count ten; it starts
-- over when an earlier lock has ended, and sets the lock on the p_max-th failure. `clear` deletes.
drop function if exists public.auth_login_throttle_get(text, timestamptz);
create function public.auth_login_throttle_get(p_email text, p_now timestamptz)
returns table(failures integer, locked_until timestamptz)
language sql stable security definer set search_path = public
as $$
  select t.failures, t.locked_until from public.login_throttle t
   where t.email = lower(p_email) and not (t.locked_until is not null and t.locked_until <= p_now)
$$;
revoke all on function public.auth_login_throttle_get(text, timestamptz) from public;
grant execute on function public.auth_login_throttle_get(text, timestamptz) to tonnage_app;

drop function if exists public.auth_login_throttle_fail(text, timestamptz, integer, integer);
create function public.auth_login_throttle_fail(p_email text, p_now timestamptz, p_max integer, p_lock_seconds integer)
returns table(failures integer, locked_until timestamptz)
language sql volatile security definer set search_path = public
as $$
  insert into public.login_throttle as t (email, failures, locked_until, updated_at)
  values (lower(p_email), 1, case when p_max <= 1 then p_now + make_interval(secs => p_lock_seconds) end, p_now)
  on conflict (email) do update set
    failures = case when t.locked_until is not null and t.locked_until <= p_now then 1 else t.failures + 1 end,
    locked_until = case
      when t.locked_until is not null and t.locked_until > p_now then t.locked_until
      when (case when t.locked_until is not null and t.locked_until <= p_now then 1 else t.failures + 1 end) >= p_max
        then p_now + make_interval(secs => p_lock_seconds)
      else null end,
    updated_at = p_now
  returning t.failures, t.locked_until
$$;
revoke all on function public.auth_login_throttle_fail(text, timestamptz, integer, integer) from public;
grant execute on function public.auth_login_throttle_fail(text, timestamptz, integer, integer) to tonnage_app;

drop function if exists public.auth_login_throttle_clear(text);
create function public.auth_login_throttle_clear(p_email text)
returns void
language sql volatile security definer set search_path = public
as $$
  delete from public.login_throttle where email = lower(p_email)
$$;
revoke all on function public.auth_login_throttle_clear(text) from public;
grant execute on function public.auth_login_throttle_clear(text) to tonnage_app;

-- Linked sign-in providers (Google, PR 3).
drop function if exists public.auth_person_by_identity(text, text);
create function public.auth_person_by_identity(p_provider text, p_subject text)
returns table(id uuid, mobile text, name text, email text, email_verified_at timestamptz,
              password_changed_at timestamptz, mobile_unproven boolean)
language sql stable security definer set search_path = public
as $$
  select p.id, p.mobile, p.name, p.email, p.email_verified_at, p.password_changed_at, p.mobile_unproven
    from public.person_identities i join public.people p on p.id = i.person_id
   where i.provider = p_provider and i.subject = p_subject
$$;
revoke all on function public.auth_person_by_identity(text, text) from public;
grant execute on function public.auth_person_by_identity(text, text) to tonnage_app;

drop function if exists public.auth_link_identity(text, text, uuid, text, timestamptz);
create function public.auth_link_identity(p_provider text, p_subject text, p_person uuid, p_email text, p_now timestamptz)
returns boolean
language plpgsql volatile security definer set search_path = public
as $$
begin
  insert into public.person_identities (provider, subject, person_id, email, created_at)
  values (p_provider, p_subject, p_person, p_email, p_now)
  on conflict (provider, subject) do nothing;
  return found;
end
$$;
revoke all on function public.auth_link_identity(text, text, uuid, text, timestamptz) from public;
grant execute on function public.auth_link_identity(text, text, uuid, text, timestamptz) to tonnage_app;
