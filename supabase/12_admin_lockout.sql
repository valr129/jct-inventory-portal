-- ============================================================================
-- JCT Inventory & Sales Control
-- 12 - ADMIN RPC LOCKOUT (Phase 2, step 1)
-- ============================================================================
-- WHY
--   Phase 1 added a server-side lockout to verify_staff_pin only. The admin
--   RPCs (admin_list_users, admin_save_user, admin_delete_user,
--   admin_upsert_config_row, ...) call verify_admin_pin_internal directly,
--   which had NO attempt counter.
--
--   IMPORTANT POSTGRES DETAIL
--   A wrong PIN used to make the admin RPC raise "Unauthorized". An exception
--   rolls back everything the guard wrote, including the failure counter, so a
--   plain counter inside verify_admin_pin_internal can never work while the
--   caller raises. That is why this file adds *_v2 wrappers: on a wrong PIN
--   they return a normal JSON object {ok:false,...} instead of raising, so the
--   failed-attempt row commits.
--
-- WHAT THIS DOES
--   1. Adds lock_count to pin_login_attempts (escalating lockouts).
--   2. Adds pin_guard_assert / pin_guard_fail / pin_guard_clear helpers.
--   3. Re-creates verify_admin_pin_internal and
--      verify_admin_or_boss_pin_internal with the lockout applied.
--   4. Adds JSON-returning *_v2 admin RPCs and revokes the old ones from the
--      browser. The old functions stay as internal implementations.
--
-- LOCKOUT SCHEDULE
--   5 failures -> 15 min. Each further lockout doubles:
--   15m, 30m, 60m, 2h, 4h, 8h, 16h, 24h (cap).
--   A successful PIN clears the counter and the escalation.
--   Admin attempts use their own counter key ("<ip>|admin").
--
-- RUN ORDER
--   Deploy the matching portal build FIRST (it calls the _v2 names and falls
--   back while they do not exist), then run this file.
--
-- SAFE TO RE-RUN: yes.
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
    v_count := 1;                       -- previous lockout expired
  elsif v_row.last_attempt_at < now() - interval '30 minutes' then
    v_count := 1;                       -- stale window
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
-- 5. JSON admin wrappers (the only admin path reachable from the browser)
--    On a wrong PIN they RETURN {ok:false} instead of raising, so the failed
--    attempt row commits and the lockout actually escalates.
-- ---------------------------------------------------------------------------
drop function if exists public.admin_list_users_v2(text);
create or replace function public.admin_list_users_v2(p_admin_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_users jsonb;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN PIN required.');
  end if;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
    into v_users
  from public.admin_list_users(p_admin_pin) x;

  return jsonb_build_object('ok', true, 'users', v_users);
end;
$$;

drop function if exists public.admin_save_user_v2(text, int, text, text, text, text, boolean, jsonb);
create or replace function public.admin_save_user_v2(
  p_admin_pin text,
  p_id int,
  p_name text,
  p_pin text,
  p_role text,
  p_branch text,
  p_is_active boolean,
  p_allowed_modules jsonb default '["ALL"]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id int;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN PIN required.');
  end if;

  v_id := public.admin_save_user(
    p_admin_pin, p_id, p_name, p_pin, p_role, p_branch, p_is_active, p_allowed_modules
  );

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

drop function if exists public.admin_delete_user_v2(text, int);
create or replace function public.admin_delete_user_v2(p_admin_pin text, p_id int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted boolean;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN PIN required.');
  end if;

  v_deleted := public.admin_delete_user(p_admin_pin, p_id);
  return jsonb_build_object('ok', true, 'deleted', coalesce(v_deleted, false));
end;
$$;

drop function if exists public.admin_list_pin_reset_requests_v2(text, text);
create or replace function public.admin_list_pin_reset_requests_v2(
  p_admin_pin text,
  p_status text default 'PENDING'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_requests jsonb;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN PIN required.');
  end if;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
    into v_requests
  from public.admin_list_pin_reset_requests(p_admin_pin, p_status) x;

  return jsonb_build_object('ok', true, 'requests', v_requests);
end;
$$;

drop function if exists public.admin_resolve_pin_reset_request_v2(text, bigint, text, int, text, text);
create or replace function public.admin_resolve_pin_reset_request_v2(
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
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN PIN required.');
  end if;

  v_result := public.admin_resolve_pin_reset_request(
    p_admin_pin, p_request_id, p_action, p_target_user_id, p_new_pin, p_remarks
  );

  return jsonb_build_object('ok', true, 'result', coalesce(v_result, '{}'::jsonb));
end;
$$;

drop function if exists public.admin_upsert_config_row_v2(text, text, text, jsonb);
create or replace function public.admin_upsert_config_row_v2(
  p_admin_pin text,
  p_table_name text,
  p_pk_value text default '',
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := lower(trim(coalesce(p_table_name, '')));
  v_is_admin boolean;
  v_is_boss boolean := false;
  v_out_id int;
begin
  v_is_admin := exists (select 1 from public.verify_admin_pin_internal(p_admin_pin));

  if not v_is_admin then
    if v_tbl = 'pos_announcements' then
      v_is_boss := exists (select 1 from public.verify_admin_or_boss_pin_internal(p_admin_pin));
    end if;
    if not v_is_boss then
      return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN PIN required.');
    end if;
  end if;

  v_out_id := public.admin_upsert_config_row(p_admin_pin, p_table_name, p_pk_value, p_payload);
  return jsonb_build_object('ok', true, 'id', v_out_id);
end;
$$;

drop function if exists public.admin_delete_config_row_v2(text, text, text);
create or replace function public.admin_delete_config_row_v2(
  p_admin_pin text,
  p_table_name text,
  p_pk_value text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted boolean;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN PIN required.');
  end if;

  v_deleted := public.admin_delete_config_row(p_admin_pin, p_table_name, p_pk_value);
  return jsonb_build_object('ok', true, 'deleted', coalesce(v_deleted, false));
end;
$$;

-- The old PIN-in-URL functions become internal implementations.
revoke execute on function public.admin_list_users(text) from public, anon, authenticated;
revoke execute on function public.admin_save_user(text, int, text, text, text, text, boolean, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_delete_user(text, int) from public, anon, authenticated;
revoke execute on function public.admin_list_pin_reset_requests(text, text) from public, anon, authenticated;
revoke execute on function public.admin_resolve_pin_reset_request(text, bigint, text, int, text, text) from public, anon, authenticated;
revoke execute on function public.admin_upsert_config_row(text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_delete_config_row(text, text, text) from public, anon, authenticated;

-- Browser-facing grants
grant execute on function public.admin_list_users_v2(text) to anon, authenticated;
grant execute on function public.admin_save_user_v2(text, int, text, text, text, text, boolean, jsonb) to anon, authenticated;
grant execute on function public.admin_delete_user_v2(text, int) to anon, authenticated;
grant execute on function public.admin_list_pin_reset_requests_v2(text, text) to anon, authenticated;
grant execute on function public.admin_resolve_pin_reset_request_v2(text, bigint, text, int, text, text) to anon, authenticated;
grant execute on function public.admin_upsert_config_row_v2(text, text, text, jsonb) to anon, authenticated;
grant execute on function public.admin_delete_config_row_v2(text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Confirm
-- ---------------------------------------------------------------------------
select
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('pin_guard_assert', 'pin_guard_fail', 'pin_guard_clear',
                        'verify_admin_pin_internal', 'verify_admin_or_boss_pin_internal')
  ) as guard_functions,
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'admin\_%\_v2'
  ) as admin_v2_functions;

-- Make the new functions visible to PostgREST immediately.
notify pgrst, 'reload schema';

