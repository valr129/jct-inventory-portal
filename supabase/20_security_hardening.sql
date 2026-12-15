-- =============================================================================
-- 20 - SECURITY HARDENING (post-audit fixes)
-- =============================================================================
-- RUN ORDER: after 19_executive_hierarchy.sql. Safe to re-run.
--
-- WHY THIS EXISTS
--   The hierarchy migration (19) locked down the *user administration* RPCs but
--   left two server-side holes that the client UI was hiding:
--
--   1. admin_restore_rows() only required "an ADMIN PIN". Because the Owner is
--      also role ADMIN, the check passed for the Owner - but it equally passed
--      for every ordinary ADMIN. Any ADMIN could therefore call the restore RPC
--      directly (the browser gate is not a security boundary) and upsert rows
--      into dsr, stock_transfers, purchase_orders, pos_item_master, branches,
--      MOPs and portal links. The portal's own rule is that backup/restore is
--      Owner-only, and the client already enforces that with isPrimaryOwner().
--
--   2. admin_upsert_config_row() / admin_delete_config_row() only required an
--      ADMIN PIN, so any ADMIN could edit or delete System Control reference
--      data (branches, MOPs, brands, banks, terms, item master, frontliners)
--      even though ADMIN cannot open System Control at all.
--
--   Both fixes are applied inside the existing base functions. The *_v2
--   wrappers keep their names and signatures; they call the base functions, so
--   they inherit the new checks. The wrappers are also rewritten to return a
--   clean {ok:false,error} instead of raising, so the UI keeps its toast.
--
-- WHAT IS DELIBERATELY NOT CHANGED
--   ADMIN keeps the Home-page tools it is meant to have: Store Bulletins
--   (pos_announcements) and Portal Links (pos_portal_links) stay writable by
--   ADMIN. Only the System Control reference tables move to Owner/EXECUTIVE.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Pre-flight: 19 must be installed
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.verify_user_admin_pin_internal(text)') is null
     or to_regprocedure('public.app_is_owner_user(int)') is null then
    raise exception 'Run 19_executive_hierarchy.sql first.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Backup restore is Owner-only
