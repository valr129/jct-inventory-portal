-- =============================================================================
-- PHASE 3b — READ LOCKDOWN (the browser must present a PIN or session token)
-- =============================================================================
-- RUN ORDER: 16, then this. Safe to re-run.
--
-- THE PROBLEM
--   Phase 2 removed direct writes on the seven operational tables, but their
--   SELECT grant was left in place so the dashboards could load. Anyone
--   holding the public anon key could still read every sale, transfer,
--   physical count, defective unit, PO, delivery and EOD report.
--
-- THE FIX
--   1. app_read(secret, table, columns, filters, order, limit, offset)
--      verifies the caller through pin_check_scoped (a real PIN or a Phase 3a
--      session token) and returns the requested rows as JSON.
--   2. Only the seven operational tables are readable this way. Column,
--      filter and order names are checked against pg_attribute, and every
--      value is quoted with %L, so the dynamic SQL cannot be injected.
--   3. SELECT is revoked from anon/authenticated on those seven tables, so
--      PostgREST table reads stop working. POS/dashboard reads go through
--      app_read instead.
--   4. pos_users is also closed here: it never needed a public read grant,
--      and admin_list_users is the supported path. This also closes any
--      dashboard that still held a stale public read policy.
--
-- WHAT IS NOT IN THIS FILE
--   Config/reference tables (branches, MOPs, brands, banks, terms,
--   frontliners, announcements, portal links, item master) stay publicly
--   readable because the portal loads them before/without a full session.
--   Tightening those is a separate step.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Guarded read RPC
--    p_filters: {"status":{"neq":"VOIDED"}} or {"status":"VOIDED"}
--    p_order:   [{"column":"sale_date","dir":"desc"}, ...]
--    p_columns: null/empty = all columns; otherwise an explicit list.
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
    'select to_jsonb(t) from (select %s from public.%I where true%s%s limit %s offset %s) t',
    v_cols, v_table, v_where, v_order, v_limit, v_offset
  );
end;
$$;

revoke all on function public.app_read(text, text, text[], jsonb, jsonb, int, int)
  from public, anon, authenticated;
grant execute on function public.app_read(text, text, text[], jsonb, jsonb, int, int)
  to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Close the direct PostgREST read paths
-- ---------------------------------------------------------------------------
revoke select on table
  public.dsr,
  public.stock_transfers,
  public.physical_counts,
  public.defective_units,
  public.purchase_orders,
  public.deliveries_received,
  public.eod_reports
from public, anon, authenticated;

-- pos_users never needed a public read/write grant: the admin RPCs are the
-- only supported path, and they never return pin hashes.
revoke select, insert, update, delete on table public.pos_users
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Verify
-- ---------------------------------------------------------------------------
select
  (select count(*)
     from (values
       ('dsr'), ('stock_transfers'), ('physical_counts'), ('defective_units'),
       ('purchase_orders'), ('deliveries_received'), ('eod_reports'),
       ('pos_users')
     ) as t(name)
    where has_table_privilege('anon', 'public.' || t.name, 'SELECT')) as anon_read_grants_left,
  (select count(*)
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'app_read') as read_function,
  (select has_function_privilege('anon', 'public.app_read(text,text,text[],jsonb,jsonb,int,int)', 'EXECUTE')) as anon_can_call_read;

-- Make the new function visible to PostgREST immediately.
notify pgrst, 'reload schema';
