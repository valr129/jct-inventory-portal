-- ============================================================================
-- JCT Inventory & Sales Control
-- 13 - PHASE 2: PIN-CHECKED WRITES + ACCESS-LOG READ LOCKDOWN
-- ============================================================================
-- RUN ORDER
--   1. Run 12_admin_lockout.sql first (this file reuses pin_guard_*).
--   2. Deploy the matching portal build.
--   3. Run this whole file in Supabase SQL Editor.
--
-- WHY THE RPCs RETURN JSON INSTEAD OF RAISING
--   A wrong PIN must be *counted*. If the function raised an exception, the
--   whole statement would roll back - including the failed-attempt row - and
--   the lockout counter would never move. Every browser-facing function here
--   therefore returns {ok:false,error:...} on a bad PIN so the counter commits.
--
-- WHAT CHANGES
--   * The browser can no longer INSERT / UPDATE / DELETE the operational
--     tables directly with the anon key.
--   * Every write goes through an RPC that verifies an active staff PIN
--     (bcrypt, server-side lockout) before touching a row.
--   * site_access_logs can no longer be read with the anon key. Admin/Boss
--     screens use list_access_logs(), which requires a PIN. INSERT stays open
--     (append-only audit trail).
--   * Reads of the operational tables stay open for now (Phase 3 moves the
--     dashboards behind real sessions).
--
-- TABLES PROTECTED
--   dsr, stock_transfers, physical_counts, defective_units,
--   purchase_orders, deliveries_received, eod_reports
--
-- STILL DIRECT (by design)
--   site_access_logs INSERT, pos_frontliners via register_pos_frontliner(),
--   and all reference tables through the Phase 1 admin RPCs.
--
-- SAFE TO RE-RUN: yes. Functions are create or replace; REVOKE is idempotent.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Pre-flight: 12 must be installed
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.pin_guard_fail(text)') is null
     or to_regprocedure('public.pin_guard_clear(text)') is null then
    raise exception 'Run 12_admin_lockout.sql first.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Helper: minutes left on a lockout (0 = not locked). Never raises.
-- ---------------------------------------------------------------------------
create or replace function public.pin_guard_remaining(p_key text)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_locked timestamptz;
begin
  select a.locked_until
    into v_locked
  from public.pin_login_attempts a
  where a.client_key = p_key;

  if v_locked is not null and v_locked > now() then
    return greatest(1, ceil(extract(epoch from (v_locked - now())) / 60.0)::int);
  end if;
  return 0;
end;
$$;

revoke all on function public.pin_guard_remaining(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Generic scoped PIN check (internal)
--    p_scope -> counter suffix, p_roles -> null for "any active user"
-- ---------------------------------------------------------------------------
create or replace function public.pin_check_scoped(
  p_pin text,
  p_scope text,
  p_roles text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_pin, ''));
  v_key text := public.get_request_client_key() || coalesce(p_scope, '');
  v_mins int;
  v_user record;
begin
  v_mins := public.pin_guard_remaining(v_key);
  if v_mins > 0 then
    return jsonb_build_object(
      'ok', false,
      'locked', true,
      'error', format('Too many failed PIN attempts. Locked for %s more minute(s).', v_mins)
    );
  end if;

  if v_clean !~ '^[0-9]{4,8}$' then
    perform public.pin_guard_fail(v_key);
    return jsonb_build_object('ok', false, 'error', 'Invalid or inactive PIN.');
  end if;

  select u.id, u.name::text as name, u.role::text as role, u.branch::text as branch
    into v_user
  from public.pos_users u
  where u.is_active = true
    and u.pin_hash <> ''
    and (p_roles is null or u.role::text = any (p_roles))
    and u.pin_hash = extensions.crypt(v_clean, u.pin_hash)
  limit 1;

  if v_user.id is null then
    perform public.pin_guard_fail(v_key);
    return jsonb_build_object('ok', false, 'error', 'Invalid or inactive PIN.');
  end if;

  perform public.pin_guard_clear(v_key);

  return jsonb_build_object(
    'ok', true,
    'user_id', v_user.id,
    'role', v_user.role,
    'branch', v_user.branch
  );
end;
$$;

revoke all on function public.pin_check_scoped(text, text, text[]) from public, anon, authenticated;

-- Any active user (all portal writes except admin-only actions).
create or replace function public.app_assert_pin(p_pin text)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.pin_check_scoped(p_pin, '|write', null);
$$;

