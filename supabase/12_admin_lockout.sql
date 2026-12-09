-- ============================================================================
-- JCT Inventory & Sales Control
-- 12 - ADMIN RPC LOCKOUT (Phase 2, step 1)
-- ============================================================================
-- WHY
--   Phase 1 added a server-side lockout to verify_staff_pin only. The admin
--   RPCs (admin_list_users, admin_save_user, admin_delete_user,
--   admin_upsert_config_row, admin_delete_config_row, ...) call
--   verify_admin_pin_internal directly, which had NO attempt counter. A short
--   ADMIN PIN could therefore be brute-forced through those RPCs.
--
-- WHAT THIS DOES
--   1. Adds lock_count to pin_login_attempts (escalating lockouts).
--   2. Adds pin_guard_assert / pin_guard_fail / pin_guard_clear helpers.
--   3. Re-creates verify_admin_pin_internal and
--      verify_admin_or_boss_pin_internal with the lockout applied.
--
--   Admin attempts use their own counter key ("<client ip>|admin"), so a
--   failed staff login never blocks admin actions and vice versa.
--
-- LOCKOUT SCHEDULE
--   5 failures -> 15 min. Each further lockout doubles:
--   15m, 30m, 60m, 2h, 4h, 8h, 16h, 24h (cap).
--   A successful PIN clears the counter and the escalation.
--
-- SAFE TO RE-RUN
--   Yes. Functions use create or replace; the column uses if not exists.
--
-- NO FRONT-END CHANGE NEEDED. Run this whole file in Supabase SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Escalation counter
-- ---------------------------------------------------------------------------
alter table public.pin_login_attempts
  add column if not exists lock_count int not null default 0;

-- ---------------------------------------------------------------------------
-- 2. Helpers (server-only; never callable from the browser)
-- ---------------------------------------------------------------------------
create or replace function public.pin_guard_assert(p_key text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_locked timestamptz;
  v_mins int;
begin
  select a.locked_until
    into v_locked
  from public.pin_login_attempts a
  where a.client_key = p_key;

  if v_locked is not null and v_locked > now() then
    v_mins := greatest(1, ceil(extract(epoch from (v_locked - now())) / 60.0)::int);
    raise exception 'Too many failed PIN attempts. Locked for % more minute(s).', v_mins;
  end if;
end;
$$;

create or replace function public.pin_guard_fail(p_key text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.pin_login_attempts%rowtype;
  v_count int;
  v_lock_count int;
  v_minutes int;
begin
  select *
    into v_row
  from public.pin_login_attempts
  where client_key = p_key;

  if v_row.client_key is null then
    insert into public.pin_login_attempts
      (client_key, failed_count, locked_until, last_attempt_at, lock_count)
    values
      (p_key, 1, null, now(), 0);
    return;
  end if;

  if v_row.locked_until is not null then
    -- previous lockout has expired: start a fresh 5-attempt window
    v_count := 1;
  elsif v_row.last_attempt_at < now() - interval '30 minutes' then
    v_count := 1;
  else
    v_count := v_row.failed_count + 1;
  end if;

  if v_count >= 5 then
    v_lock_count := coalesce(v_row.lock_count, 0) + 1;
    v_minutes := least(1440, (15 * power(2, least(v_lock_count, 8) - 1))::int);

    update public.pin_login_attempts
       set failed_count = 5,
           lock_count = v_lock_count,
           locked_until = now() + make_interval(mins => v_minutes),
           last_attempt_at = now()
     where client_key = p_key;
  else
    update public.pin_login_attempts
       set failed_count = v_count,
           locked_until = null,
           last_attempt_at = now()
     where client_key = p_key;
  end if;
end;
$$;

create or replace function public.pin_guard_clear(p_key text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.pin_login_attempts where client_key = p_key;
end;
$$;

revoke all on function public.pin_guard_assert(text) from public, anon, authenticated;
revoke all on function public.pin_guard_fail(text) from public, anon, authenticated;
revoke all on function public.pin_guard_clear(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. ADMIN PIN check, now with lockout
-- ---------------------------------------------------------------------------
create or replace function public.verify_admin_pin_internal(p_admin_pin text)
returns table (admin_id int, admin_name text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_admin_pin, ''));
  v_key text := public.get_request_client_key() || '|admin';
  v_user record;
begin
  perform public.pin_guard_assert(v_key);

  if v_clean !~ '^[0-9]{4,8}$' then
    perform public.pin_guard_fail(v_key);
    return;
  end if;

  select a.id, a.name::text as name
    into v_user
  from public.pos_users a
  where a.is_active = true
    and a.role::text = 'ADMIN'
    and a.pin_hash <> ''
    and a.pin_hash = extensions.crypt(v_clean, a.pin_hash)
  limit 1;

  if v_user.id is null then
    perform public.pin_guard_fail(v_key);
    return;
  end if;

  perform public.pin_guard_clear(v_key);

  return query select v_user.id, v_user.name;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. ADMIN-or-BOSS PIN check (used for announcements), same lockout
-- ---------------------------------------------------------------------------
create or replace function public.verify_admin_or_boss_pin_internal(p_pin text)
returns table (user_id int, user_name text, user_role text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_pin, ''));
  v_key text := public.get_request_client_key() || '|admin';
  v_user record;
begin
  perform public.pin_guard_assert(v_key);

  if v_clean !~ '^[0-9]{4,8}$' then
    perform public.pin_guard_fail(v_key);
    return;
  end if;

  select a.id, a.name::text as name, a.role::text as role
    into v_user
  from public.pos_users a
  where a.is_active = true
    and a.role::text in ('ADMIN', 'BOSS')
    and a.pin_hash <> ''
    and a.pin_hash = extensions.crypt(v_clean, a.pin_hash)
  limit 1;

  if v_user.id is null then
    perform public.pin_guard_fail(v_key);
    return;
  end if;

  perform public.pin_guard_clear(v_key);

  return query select v_user.id, v_user.name, v_user.role;
end;
$$;

revoke all on function public.verify_admin_pin_internal(text) from public, anon, authenticated;
revoke all on function public.verify_admin_or_boss_pin_internal(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Confirm
-- ---------------------------------------------------------------------------
select
  (select count(*) from public.pin_login_attempts) as tracked_clients,
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('pin_guard_assert', 'pin_guard_fail', 'pin_guard_clear',
                        'verify_admin_pin_internal', 'verify_admin_or_boss_pin_internal')
  ) as functions_present;