-- ---------------------------------------------------------------------------
create or replace function public.admin_restore_rows(
  p_admin_pin text,
  p_table text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth jsonb;
  v_caller_id int;
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_row jsonb;
  v_count int := 0;
begin
  -- Accept ADMIN or EXECUTIVE so an Owner whose role label is EXECUTIVE still
  -- reaches the explicit Owner check below. Everyone else gets a clean refusal.
  v_auth := public.app_assert_admin(p_admin_pin, true);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  v_caller_id := nullif(v_auth ->> 'user_id', '')::int;
  if v_caller_id is null or not public.app_is_owner_user(v_caller_id) then
    return jsonb_build_object(
      'ok', false,
      'error', 'Only the Owner account can restore a backup.'
    );
  end if;

  if v_tbl not in (
    'dsr', 'stock_transfers', 'physical_counts', 'defective_units',
    'purchase_orders', 'deliveries_received', 'eod_reports',
    'pos_item_master', 'pos_branches', 'pos_mops', 'pos_brands', 'pos_banks',
    'pos_terms', 'pos_frontliners', 'pos_announcements', 'pos_portal_links'
  ) then
    raise exception 'Table cannot be restored through the portal: %', p_table;
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array.';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_count := v_count + public.app_upsert_row(v_tbl, v_row);
  end loop;

  return jsonb_build_object('ok', true, 'rows', v_count);
end;
$$;

revoke all on function public.admin_restore_rows(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_restore_rows(text, text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Helper: which config tables may an ADMIN edit?
--    Home-page content (bulletins, portal links) stays ADMIN-writable.
--    Everything else is System Control data: Owner / EXECUTIVE only.
-- ---------------------------------------------------------------------------
create or replace function public.app_config_table_is_admin_content(p_table text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select lower(trim(coalesce(p_table, ''))) = any (array[
    'pos_announcements',
    'pos_portal_links'
  ]);
$$;

revoke all on function public.app_config_table_is_admin_content(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Config upsert: rename the unchecked implementation, then wrap it
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.admin_upsert_config_row(text, text, text, jsonb)') is not null
     and to_regprocedure('public.admin_upsert_config_row_unchecked(text, text, text, jsonb)') is null then
    alter function public.admin_upsert_config_row(text, text, text, jsonb)
      rename to admin_upsert_config_row_unchecked;
  end if;
end $$;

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
  v_is_admin boolean;
  v_is_user_admin boolean;
begin
  v_is_admin := exists (
    select 1 from public.verify_admin_pin_internal(p_admin_pin)
  );

  if not v_is_admin then
    raise exception 'Unauthorized: Active ADMIN or EXECUTIVE PIN required.';
  end if;

  if not public.app_config_table_is_admin_content(v_tbl) then
    v_is_user_admin := exists (
      select 1 from public.verify_user_admin_pin_internal(p_admin_pin)
    );
    if not v_is_user_admin then
      raise exception 'Only the Owner or an EXECUTIVE can edit "%" through the portal.', v_tbl;
    end if;
  end if;

  return public.admin_upsert_config_row_unchecked(
    p_admin_pin, p_table_name, p_pk_value, p_payload
  );
end;
$$;

-- Browser path is the *_v2 wrapper; the base stays internal.
revoke all on function public.admin_upsert_config_row(text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.admin_upsert_config_row_unchecked(text, text, text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Config delete: same pattern
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.admin_delete_config_row(text, text, text)') is not null
     and to_regprocedure('public.admin_delete_config_row_unchecked(text, text, text)') is null then
    alter function public.admin_delete_config_row(text, text, text)
      rename to admin_delete_config_row_unchecked;
  end if;
end $$;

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
  v_is_admin boolean;
  v_is_user_admin boolean;
begin
  v_is_admin := exists (
    select 1 from public.verify_admin_pin_internal(p_admin_pin)
  );

  if not v_is_admin then
    raise exception 'Unauthorized: Active ADMIN or EXECUTIVE PIN required.';
  end if;

  if not public.app_config_table_is_admin_content(v_tbl) then
    v_is_user_admin := exists (
      select 1 from public.verify_user_admin_pin_internal(p_admin_pin)
    );
    if not v_is_user_admin then
      raise exception 'Only the Owner or an EXECUTIVE can delete "%" through the portal.', v_tbl;
    end if;
  end if;

  return public.admin_delete_config_row_unchecked(p_admin_pin, p_table_name, p_pk_value);
end;
$$;

revoke all on function public.admin_delete_config_row(text, text, text) from public, anon, authenticated;
revoke all on function public.admin_delete_config_row_unchecked(text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Rewrite the browser wrappers so they answer {ok:false,error}
--    (no thrown exception, so the client toast reads cleanly)
-- ---------------------------------------------------------------------------
create or replace function public.admin_upsert_config_row_v2(
  p_admin_pin text,
  p_table_name text,
  p_pk_value text default '',
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_tbl text := lower(trim(coalesce(p_table_name, '')));
  v_out_id int;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN or EXECUTIVE PIN required.');
  end if;

  if not public.app_config_table_is_admin_content(v_tbl)
     and not exists (select 1 from public.verify_user_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object(
      'ok', false,
      'error', format('Only the Owner or an EXECUTIVE can edit "%s" through the portal.', v_tbl)
    );
  end if;

  v_out_id := public.admin_upsert_config_row(p_admin_pin, p_table_name, p_pk_value, p_payload);
  return jsonb_build_object('ok', true, 'id', v_out_id);
end;
$$;

create or replace function public.admin_delete_config_row_v2(
  p_admin_pin text,
  p_table_name text,
  p_pk_value text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_tbl text := lower(trim(coalesce(p_table_name, '')));
  v_deleted boolean;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN or EXECUTIVE PIN required.');
  end if;

  if not public.app_config_table_is_admin_content(v_tbl)
     and not exists (select 1 from public.verify_user_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object(
      'ok', false,
      'error', format('Only the Owner or an EXECUTIVE can delete "%s" through the portal.', v_tbl)
    );
  end if;

  v_deleted := public.admin_delete_config_row(p_admin_pin, p_table_name, p_pk_value);
  return jsonb_build_object('ok', true, 'deleted', coalesce(v_deleted, false));
end;
$$;

grant execute on function public.admin_upsert_config_row_v2(text, text, text, jsonb) to anon, authenticated;
grant execute on function public.admin_delete_config_row_v2(text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Confirm
-- ---------------------------------------------------------------------------
select
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('admin_upsert_config_row_unchecked', 'admin_delete_config_row_unchecked')) as unchecked_config_impls,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('admin_upsert_config_row_v2', 'admin_delete_config_row_v2')) as browser_wrappers,
  (select count(*) from information_schema.role_routine_grants
    where routine_schema = 'public'
      and routine_name in ('admin_upsert_config_row', 'admin_delete_config_row',
                           'admin_upsert_config_row_unchecked', 'admin_delete_config_row_unchecked')
      and grantee in ('anon', 'authenticated')) as leaked_config_grants;

notify pgrst, 'reload schema';