revoke all on function public.app_assert_pin(text) from public, anon, authenticated;

-- ADMIN (or ADMIN+BOSS when p_allow_boss) with the shared |admin counter.
create or replace function public.app_assert_admin(p_pin text, p_allow_boss boolean default false)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.pin_check_scoped(
    p_pin,
    '|admin',
    case when coalesce(p_allow_boss, false) then array['ADMIN', 'BOSS'] else array['ADMIN'] end
  );
$$;

revoke all on function public.app_assert_admin(text, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Table allow-list + dynamic column helpers
-- ---------------------------------------------------------------------------
create or replace function public.app_table_writable(p_table text)
returns boolean
language sql
immutable
as $$
  select lower(trim(coalesce(p_table, ''))) = any (array[
    'dsr',
    'stock_transfers',
    'physical_counts',
    'defective_units',
    'purchase_orders',
    'deliveries_received',
    'eod_reports'
  ]);
$$;

revoke all on function public.app_table_writable(text) from public, anon, authenticated;

-- Builds one "value expression" against $1 (the jsonb payload parameter).
create or replace function public.app_value_expr(p_key text, p_type text)
returns text
language plpgsql
immutable
as $$
begin
  if p_type = 'jsonb' then
    return format('($1 -> %L)', p_key);
  elsif p_type = 'json' then
    return format('(($1 -> %L)::json)', p_key);
  elsif right(p_type, 2) = '[]' then
    return format(
      '(select array_agg(x::%s) from jsonb_array_elements_text($1 -> %L) x)',
      left(p_type, length(p_type) - 2), p_key
    );
  end if;
  return format('(($1 ->> %L)::%s)', p_key, p_type);
end;
$$;

revoke all on function public.app_value_expr(text, text) from public, anon, authenticated;

-- Builds "col = expr" for an UPDATE.
create or replace function public.app_payload_set(
  p_table text,
  p_payload jsonb,
  p_skip text[] default '{}'::text[]
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_rel regclass := format('public.%I', p_table)::regclass;
  v_key text;
  v_col text;
  v_type text;
  v_gen "char";
  v_set text := '';
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or p_payload = '{}'::jsonb then
    raise exception 'Empty payload for %', p_table;
  end if;

  for v_key in select jsonb_object_keys(p_payload) loop
    if v_key = any (coalesce(p_skip, '{}'::text[])) then continue; end if;

    select a.attname, format_type(a.atttypid, a.atttypmod), a.attgenerated
      into v_col, v_type, v_gen
    from pg_attribute a
    where a.attrelid = v_rel
      and a.attname = v_key
      and a.attnum > 0
      and not a.attisdropped;

    if v_col is null then
      raise exception 'Unknown column "%" on table %', v_key, p_table;
    end if;
    if v_gen = 's' then continue; end if;

    v_set := v_set || format('%I = %s, ', v_key, public.app_value_expr(v_key, v_type));
  end loop;

  if v_set = '' then
    raise exception 'No writable columns in payload for %', p_table;
  end if;

  return left(v_set, length(v_set) - 2);
end;
$$;

revoke all on function public.app_payload_set(text, jsonb, text[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Row apply (insert when p_pk is empty, update when it is not)
-- ---------------------------------------------------------------------------
create or replace function public.app_apply_row(
  p_table text,
  p_pk text,
  p_payload jsonb
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_rel regclass;
  v_key text;
  v_col text;
  v_type text;
  v_gen "char";
  v_ident "char";
  v_cols text := '';
  v_vals text := '';
  v_set text;
  v_count int := 0;
begin
  if not public.app_table_writable(v_tbl) then
    raise exception 'Table is not writable through the portal: %', p_table;
  end if;

  v_rel := format('public.%I', v_tbl)::regclass;

  if p_pk is null or trim(p_pk) = '' then
    for v_key in select jsonb_object_keys(p_payload) loop
      select a.attname, format_type(a.atttypid, a.atttypmod), a.attgenerated, a.attidentity
        into v_col, v_type, v_gen, v_ident
      from pg_attribute a
      where a.attrelid = v_rel
        and a.attname = v_key
        and a.attnum > 0
        and not a.attisdropped;

      if v_col is null then
        raise exception 'Unknown column "%" on table %', v_key, v_tbl;
      end if;
      if v_gen = 's' then continue; end if;
      if v_ident = 'a' then continue; end if;
      if v_ident <> '' and (p_payload -> v_key) = 'null'::jsonb then continue; end if;

      v_cols := v_cols || format('%I, ', v_key);
      v_vals := v_vals || public.app_value_expr(v_key, v_type) || ', ';
    end loop;

    if v_cols = '' then
      raise exception 'No writable columns in payload for %', v_tbl;
    end if;

    execute format(
      'insert into public.%I (%s) values (%s)',
      v_tbl, left(v_cols, length(v_cols) - 2), left(v_vals, length(v_vals) - 2)
    ) using p_payload;

    return 1;
  end if;

  v_set := public.app_payload_set(v_tbl, p_payload, array['id']);

  execute format('update public.%I set %s where id::text = $2', v_tbl, v_set)
    using p_payload, p_pk;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.app_apply_row(text, text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Public write RPCs (the only browser-reachable write path)
-- ---------------------------------------------------------------------------
create or replace function public.app_write_row(
  p_pin text,
  p_table text,
  p_pk text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth jsonb;
begin
  v_auth := public.app_assert_pin(p_pin);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  return jsonb_build_object('ok', true, 'rows', public.app_apply_row(p_table, p_pk, p_payload));
end;
$$;

create or replace function public.app_insert_rows(
  p_pin text,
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
  v_row jsonb;
  v_count int := 0;
begin
  v_auth := public.app_assert_pin(p_pin);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array.';
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_count := v_count + public.app_apply_row(p_table, '', v_row);
  end loop;

  return jsonb_build_object('ok', true, 'rows', v_count);
end;
$$;

create or replace function public.app_update_rows_by_ids(
  p_pin text,
  p_table text,
  p_ids text[],
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth jsonb;
  v_id text;
  v_count int := 0;
begin
  v_auth := public.app_assert_pin(p_pin);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  foreach v_id in array coalesce(p_ids, '{}'::text[]) loop
    v_count := v_count + public.app_apply_row(p_table, v_id, p_payload);
  end loop;

  return jsonb_build_object('ok', true, 'rows', v_count);
end;
$$;

create or replace function public.app_delete_row(
  p_pin text,
  p_table text,
  p_pk text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth jsonb;
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_count int := 0;
begin
  v_auth := public.app_assert_pin(p_pin);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  if not public.app_table_writable(v_tbl) then
    raise exception 'Table is not writable through the portal: %', p_table;
  end if;
  if p_pk is null or trim(p_pk) = '' then
    raise exception 'Missing row id.';
  end if;

  execute format('delete from public.%I where id::text = $1', v_tbl) using p_pk;
  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'rows', v_count);
end;
$$;

-- Bulk POS void: update every open row of one receipt (txn_ref) or one SI.
create or replace function public.app_update_sale_doc(
  p_pin text,
  p_table text,
  p_txn_ref text,
  p_si text,
  p_branch text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth jsonb;
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_set text;
  v_count int := 0;
begin
  v_auth := public.app_assert_pin(p_pin);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  if not public.app_table_writable(v_tbl) then
    raise exception 'Table is not writable through the portal: %', p_table;
  end if;

  v_set := public.app_payload_set(v_tbl, p_payload, array['id']);

  if nullif(trim(coalesce(p_txn_ref, '')), '') is not null then
    execute format(
      'update public.%I set %s where txn_ref = $2 and (status is null or status <> $3)',
      v_tbl, v_set
    ) using p_payload, p_txn_ref, 'VOIDED';
  else
    execute format(
      'update public.%I set %s where branch = $2 and si = $3 and (status is null or status <> $4)',
      v_tbl, v_set
    ) using p_payload, p_branch, p_si, 'VOIDED';
  end if;

  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'rows', v_count);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Admin backup restore (upsert by id), PIN-checked
-- ---------------------------------------------------------------------------
create or replace function public.app_upsert_row(p_table text, p_row jsonb)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_rel regclass;
  v_key text;
  v_col text;
  v_type text;
  v_gen "char";
  v_ident "char";
  v_cols text := '';
  v_vals text := '';
  v_upd text := '';
  v_sql text;
  v_count int := 0;
begin
  v_rel := format('public.%I', v_tbl)::regclass;

  if (p_row ->> 'id') is null or trim(p_row ->> 'id') = '' then
    raise exception 'Restore row for % has no id.', p_table;
  end if;

  for v_key in select jsonb_object_keys(p_row) loop
    select a.attname, format_type(a.atttypid, a.atttypmod), a.attgenerated, a.attidentity
      into v_col, v_type, v_gen, v_ident
    from pg_attribute a
    where a.attrelid = v_rel
      and a.attname = v_key
      and a.attnum > 0
      and not a.attisdropped;

    if v_col is null then continue; end if;
    if v_gen = 's' then continue; end if;
    if v_ident = 'a' then continue; end if;
    if v_ident <> '' and (p_row -> v_key) = 'null'::jsonb then continue; end if;

    v_cols := v_cols || format('%I, ', v_key);
    v_vals := v_vals || public.app_value_expr(v_key, v_type) || ', ';
    if v_key <> 'id' then
      v_upd := v_upd || format('%I = excluded.%I, ', v_key, v_key);
    end if;
  end loop;

  if v_cols = '' then
    raise exception 'Restore row for % has no writable columns.', p_table;
  end if;

  v_sql := format(
    'insert into public.%I (%s) values (%s) on conflict (id) do ',
    v_tbl,
    left(v_cols, length(v_cols) - 2),
    left(v_vals, length(v_vals) - 2)
  );

  if v_upd = '' then
    v_sql := v_sql || 'nothing';
  else
    v_sql := v_sql || 'update set ' || left(v_upd, length(v_upd) - 2);
  end if;

  execute v_sql using p_row;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.app_upsert_row(text, jsonb) from public, anon, authenticated;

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
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_row jsonb;
  v_count int := 0;
begin
  v_auth := public.app_assert_admin(p_admin_pin, false);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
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

-- ---------------------------------------------------------------------------
-- 7. Access-log read RPC (ADMIN / BOSS only)
-- ---------------------------------------------------------------------------
create or replace function public.list_access_logs(
  p_pin text,
  p_limit int default 500
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth jsonb;
  v_logs jsonb;
begin
  v_auth := public.app_assert_admin(p_pin, true);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  select coalesce(jsonb_agg(to_jsonb(l) order by l.time_in desc nulls last), '[]'::jsonb)
    into v_logs
  from (
    select *
    from public.site_access_logs
    order by time_in desc nulls last
    limit greatest(1, least(coalesce(p_limit, 500), 2000))
  ) l;

  return jsonb_build_object('ok', true, 'logs', v_logs);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Lock the direct write paths
-- ---------------------------------------------------------------------------
revoke insert, update, delete on table
  public.dsr,
  public.stock_transfers,
  public.physical_counts,
  public.defective_units,
  public.purchase_orders,
  public.deliveries_received,
  public.eod_reports
from anon, authenticated;

-- Audit trail: keep append-only inserts, remove public reads.
revoke select on table public.site_access_logs from anon, authenticated;
grant insert on table public.site_access_logs to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. Grants for the new browser-facing RPCs
-- ---------------------------------------------------------------------------
grant execute on function public.app_write_row(text, text, text, jsonb) to anon, authenticated;
grant execute on function public.app_insert_rows(text, text, jsonb) to anon, authenticated;
grant execute on function public.app_update_rows_by_ids(text, text, text[], jsonb) to anon, authenticated;
grant execute on function public.app_delete_row(text, text, text) to anon, authenticated;
grant execute on function public.app_update_sale_doc(text, text, text, text, text, jsonb) to anon, authenticated;
grant execute on function public.admin_restore_rows(text, text, jsonb) to anon, authenticated;
grant execute on function public.list_access_logs(text, int) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 10. Confirm
-- ---------------------------------------------------------------------------
select
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('app_write_row', 'app_insert_rows', 'app_update_rows_by_ids',
                        'app_delete_row', 'app_update_sale_doc', 'admin_restore_rows',
                        'list_access_logs')) as write_rpcs,
  (select count(*) from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name in ('dsr', 'stock_transfers', 'physical_counts', 'defective_units',
                         'purchase_orders', 'deliveries_received', 'eod_reports')
      and grantee = 'anon'
      and privilege_type in ('INSERT', 'UPDATE', 'DELETE')) as anon_write_grants_left,
  (select count(*) from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name = 'site_access_logs'
      and grantee = 'anon'
      and privilege_type = 'SELECT') as anon_log_reads_left;

-- Make the new functions visible to PostgREST immediately.
notify pgrst, 'reload schema';

