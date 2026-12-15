-- =============================================================================
-- 21 - BRANCH SCOPE (server-side, not just in the browser)
-- =============================================================================
-- RUN ORDER: after 20_security_hardening.sql. Safe to re-run.
--
-- THE PROBLEM
--   Every dashboard locks a branch user to their Assigned Branch, but that
--   lock lived only in JavaScript (getLockedUserBranch). At the RPC layer
--   app_read(), app_write_row(), app_insert_rows(), app_update_rows_by_ids(),
--   app_delete_row() and app_update_sale_doc() only proved "this is an active
--   user" and then touched whatever row was asked for. A STAFF account could
--   therefore read every branch, update any row by id, and void any receipt
--   by passing another branch's txn_ref. No triggers or RLS covered it.
--
-- THE FIX
--   The caller's scope is derived from the PIN/session on the server:
--     * Owner                -> global
--     * Assigned Branch ALL  -> global
--     * anything else        -> locked to that branch (case/space tolerant)
--   Reads get an extra WHERE; writes resolve the row that would result
--   (existing row merged with the payload) and refuse it when no branch
--   column matches the caller's branch. stock_transfers matches on
--   from_branch OR to_branch, so requesting a transfer out of your branch and
--   receiving one into it both keep working.
--
-- WHY "ANY MATCH" AND NOT "ALL MATCH"
--   A transfer legitimately has two branches. Requiring both to equal the
--   caller would block every cross-branch transfer, which is the core of the
--   module. "At least one side is mine" is the same rule the UI already uses.
--
-- WHAT IS NOT CHANGED
--   * Global accounts (Owner, branch = ALL) behave exactly as before.
--   * Reference tables are untouched: writes there go through the admin
--     config RPCs from migration 20, not app_apply_row.
--   * admin_restore_rows stays Owner-only, and the Owner is global.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Pre-flight
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.app_is_owner_user(int)') is null then
    raise exception 'Run 19_executive_hierarchy.sql first.';
  end if;
  if to_regprocedure('public.app_read(text, text, text[], jsonb, jsonb, int, int)') is null then
    raise exception 'Run 17_phase3b_read_guard.sql first.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Which columns carry the branch for each operational table?
--    Static map first (deterministic), then a "contains branch" fallback so a
--    differently-named column still gets covered instead of silently ignored.
-- ---------------------------------------------------------------------------
create or replace function public.app_table_branch_columns(p_table text)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_rel regclass;
  v_cols text[];
begin
  if v_tbl = '' then
    return array[]::text[];
  end if;

  v_rel := to_regclass(format('public.%I', v_tbl));
  if v_rel is null then
    return array[]::text[];
  end if;

  select coalesce(array_agg(w.col order by w.ord), array[]::text[])
    into v_cols
  from (values
    ('dsr',               'branch',      1),
    ('stock_transfers',   'from_branch', 1),
    ('stock_transfers',   'to_branch',   2),
    ('physical_counts',   'branch',      1),
    ('defective_units',   'branch',      1),
    ('purchase_orders',   'branch',      1),
    ('deliveries_received','branch',     1),
    ('eod_reports',       'branch',      1),
    ('pos_frontliners',   'branch',      1)
  ) as w(tbl, col, ord)
  where w.tbl = v_tbl
    and exists (
      select 1
      from pg_attribute a
      where a.attrelid = v_rel
        and a.attname = w.col
        and a.attnum > 0
        and not a.attisdropped
    );

  if v_cols is not null and cardinality(v_cols) > 0 then
    return v_cols;
  end if;

  select coalesce(array_agg(a.attname order by a.attnum), array[]::text[])
    into v_cols
  from pg_attribute a
  where a.attrelid = v_rel
    and a.attnum > 0
    and not a.attisdropped
    and a.attname ilike '%branch%';

  return coalesce(v_cols, array[]::text[]);
end;
$$;

