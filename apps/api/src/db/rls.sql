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

-- Pending invitations for a number: not joined, not declined, active, sent less than 7 days ago.
drop function if exists public.person_invitations(text, timestamptz);
create function public.person_invitations(p_mobile text, p_now timestamptz)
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
  where u.mobile = p_mobile and u.person_id is null and u.active
    and u.joined_at is null and u.declined_at is null
    and u.invited_at > p_now - interval '7 days'
$$;
revoke all on function public.person_invitations(text, timestamptz) from public;
grant execute on function public.person_invitations(text, timestamptz) to tonnage_app;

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

-- The person for a number, created on first use. `on conflict do update` returns the row in both
-- cases and takes its row lock, so two first sign-ins of one number make one person.
drop function if exists public.auth_ensure_person(uuid, text, timestamptz);
create function public.auth_ensure_person(p_id uuid, p_mobile text, p_now timestamptz)
returns table(id uuid, mobile text, name text)
language sql volatile security definer set search_path = public
as $$
  insert into public.people as p (id, mobile, name, created_at, updated_at)
  values (p_id, p_mobile, null, p_now, p_now)
  on conflict (mobile) do update set mobile = excluded.mobile
  returning p.id, p.mobile, p.name
$$;
revoke all on function public.auth_ensure_person(uuid, text, timestamptz) from public;
grant execute on function public.auth_ensure_person(uuid, text, timestamptz) to tonnage_app;

-- A person by id; with p_lock, holds the person's row lock for the transaction. That lock orders
-- every rotation and revoke of the person's refresh tokens (taken before any token row's).
drop function if exists public.auth_person(uuid, boolean);
create function public.auth_person(p_id uuid, p_lock boolean)
returns table(id uuid, mobile text, name text)
language plpgsql volatile security definer set search_path = public
as $$
begin
  if p_lock then
    return query select p.id, p.mobile, p.name from public.people p where p.id = p_id for no key update;
  else
    return query select p.id, p.mobile, p.name from public.people p where p.id = p_id;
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
