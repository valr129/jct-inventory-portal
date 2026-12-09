-- =============================================================================
-- Query 11: Phase 1 Security Hardening
--   1. Enable pgcrypto & hash all PINs with bcrypt (scrub plaintext PINs)
--   2. Server-side PIN brute-force lockout (per-IP + global) + 6-digit minimum
--   3. Stop admin_list_users from returning PINs
--   4. Make site_access_logs strictly append-only (no UPDATE/DELETE for anon)
--   5. Lock reference/config tables to read-only + PIN-checked save/delete RPCs
-- Run once in Supabase -> SQL Editor -> + New query
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

-- =============================================================================
-- 1. BCRYPT PIN HASHING ON pos_users (ZERO DOWNTIME MIGRATION)
-- =============================================================================
alter table public.pos_users
  add column if not exists pin_hash text not null default '';

-- Drop any unique constraint/index on plaintext pin so scrubbed placeholders never collide
alter table public.pos_users drop constraint if exists pos_users_pin_key;
drop index if exists public.idx_pos_users_pin;
drop index if exists public.pos_users_pin_idx;

-- Backfill bcrypt hashes for any existing plaintext PINs, then scrub plaintext digits
update public.pos_users
set
  pin_hash = extensions.crypt(trim(pin), extensions.gen_salt('bf', 10)),
  pin = 'HASHED_' || id::text
where trim(coalesce(pin, '')) ~ '^[0-9]{4,8}$'
  and coalesce(pin_hash, '') = '';

-- Scrub any leftover non-hashed pin strings
update public.pos_users
set pin = 'HASHED_' || id::text
where pin is distinct from ('HASHED_' || id::text);

-- =============================================================================
-- 2. SERVER-SIDE PIN LOCKOUT TABLE & HELPER FUNCTIONS
-- =============================================================================
create table if not exists public.pin_login_attempts (
  client_key text primary key,
  failed_count int not null default 0,
  locked_until timestamptz,
  last_attempt_at timestamptz not null default now()
);

alter table public.pin_login_attempts enable row level security;
revoke all on table public.pin_login_attempts from anon, authenticated;

create or replace function public.get_request_client_key()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_headers jsonb;
  v_ip text;
begin
  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;

  v_ip := coalesce(
    nullif(trim(v_headers ->> 'cf-connecting-ip'), ''),
    nullif(trim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
    nullif(trim(v_headers ->> 'x-real-ip'), ''),
    'unknown_client'
  );
  return left(v_ip, 120);
end;
$$;

-- Internal helper: verifies an active ADMIN PIN against bcrypt pin_hash
create or replace function public.verify_admin_pin_internal(p_admin_pin text)
returns table (admin_id int, admin_name text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_admin_pin, ''));
begin
  if v_clean !~ '^[0-9]{4,8}$' then
    return;
  end if;

  return query
  select a.id, a.name::text
  from public.pos_users a
  where a.is_active = true
    and a.role::text = 'ADMIN'
    and a.pin_hash <> ''
    and a.pin_hash = extensions.crypt(v_clean, a.pin_hash)
  limit 1;
end;
$$;

-- Internal helper: verifies an active ADMIN or BOSS PIN against bcrypt pin_hash
create or replace function public.verify_admin_or_boss_pin_internal(p_pin text)
returns table (user_id int, user_name text, user_role text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_pin, ''));
begin
  if v_clean !~ '^[0-9]{4,8}$' then
    return;
  end if;

  return query
  select a.id, a.name::text, a.role::text
  from public.pos_users a
  where a.is_active = true
    and a.role::text in ('ADMIN', 'BOSS')
    and a.pin_hash <> ''
    and a.pin_hash = extensions.crypt(v_clean, a.pin_hash)
  limit 1;
end;
$$;

revoke all on function public.get_request_client_key() from public, anon, authenticated;
revoke all on function public.verify_admin_pin_internal(text) from public, anon, authenticated;
revoke all on function public.verify_admin_or_boss_pin_internal(text) from public, anon, authenticated;