revoke all on function public.app_table_branch_columns(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Resolve the caller's branch scope from the auth result.
--    NULL = global. Otherwise the normalised branch label.
-- ---------------------------------------------------------------------------
create or replace function public.app_scope_branch(p_auth jsonb)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id int;
  v_raw text;
begin
  if p_auth is null or not coalesce((p_auth ->> 'ok')::boolean, false) then
    return null;
  end if;

  v_id := nullif(p_auth ->> 'user_id', '')::int;
  if v_id is not null and public.app_is_owner_user(v_id) then
    return null;
  end if;

  v_raw := upper(btrim(coalesce(p_auth ->> 'branch', '')));
  if v_raw = '' or v_raw = 'ALL' then
    return null;
  end if;

  return v_raw;
end;
$$;

revoke all on function public.app_scope_branch(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Does this row belong to the caller's branch?
--    True when the scope is global, when the table carries no branch column,
--    or when at least one branch column matches.
-- ---------------------------------------------------------------------------
create or replace function public.app_row_branch_ok(
  p_table text,
  p_row jsonb,
  p_branch text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_scope text := upper(btrim(coalesce(p_branch, '')));
  v_cols text[];
  v_col text;
  v_val text;
  v_seen boolean := false;
begin
  if v_scope = '' or v_scope = 'ALL' then
    return true;
  end if;

  if p_row is null or jsonb_typeof(p_row) <> 'object' then
    return false;
  end if;

  v_cols := public.app_table_branch_columns(p_table);
  if v_cols is null or cardinality(v_cols) = 0 then
    return true;
  end if;

  foreach v_col in array v_cols loop
    v_seen := true;
    v_val := upper(btrim(coalesce(p_row ->> v_col, '')));
    if v_val <> '' and v_val = v_scope then
      return true;
    end if;
  end loop;

  return not v_seen;
end;
$$;

revoke all on function public.app_row_branch_ok(text, jsonb, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. SQL predicate for reads.
--    Returns NULL when the caller is global or the table has no branch column.
-- ---------------------------------------------------------------------------
create or replace function public.app_branch_sql(
  p_table text,
  p_alias text,
  p_branch text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_scope text := upper(btrim(coalesce(p_branch, '')));
  v_alias text := btrim(coalesce(p_alias, ''));
  v_prefix text := '';
  v_cols text[];
  v_parts text[] := array[]::text[];
  v_col text;
begin
  if v_scope = '' or v_scope = 'ALL' then
    return null;
  end if;

  if v_alias <> '' then
    v_prefix := quote_ident(v_alias) || '.';
  end if;

  v_cols := public.app_table_branch_columns(p_table);
  if v_cols is null or cardinality(v_cols) = 0 then
    return null;
  end if;

  foreach v_col in array v_cols loop
    v_parts := array_append(
      v_parts,
      format('upper(btrim(%s%I::text)) = %L', v_prefix, v_col, v_scope)
    );
  end loop;

  return '(' || array_to_string(v_parts, ' or ') || ')';
end;
$$;

revoke all on function public.app_branch_sql(text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Branch-checked row apply.
--    The 3-argument version is replaced by a 4-argument one so the scope is
--    explicit and cannot be forgotten by a caller.
-- ---------------------------------------------------------------------------
drop function if exists public.app_apply_row(text, text, jsonb);

create or replace function public.app_apply_row(
  p_table text,
  p_pk text,
  p_payload jsonb,
  p_branch text default null
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_scope text := upper(btrim(coalesce(p_branch, '')));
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
  v_old jsonb;
  v_new jsonb;
begin
  if not public.app_table_writable(v_tbl) then
    raise exception 'Table is not writable through the portal: %', p_table;
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.';
  end if;

  v_rel := format('public.%I', v_tbl)::regclass;

  -- --- branch scope -------------------------------------------------------
  if v_scope <> '' and v_scope <> 'ALL' then
    if p_pk is null or trim(p_pk) = '' then
      v_new := p_payload;
    else
      execute format(
        'select to_jsonb(x) from public.%I x where id::text = $1',
        v_tbl
      ) into v_old using p_pk;

      if v_old is null then
        return 0;
      end if;

      v_new := v_old || p_payload;
    end if;

    if not public.app_row_branch_ok(v_tbl, v_new, v_scope) then
      raise exception
        'Branch scope: you may only change rows for your assigned branch (%).',
        v_scope;
    end if;
  end if;

  -- --- insert -------------------------------------------------------------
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

  -- --- update -------------------------------------------------------------
  v_set := public.app_payload_set(v_tbl, p_payload, array['id']);

  execute format('update public.%I set %s where id::text = $2', v_tbl, v_set)
    using p_payload, p_pk;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.app_apply_row(text, text, jsonb, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Public write RPCs: pass the resolved scope into the row apply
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

  return jsonb_build_object(
    'ok', true,
    'rows', public.app_apply_row(
      p_table, p_pk, p_payload, public.app_scope_branch(v_auth)
    )
  );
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
  v_scope text;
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

  v_scope := public.app_scope_branch(v_auth);

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_count := v_count + public.app_apply_row(p_table, '', v_row, v_scope);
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
  v_scope text;
  v_id text;
  v_count int := 0;
begin
  v_auth := public.app_assert_pin(p_pin);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  v_scope := public.app_scope_branch(v_auth);

  foreach v_id in array coalesce(p_ids, '{}'::text[]) loop
    v_count := v_count + public.app_apply_row(p_table, v_id, p_payload, v_scope);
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
  v_scope text;
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_old jsonb;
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

  v_scope := public.app_scope_branch(v_auth);

  if v_scope is not null then
    execute format(
      'select to_jsonb(x) from public.%I x where id::text = $1',
      v_tbl
    ) into v_old using p_pk;

    if v_old is null then
      return jsonb_build_object('ok', true, 'rows', 0);
    end if;

    if not public.app_row_branch_ok(v_tbl, v_old, v_scope) then
      raise exception
        'Branch scope: you may only delete rows for your assigned branch (%).',
        v_scope;
    end if;
  end if;

  execute format('delete from public.%I where id::text = $1', v_tbl) using p_pk;
  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'rows', v_count);
end;
$$;

-- Bulk POS void: the receipt must belong to the caller's branch.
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
  v_scope text;
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_set text;
  v_pred text;
  v_count int := 0;
begin
  v_auth := public.app_assert_pin(p_pin);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  if not public.app_table_writable(v_tbl) then
    raise exception 'Table is not writable through the portal: %', p_table;
  end if;

  v_scope := public.app_scope_branch(v_auth);
  v_set := public.app_payload_set(v_tbl, p_payload, array['id']);

  if nullif(trim(coalesce(p_txn_ref, '')), '') is not null then
    if v_scope is null then
      execute format(
        'update public.%I set %s where txn_ref = $2 and (status is null or status <> $3)',
        v_tbl, v_set
      ) using p_payload, p_txn_ref, 'VOIDED';
    else
      v_pred := public.app_branch_sql(v_tbl, '', v_scope);
      execute format(
        'update public.%I set %s where txn_ref = $2 and (status is null or status <> $3)%s',
        v_tbl, v_set,
        case when v_pred is null then '' else ' and ' || v_pred end
      ) using p_payload, p_txn_ref, 'VOIDED';
    end if;
  else
    if v_scope is not null
       and v_scope <> upper(btrim(coalesce(p_branch, ''))) then
      raise exception
        'Branch scope: you may only void receipts for your assigned branch (%).',
        v_scope;
    end if;

    execute format(
      'update public.%I set %s where branch = $2 and si = $3 and (status is null or status <> $4)',
      v_tbl, v_set
    ) using p_payload, p_branch, p_si, 'VOIDED';
  end if;

  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'rows', v_count);
end;
$$;

revoke all on function public.app_write_row(text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.app_insert_rows(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.app_update_rows_by_ids(text, text, text[], jsonb) from public, anon, authenticated;
revoke all on function public.app_delete_row(text, text, text) from public, anon, authenticated;
revoke all on function public.app_update_sale_doc(text, text, text, text, text, jsonb) from public, anon, authenticated;

grant execute on function public.app_write_row(text, text, text, jsonb) to anon, authenticated;
grant execute on function public.app_insert_rows(text, text, jsonb) to anon, authenticated;
grant execute on function public.app_update_rows_by_ids(text, text, text[], jsonb) to anon, authenticated;
grant execute on function public.app_delete_row(text, text, text) to anon, authenticated;
grant execute on function public.app_update_sale_doc(text, text, text, text, text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Read guard: add the branch predicate
-- ---------------------------------------------------------------------------
create or replace function public.app_read(
  p_secret text,
  p_table text,
  p_columns text[] default null,
  p_filters jsonb default '{}'::jsonb,
  p_order jsonb default null,
  p_limit int default null,
  p_offset int default 0
)
returns setof jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_allowed constant text[] := array[
    'dsr', 'stock_transfers', 'physical_counts', 'defective_units',
    'purchase_orders', 'deliveries_received', 'eod_reports'
  ];
  v_table text := lower(trim(coalesce(p_table, '')));
  v_check jsonb;
  v_branch text;
  v_branch_pred text;
  v_cols text := '*';
  v_where text := '';
  v_order text := '';
  v_ord_parts text[] := array[]::text[];
  v_limit int := least(greatest(coalesce(p_limit, 2000), 1), 5000);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_filter_key text;
  v_filter_val jsonb;
  v_op text;
  v_op_val jsonb;
  v_txt text;
  v_order_item jsonb;
  v_order_col text;
  v_order_dir text;
begin
  -- --- 1. A real PIN or a live session token is required -------------------
  v_check := public.pin_check_scoped(coalesce(p_secret, ''), '|read', null);
  if not coalesce((v_check ->> 'ok')::boolean, false) then
    raise exception '%', coalesce(v_check ->> 'error', 'Sign in required to read data.');
  end if;

  -- --- 2. Table allow-list ------------------------------------------------
  if not (v_table = any (v_allowed)) then
    raise exception 'Table "%" is not readable through this endpoint.', v_table;
  end if;

  -- --- 2b. Branch scope ---------------------------------------------------
  -- A branch-locked account only ever sees rows for its own branch. This is
  -- the server-side twin of getLockedUserBranch() in the browser.
  v_branch := public.app_scope_branch(v_check);
  if v_branch is not null then
    v_branch_pred := public.app_branch_sql(v_table, 'src', v_branch);
    if v_branch_pred is not null then
      v_where := v_where || ' and ' || v_branch_pred;
    end if;
  end if;

  -- --- 3. Column allow-list -----------------------------------------------
  if p_columns is not null and cardinality(p_columns) > 0 then
    if exists (
      select 1
      from unnest(p_columns) as c(col)
      where not exists (
        select 1
        from pg_attribute a
        where a.attrelid = format('public.%I', v_table)::regclass
          and a.attname = c.col
          and a.attnum > 0
          and not a.attisdropped
      )
    ) then
      raise exception 'Unknown column requested from %.', v_table;
    end if;

    select string_agg(format('%I', c.col), ', ' order by c.ord)
      into v_cols
    from unnest(p_columns) with ordinality as c(col, ord);
  end if;

  -- --- 4. Filters (column and operator allow-lists, %L values) -------------
  for v_filter_key, v_filter_val in
    select key, value from jsonb_each(coalesce(p_filters, '{}'::jsonb))
  loop
    if not exists (
      select 1
      from pg_attribute a
      where a.attrelid = format('public.%I', v_table)::regclass
        and a.attname = v_filter_key
        and a.attnum > 0
        and not a.attisdropped
    ) then
      raise exception 'Unknown filter column "%" on %.', v_filter_key, v_table;
    end if;

    if jsonb_typeof(v_filter_val) = 'object' then
      for v_op, v_op_val in
        select key, value from jsonb_each(v_filter_val)
      loop
        v_op := lower(v_op);

        if v_op = 'is' then
          v_txt := lower(coalesce(v_op_val #>> '{}', ''));
          if v_txt = 'null' then
            v_where := v_where || format(' and %I is null', v_filter_key);
          elsif v_txt = 'true' then
            v_where := v_where || format(' and %I is true', v_filter_key);
          elsif v_txt = 'false' then
            v_where := v_where || format(' and %I is false', v_filter_key);
          else
            raise exception 'Unsupported is-filter value "%".', v_txt;
          end if;
          continue;
        end if;

        if v_op not in ('eq', 'neq', 'gt', 'gte', 'lt', 'lte') then
          raise exception 'Unsupported filter operator "%".', v_op;
        end if;

        if jsonb_typeof(v_op_val) = 'null' then
          v_where := v_where || case
            when v_op = 'eq' then format(' and %I is null', v_filter_key)
            else format(' and %I is not null', v_filter_key)
          end;
          continue;
        end if;

        v_txt := v_op_val #>> '{}';
        v_where := v_where || format(
          ' and %I %s %L',
          v_filter_key,
          case v_op
            when 'eq' then '='
            when 'neq' then '<>'
            when 'gt' then '>'
            when 'gte' then '>='
            when 'lt' then '<'
            else '<='
          end,
          v_txt
        );
      end loop;
    elsif jsonb_typeof(v_filter_val) = 'null' then
      v_where := v_where || format(' and %I is null', v_filter_key);
    else
      v_where := v_where || format(' and %I = %L', v_filter_key, v_filter_val #>> '{}');
    end if;
  end loop;

  -- --- 5. Order allow-list -------------------------------------------------
  if p_order is not null and jsonb_typeof(p_order) = 'array' then
    for v_order_item in select value from jsonb_array_elements(p_order)
    loop
      v_order_col := v_order_item ->> 'column';
      v_order_dir := lower(coalesce(v_order_item ->> 'dir', 'asc'));

      if v_order_col is null or v_order_col = '' then
        raise exception 'Order column is required.';
      end if;
      if v_order_dir not in ('asc', 'desc') then
        raise exception 'Order direction must be asc or desc.';
      end if;
      if not exists (
        select 1
        from pg_attribute a
        where a.attrelid = format('public.%I', v_table)::regclass
          and a.attname = v_order_col
          and a.attnum > 0
          and not a.attisdropped
      ) then
        raise exception 'Unknown order column "%" on %.', v_order_col, v_table;
      end if;

      v_ord_parts := array_append(v_ord_parts, format('%I %s', v_order_col, v_order_dir));
    end loop;
  end if;

  if cardinality(v_ord_parts) > 0 then
    v_order := ' order by ' || array_to_string(v_ord_parts, ', ');
  end if;

  -- --- 6. Execute the checked query ---------------------------------------
  return query execute format(
    'select to_jsonb(t) from (select %s from public.%I src where true%s%s limit %s offset %s) t',
    v_cols, v_table, v_where, v_order, v_limit, v_offset
  );
end;
$$;

revoke all on function public.app_read(text, text, text[], jsonb, jsonb, int, int)
  from public, anon, authenticated;
grant execute on function public.app_read(text, text, text[], jsonb, jsonb, int, int)
  to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Report + confirm
-- ---------------------------------------------------------------------------
do $$
declare
  v_tbl text;
  v_cols text[];
begin
  foreach v_tbl in array array[
    'dsr', 'stock_transfers', 'physical_counts', 'defective_units',
    'purchase_orders', 'deliveries_received', 'eod_reports'
  ] loop
    v_cols := public.app_table_branch_columns(v_tbl);
    if v_cols is null or cardinality(v_cols) = 0 then
      raise warning 'Branch scope: no branch column found on %. That table stays global.', v_tbl;
    else
      raise notice 'Branch scope: % -> %', v_tbl, array_to_string(v_cols, ', ');
    end if;
  end loop;
end $$;

select
  public.app_table_branch_columns('dsr')                as dsr_cols,
  public.app_table_branch_columns('stock_transfers')    as transfer_cols,
  public.app_table_branch_columns('physical_counts')    as pcount_cols,
  public.app_table_branch_columns('defective_units')    as defective_cols,
  public.app_table_branch_columns('purchase_orders')    as po_cols,
  public.app_table_branch_columns('deliveries_received') as delivery_cols,
  public.app_table_branch_columns('eod_reports')        as eod_cols,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'app_apply_row') as app_apply_row_overloads;

notify pgrst, 'reload schema';