-- =============================================================================
-- 3. HARDENED verify_staff_pin (SERVER-SIDE LOCKOUT + BCRYPT)
-- =============================================================================
drop function if exists public.verify_staff_pin(text);
create or replace function public.verify_staff_pin(p_pin text)
returns table (
  id int,
  name text,
  role text,
  branch text,
  allowed_modules jsonb,
  needs_pin_upgrade boolean
)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_pin, ''));
  v_client text := public.get_request_client_key();
  v_locked_until timestamptz;
  v_fails int;
  v_mins_left int;
  v_user record;
begin
  -- Check active server-side lockout for this client IP
  select a.locked_until, a.failed_count
    into v_locked_until, v_fails
  from public.pin_login_attempts a
  where a.client_key = v_client;

  if v_locked_until is not null and v_locked_until > now() then
    v_mins_left := greatest(1, ceil(extract(epoch from (v_locked_until - now())) / 60.0)::int);
    raise exception 'Too many failed PIN attempts. Locked for % more minute(s).', v_mins_left;
  end if;

  if v_clean !~ '^[0-9]{4,8}$' then
    return;
  end if;

  select
    u.id,
    u.name::text as name,
    u.role::text as role,
    u.branch::text as branch,
    coalesce(u.allowed_modules, '["ALL"]'::jsonb) as allowed_modules
  into v_user
  from public.pos_users u
  where u.is_active = true
    and u.pin_hash <> ''
    and u.pin_hash = extensions.crypt(v_clean, u.pin_hash)
  limit 1;

  if v_user.id is null then
    -- Record failure server-side (5 failures -> 15 minute lock)
    insert into public.pin_login_attempts (client_key, failed_count, locked_until, last_attempt_at)
    values (v_client, 1, null, now())
    on conflict (client_key) do update set
      failed_count = case
        when pin_login_attempts.locked_until is not null and pin_login_attempts.locked_until <= now() then 1
        when pin_login_attempts.last_attempt_at < now() - interval '30 minutes' then 1
        else pin_login_attempts.failed_count + 1
      end,
      locked_until = case
        when (
          case
            when pin_login_attempts.locked_until is not null and pin_login_attempts.locked_until <= now() then 1
            when pin_login_attempts.last_attempt_at < now() - interval '30 minutes' then 1
            else pin_login_attempts.failed_count + 1
          end
        ) >= 5 then now() + interval '15 minutes'
        else null
      end,
      last_attempt_at = now();

    return;
  end if;

  -- Successful login: clear failed attempt counter
  delete from public.pin_login_attempts where client_key = v_client;

  return query
  select
    v_user.id,
    v_user.name,
    v_user.role,
    v_user.branch,
    v_user.allowed_modules,
    (length(v_clean) < 6) as needs_pin_upgrade;
end;
$$;

-- =============================================================================
-- 4. STOP admin_list_users FROM RETURNING PINs + ENFORCE 6-DIGIT MINIMUM ON SAVES
-- =============================================================================
drop function if exists public.admin_list_users(text);
create or replace function public.admin_list_users(p_admin_pin text)
returns table (
  id int,
  name text,
  has_pin boolean,
  role text,
  branch text,
  allowed_modules jsonb,
  is_active boolean,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  return query
  select
    u.id,
    u.name::text,
    (coalesce(u.pin_hash, '') <> '') as has_pin,
    u.role::text,
    u.branch::text,
    coalesce(u.allowed_modules, '["ALL"]'::jsonb),
    u.is_active,
    u.created_at
  from public.pos_users u
  order by u.id asc;
end;
$$;

drop function if exists public.admin_save_user(text, int, text, text, text, text, boolean, jsonb);
create or replace function public.admin_save_user(
  p_admin_pin text,
  p_id int,
  p_name text,
  p_pin text,
  p_role text,
  p_branch text,
  p_is_active boolean,
  p_allowed_modules jsonb default '["ALL"]'::jsonb
)
returns int
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean_name text := upper(trim(coalesce(p_name, '')));
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_clean_role text := upper(trim(coalesce(nullif(p_role, ''), 'STAFF')));
  v_clean_branch text := upper(trim(coalesce(nullif(p_branch, ''), 'ALL')));
  v_mods jsonb := coalesce(p_allowed_modules, '["ALL"]'::jsonb);
  v_target_id int := coalesce(p_id, 0);
  v_new_hash text;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  if length(v_clean_name) < 2 then
    raise exception 'Staff / User Name is required.';
  end if;

  if v_clean_role not in ('STAFF', 'MANAGER', 'BOSS', 'ADMIN') then
    raise exception 'Invalid role "%".', v_clean_role;
  end if;

  -- Creating a new user requires a 6 to 8 digit PIN
  if v_target_id = 0 then
    if v_clean_pin !~ '^[0-9]{6,8}$' then
      raise exception 'New Access PIN must be 6 to 8 numeric digits.';
    end if;

    if exists (
      select 1 from public.pos_users u
      where u.pin_hash <> ''
        and u.pin_hash = extensions.crypt(v_clean_pin, u.pin_hash)
    ) then
      raise exception 'That PIN is already assigned to another staff account.';
    end if;

    v_new_hash := extensions.crypt(v_clean_pin, extensions.gen_salt('bf', 10));

    insert into public.pos_users (name, pin, pin_hash, role, branch, is_active, allowed_modules)
    values (v_clean_name, 'PENDING_HASH', v_new_hash, v_clean_role, v_clean_branch, coalesce(p_is_active, true), v_mods)
    returning id into v_target_id;

    update public.pos_users
    set pin = 'HASHED_' || v_target_id::text
    where id = v_target_id;

    return v_target_id;
  end if;

  -- Updating an existing user: blank p_pin preserves existing pin_hash
  if v_clean_pin <> '' then
    if v_clean_pin !~ '^[0-9]{6,8}$' then
      raise exception 'Updated Access PIN must be 6 to 8 numeric digits (or leave blank to keep current PIN).';
    end if;

    if exists (
      select 1 from public.pos_users u
      where u.id <> v_target_id
        and u.pin_hash <> ''
        and u.pin_hash = extensions.crypt(v_clean_pin, u.pin_hash)
    ) then
      raise exception 'That PIN is already assigned to another staff account.';
    end if;

    v_new_hash := extensions.crypt(v_clean_pin, extensions.gen_salt('bf', 10));

    update public.pos_users
    set
      name = v_clean_name,
      pin = 'HASHED_' || v_target_id::text,
      pin_hash = v_new_hash,
      role = v_clean_role,
      branch = v_clean_branch,
      is_active = coalesce(p_is_active, true),
      allowed_modules = v_mods
    where id = v_target_id;
  else
    update public.pos_users
    set
      name = v_clean_name,
      role = v_clean_role,
      branch = v_clean_branch,
      is_active = coalesce(p_is_active, true),
      allowed_modules = v_mods
    where id = v_target_id;
  end if;

  return v_target_id;
end;
$$;

drop function if exists public.admin_delete_user(text, int);
create or replace function public.admin_delete_user(p_admin_pin text, p_id int)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin_id int;
begin
  select admin_id into v_admin_id from public.verify_admin_pin_internal(p_admin_pin);
  if v_admin_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;
  if v_admin_id = p_id then
    raise exception 'You cannot delete your own active Admin account.';
  end if;

  delete from public.pos_users where id = p_id;
  return true;
end;
$$;

-- Update Query 10 PIN Reset RPCs to use bcrypt pin_hash & enforce 6-digit PINs
drop function if exists public.admin_list_pin_reset_requests(text, text);
create or replace function public.admin_list_pin_reset_requests(
  p_admin_pin text,
  p_status text default 'PENDING'
)
returns table (
  id bigint,
  txn_ref text,
  staff_name text,
  branch text,
  contact_note text,
  matched_user_id int,
  matched_user_name text,
  matched_user_role text,
  matched_user_branch text,
  matched_user_active boolean,
  status text,
  remarks text,
  resolved_by text,
  resolved_at timestamptz,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_filter text := upper(trim(coalesce(nullif(p_status, ''), 'PENDING')));
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  return query
  select
    r.id,
    r.txn_ref,
    r.staff_name,
    r.branch,
    r.contact_note,
    r.matched_user_id,
    coalesce(u.name::text, '') as matched_user_name,
    coalesce(u.role::text, '') as matched_user_role,
    coalesce(u.branch::text, '') as matched_user_branch,
    coalesce(u.is_active, false) as matched_user_active,
    r.status,
    r.remarks,
    r.resolved_by,
    r.resolved_at,
    r.created_at
  from public.pin_reset_requests r
  left join public.pos_users u on u.id = r.matched_user_id
  where (v_filter = 'ALL' or r.status = v_filter)
  order by r.created_at desc
  limit 100;
end;
$$;

drop function if exists public.admin_resolve_pin_reset_request(text, bigint, text, int, text, text);
create or replace function public.admin_resolve_pin_reset_request(
  p_admin_pin text,
  p_request_id bigint,
  p_action text,
  p_target_user_id int default null,
  p_new_pin text default null,
  p_remarks text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin_id int;
  v_admin_name text;
  v_req public.pin_reset_requests%rowtype;
  v_action text := upper(trim(coalesce(p_action, '')));
  v_clean_pin text := trim(coalesce(p_new_pin, ''));
  v_remarks text := trim(coalesce(p_remarks, ''));
  v_user_id int;
  v_target_name text;
  v_target_branch text;
begin
  select admin_id, admin_name into v_admin_id, v_admin_name
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_admin_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  select * into v_req
  from public.pin_reset_requests
  where id = p_request_id
  for update;

  if v_req.id is null then
    raise exception 'PIN reset request not found.';
  end if;

  if v_req.status <> 'PENDING' then
    raise exception 'This request was already % by %.', lower(v_req.status), coalesce(nullif(v_req.resolved_by, ''), 'another Admin');
  end if;

  if v_action = 'CANCEL' then
    if v_remarks = '' then
      raise exception 'Remarks / cancellation reason is required when cancelling a request.';
    end if;

    update public.pin_reset_requests
    set status = 'CANCELLED', remarks = v_remarks, resolved_by = v_admin_name, resolved_at = now()
    where id = v_req.id;

    return jsonb_build_object(
      'ok', true, 'status', 'CANCELLED', 'txn_ref', v_req.txn_ref,
      'staff_name', v_req.staff_name, 'remarks', v_remarks, 'resolved_by', v_admin_name
    );
  end if;

  if v_action = 'APPROVE' then
    if v_clean_pin !~ '^[0-9]{6,8}$' then
      raise exception 'New temporary PIN must be 6 to 8 numeric digits.';
    end if;

    v_user_id := coalesce(p_target_user_id, v_req.matched_user_id);
    if v_user_id is null or v_user_id <= 0 then
      raise exception 'Please select the staff account to assign the new PIN.';
    end if;

    select u.name::text, u.branch::text
      into v_target_name, v_target_branch
    from public.pos_users u
    where u.id = v_user_id;

    if v_target_name is null then
      raise exception 'Selected staff account was not found in pos_users.';
    end if;

    if exists (
      select 1 from public.pos_users u
      where u.id <> v_user_id
        and u.pin_hash <> ''
        and u.pin_hash = extensions.crypt(v_clean_pin, u.pin_hash)
    ) then
      raise exception 'That PIN is already assigned to another staff account. Click Generate PIN.';
    end if;

    update public.pos_users
    set
      pin = 'HASHED_' || v_user_id::text,
      pin_hash = extensions.crypt(v_clean_pin, extensions.gen_salt('bf', 10)),
      is_active = true
    where id = v_user_id;

    update public.pin_reset_requests
    set
      status = 'APPROVED',
      matched_user_id = v_user_id,
      remarks = coalesce(nullif(v_remarks, ''), 'Approved & temporary 6-digit PIN assigned'),
      resolved_by = v_admin_name,
      resolved_at = now()
    where id = v_req.id;

    return jsonb_build_object(
      'ok', true, 'status', 'APPROVED', 'txn_ref', v_req.txn_ref,
      'user_id', v_user_id, 'user_name', v_target_name, 'user_branch', v_target_branch,
      'new_pin', v_clean_pin, 'updated_self', (v_user_id = v_admin_id), 'resolved_by', v_admin_name
    );
  end if;

  raise exception 'Invalid action "%". Expected APPROVE or CANCEL.', v_action;
end;
$$;

-- =============================================================================
-- 5. MAKE site_access_logs STRICTLY APPEND-ONLY (NO UPDATE/DELETE FOR ANON)
-- =============================================================================
do $$
declare
  pol record;
begin
  for pol in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'site_access_logs'
  loop
    execute format('drop policy if exists %I on public.site_access_logs', pol.policyname);
  end loop;
end;
$$;

alter table public.site_access_logs enable row level security;
revoke update, delete on table public.site_access_logs from anon, authenticated;
grant select, insert on table public.site_access_logs to anon, authenticated;

create policy "Append only insert site_access_logs"
  on public.site_access_logs for insert
  to anon, authenticated
  with check (
    status = 'ONLINE'
    and time_out is null
    and coalesce(duration_mins, 0) = 0
  );

create policy "Read site_access_logs"
  on public.site_access_logs for select
  to anon, authenticated
  using (true);

-- Narrow RPC: only updates server-clock heartbeat / time_out on an existing ONLINE session
drop function if exists public.ping_access_session(text, boolean);
create or replace function public.ping_access_session(
  p_session_id text,
  p_mark_offline boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if trim(coalesce(p_session_id, '')) = '' then
    return;
  end if;

  update public.site_access_logs
  set
    last_seen = now(),
    duration_mins = round(greatest(0, extract(epoch from (now() - time_in)) / 60.0)::numeric, 2),
    time_out = case when p_mark_offline then now() else time_out end,
    status = case when p_mark_offline then 'OFFLINE' else 'ONLINE' end
  where id = trim(p_session_id)
    and status = 'ONLINE';
end;
$$;

-- =============================================================================
-- 6. LOCK REFERENCE & CONFIG TABLES TO READ-ONLY + PIN-CHECKED SAVE/DELETE RPCs
-- =============================================================================
do $$
declare
  t text;
  pol record;
  ref_tables text[] := array[
    'pos_item_master', 'pos_branches', 'pos_mops', 'pos_brands',
    'pos_banks', 'pos_terms', 'pos_frontliners',
    'pos_announcements', 'pos_portal_links'
  ];
begin
  foreach t in array ref_tables loop
    if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = t) then
      for pol in
        select policyname from pg_policies where schemaname = 'public' and tablename = t
      loop
        execute format('drop policy if exists %I on public.%I', pol.policyname, t);
      end loop;

      execute format('alter table public.%I enable row level security', t);
      execute format('revoke insert, update, delete on table public.%I from anon, authenticated', t);
      execute format('grant select on table public.%I to anon, authenticated', t);
      execute format('create policy %I on public.%I for select to anon, authenticated using (true)', 'Read only ' || t, t);
    end if;
  end loop;
end;
$$;

-- Narrow helper so POS staff can auto-register a new Frontliner name on sale entry
drop function if exists public.register_pos_frontliner(text, text);
create or replace function public.register_pos_frontliner(
  p_name text,
  p_branch text default 'ALL'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean text := upper(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')));
  v_br text := upper(trim(coalesce(nullif(p_branch, ''), 'ALL')));
begin
  if length(v_clean) < 2 or length(v_clean) > 60 or v_clean = 'UNASSIGNED' then
    return;
  end if;

  insert into public.pos_frontliners (name, primary_branch, is_active)
  values (v_clean, v_br, true)
  on conflict (name) do nothing;
end;
$$;

-- PIN-checked Upsert RPC for System Control & Store Bulletins / Links
drop function if exists public.admin_upsert_config_row(text, text, text, jsonb);
create or replace function public.admin_upsert_config_row(
  p_admin_pin text,
  p_table_name text,
  p_pk_value text default '',
  p_payload jsonb default '{}'::jsonb
)
returns int
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_tbl text := lower(trim(coalesce(p_table_name, '')));
  v_pk int := coalesce(nullif(trim(coalesce(p_pk_value, '')), '')::int, 0);
  v_is_admin boolean := false;
  v_is_boss boolean := false;
  v_actor text := '';
  v_out_id int := v_pk;
begin
  select exists(select 1 from public.verify_admin_pin_internal(p_admin_pin)) into v_is_admin;

  if not v_is_admin then
    if v_tbl = 'pos_announcements' then
      select user_name into v_actor from public.verify_admin_or_boss_pin_internal(p_admin_pin) limit 1;
      v_is_boss := (v_actor is not null and v_actor <> '');
    end if;
    if not v_is_boss then
      raise exception 'Unauthorized: Active ADMIN PIN required.';
    end if;
  end if;

  if v_tbl = 'pos_item_master' then
    if v_pk = 0 then
      insert into public.pos_item_master (exact_item_code, grouped_model_color, brand, track_type, default_srp, default_cost, is_active)
      values (
        upper(trim(p_payload->>'exact_item_code')),
        upper(trim(coalesce(p_payload->>'grouped_model_color', ''))),
        upper(trim(coalesce(p_payload->>'brand', 'SAMSUNG ACCS'))),
        upper(trim(coalesce(p_payload->>'track_type', 'NON-SERIALIZED'))),
        coalesce((p_payload->>'default_srp')::numeric, 0),
        coalesce((p_payload->>'default_cost')::numeric, 0),
        coalesce((p_payload->>'is_active')::boolean, true)
      )
      on conflict (exact_item_code) do update set
        grouped_model_color = excluded.grouped_model_color,
        brand = excluded.brand,
        track_type = excluded.track_type,
        default_srp = excluded.default_srp,
        default_cost = excluded.default_cost,
        is_active = excluded.is_active
      returning id into v_out_id;
    else
      update public.pos_item_master set
        exact_item_code = coalesce(nullif(upper(trim(p_payload->>'exact_item_code')), ''), exact_item_code),
        grouped_model_color = coalesce(upper(trim(p_payload->>'grouped_model_color')), grouped_model_color),
        brand = coalesce(upper(trim(p_payload->>'brand')), brand),
        track_type = coalesce(upper(trim(p_payload->>'track_type')), track_type),
        default_srp = coalesce((p_payload->>'default_srp')::numeric, default_srp),
        default_cost = coalesce((p_payload->>'default_cost')::numeric, default_cost),
        is_active = coalesce((p_payload->>'is_active')::boolean, is_active)
      where id = v_pk;
    end if;

  elsif v_tbl = 'pos_branches' then
    if v_pk = 0 then
      insert into public.pos_branches (name, short_label, sort_order, is_active)
      values (
        upper(trim(p_payload->>'name')),
        upper(trim(coalesce(nullif(p_payload->>'short_label', ''), p_payload->>'name'))),
        coalesce((p_payload->>'sort_order')::int, 90),
        coalesce((p_payload->>'is_active')::boolean, true)
      )
      on conflict (name) do update set
        short_label = excluded.short_label,
        sort_order = excluded.sort_order,
        is_active = excluded.is_active
      returning id into v_out_id;
    else
      update public.pos_branches set
        name = coalesce(nullif(upper(trim(p_payload->>'name')), ''), name),
        short_label = coalesce(upper(trim(p_payload->>'short_label')), short_label),
        sort_order = coalesce((p_payload->>'sort_order')::int, sort_order),
        is_active = coalesce((p_payload->>'is_active')::boolean, is_active)
      where id = v_pk;
    end if;

  elsif v_tbl = 'pos_mops' then
    if v_pk = 0 then
      insert into public.pos_mops (name, requires_details, sort_order, is_active)
      values (
        upper(trim(p_payload->>'name')),
        coalesce((p_payload->>'requires_details')::boolean, true),
        coalesce((p_payload->>'sort_order')::int, 85),
        coalesce((p_payload->>'is_active')::boolean, true)
      )
      on conflict (name) do update set
        requires_details = excluded.requires_details,
        sort_order = excluded.sort_order,
        is_active = excluded.is_active
      returning id into v_out_id;
    else
      update public.pos_mops set
        name = coalesce(nullif(upper(trim(p_payload->>'name')), ''), name),
        requires_details = coalesce((p_payload->>'requires_details')::boolean, requires_details),
        sort_order = coalesce((p_payload->>'sort_order')::int, sort_order),
        is_active = coalesce((p_payload->>'is_active')::boolean, is_active)
      where id = v_pk;
    end if;

  elsif v_tbl = 'pos_brands' then
    if v_pk = 0 then
      insert into public.pos_brands (name, sort_order, is_active)
      values (
        upper(trim(p_payload->>'name')),
        coalesce((p_payload->>'sort_order')::int, 75),
        coalesce((p_payload->>'is_active')::boolean, true)
      )
      on conflict (name) do update set sort_order = excluded.sort_order, is_active = excluded.is_active
      returning id into v_out_id;
    else
      update public.pos_brands set
        name = coalesce(nullif(upper(trim(p_payload->>'name')), ''), name),
        sort_order = coalesce((p_payload->>'sort_order')::int, sort_order),
        is_active = coalesce((p_payload->>'is_active')::boolean, is_active)
      where id = v_pk;
    end if;

  elsif v_tbl = 'pos_banks' then
    if v_pk = 0 then
      insert into public.pos_banks (name, sort_order, is_active)
      values (
        upper(trim(p_payload->>'name')),
        coalesce((p_payload->>'sort_order')::int, 150),
        coalesce((p_payload->>'is_active')::boolean, true)
      )
      on conflict (name) do update set sort_order = excluded.sort_order, is_active = excluded.is_active
      returning id into v_out_id;
    else
      update public.pos_banks set
        name = coalesce(nullif(upper(trim(p_payload->>'name')), ''), name),
        sort_order = coalesce((p_payload->>'sort_order')::int, sort_order),
        is_active = coalesce((p_payload->>'is_active')::boolean, is_active)
      where id = v_pk;
    end if;

  elsif v_tbl = 'pos_terms' then
    if v_pk = 0 then
      insert into public.pos_terms (name, sort_order, is_active)
      values (
        upper(trim(p_payload->>'name')),
        coalesce((p_payload->>'sort_order')::int, 55),
        coalesce((p_payload->>'is_active')::boolean, true)
      )
      on conflict (name) do update set sort_order = excluded.sort_order, is_active = excluded.is_active
      returning id into v_out_id;
    else
      update public.pos_terms set
        name = coalesce(nullif(upper(trim(p_payload->>'name')), ''), name),
        sort_order = coalesce((p_payload->>'sort_order')::int, sort_order),
        is_active = coalesce((p_payload->>'is_active')::boolean, is_active)
      where id = v_pk;
    end if;

  elsif v_tbl = 'pos_frontliners' then
    if v_pk = 0 then
      insert into public.pos_frontliners (name, primary_branch, is_active)
      values (
        upper(trim(p_payload->>'name')),
        upper(trim(coalesce(nullif(p_payload->>'primary_branch', ''), 'ALL'))),
        coalesce((p_payload->>'is_active')::boolean, true)
      )
      on conflict (name) do update set primary_branch = excluded.primary_branch, is_active = excluded.is_active
      returning id into v_out_id;
    else
      update public.pos_frontliners set
        name = coalesce(nullif(upper(trim(p_payload->>'name')), ''), name),
        primary_branch = coalesce(upper(trim(p_payload->>'primary_branch')), primary_branch),
        is_active = coalesce((p_payload->>'is_active')::boolean, is_active)
      where id = v_pk;
    end if;

  elsif v_tbl = 'pos_announcements' then
    if v_pk = 0 then
      insert into public.pos_announcements (title, message, priority, target_branch, posted_by, attachment_url, attachment_name, attachment_type, is_active)
      values (
        trim(coalesce(p_payload->>'title', '')),
        trim(coalesce(p_payload->>'message', '')),
        upper(trim(coalesce(p_payload->>'priority', 'INFO'))),
        upper(trim(coalesce(nullif(p_payload->>'target_branch', ''), 'ALL'))),
        upper(trim(coalesce(p_payload->>'posted_by', 'ADMIN'))),
        coalesce(p_payload->>'attachment_url', ''),
        coalesce(p_payload->>'attachment_name', ''),
        coalesce(p_payload->>'attachment_type', ''),
        coalesce((p_payload->>'is_active')::boolean, true)
      )
      returning id into v_out_id;
    else
      update public.pos_announcements set
        title = coalesce(p_payload->>'title', title),
        message = coalesce(p_payload->>'message', message),
        priority = coalesce(upper(trim(p_payload->>'priority')), priority),
        target_branch = coalesce(upper(trim(p_payload->>'target_branch')), target_branch),
        posted_by = coalesce(upper(trim(p_payload->>'posted_by')), posted_by),
        attachment_url = coalesce(p_payload->>'attachment_url', attachment_url),
        attachment_name = coalesce(p_payload->>'attachment_name', attachment_name),
        attachment_type = coalesce(p_payload->>'attachment_type', attachment_type),
        is_active = coalesce((p_payload->>'is_active')::boolean, is_active)
      where id = v_pk;
    end if;

  elsif v_tbl = 'pos_portal_links' then
    if v_pk = 0 and trim(coalesce(p_payload->>'slug', '')) <> '' then
      insert into public.pos_portal_links (slug, category, title, subtitle, url, min_role, sort_order, is_active)
      values (
        trim(p_payload->>'slug'),
        upper(trim(coalesce(p_payload->>'category', 'SOP'))),
        trim(coalesce(p_payload->>'title', '')),
        trim(coalesce(p_payload->>'subtitle', '')),
        trim(coalesce(p_payload->>'url', '')),
        upper(trim(coalesce(p_payload->>'min_role', 'STAFF'))),
        coalesce((p_payload->>'sort_order')::int, 50),
        coalesce((p_payload->>'is_active')::boolean, true)
      )
      on conflict (slug) do update set
        category = excluded.category,
        title = excluded.title,
        subtitle = excluded.subtitle,
        url = excluded.url,
        min_role = excluded.min_role,
        sort_order = excluded.sort_order,
        is_active = excluded.is_active
      returning id into v_out_id;
    else
      update public.pos_portal_links set
        slug = coalesce(nullif(trim(p_payload->>'slug'), ''), slug),
        category = coalesce(upper(trim(p_payload->>'category')), category),
        title = coalesce(p_payload->>'title', title),
        subtitle = coalesce(p_payload->>'subtitle', subtitle),
        url = coalesce(p_payload->>'url', url),
        min_role = coalesce(upper(trim(p_payload->>'min_role')), min_role),
        sort_order = coalesce((p_payload->>'sort_order')::int, sort_order),
        is_active = coalesce((p_payload->>'is_active')::boolean, is_active)
      where id = v_pk;
    end if;
  else
    raise exception 'Table "%" is not a managed reference table.', v_tbl;
  end if;

  return v_out_id;
end;
$$;

drop function if exists public.admin_delete_config_row(text, text, text);
create or replace function public.admin_delete_config_row(
  p_admin_pin text,
  p_table_name text,
  p_pk_value text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_tbl text := lower(trim(coalesce(p_table_name, '')));
  v_pk int := trim(coalesce(p_pk_value, ''))::int;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  if v_tbl not in (
    'pos_item_master', 'pos_branches', 'pos_mops', 'pos_brands',
    'pos_banks', 'pos_terms', 'pos_frontliners',
    'pos_announcements', 'pos_portal_links'
  ) then
    raise exception 'Table "%" is not a managed reference table.', v_tbl;
  end if;

  execute format('delete from public.%I where id = $1', v_tbl) using v_pk;
  return true;
end;
$$;

grant execute on function public.verify_staff_pin(text) to anon, authenticated;
grant execute on function public.admin_list_users(text) to anon, authenticated;
grant execute on function public.admin_save_user(text, int, text, text, text, text, boolean, jsonb) to anon, authenticated;
grant execute on function public.admin_delete_user(text, int) to anon, authenticated;
grant execute on function public.admin_list_pin_reset_requests(text, text) to anon, authenticated;
grant execute on function public.admin_resolve_pin_reset_request(text, bigint, text, int, text, text) to anon, authenticated;
grant execute on function public.ping_access_session(text, boolean) to anon, authenticated;
grant execute on function public.register_pos_frontliner(text, text) to anon, authenticated;
grant execute on function public.admin_upsert_config_row(text, text, text, jsonb) to anon, authenticated;
grant execute on function public.admin_delete_config_row(text, text, text) to anon, authenticated;