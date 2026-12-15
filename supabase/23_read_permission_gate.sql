-- =============================================================================
-- 23 - READ PERMISSION GATE (module keys enforced inside app_read)
-- =============================================================================
-- RUN ORDER: after 22_home_content_delegation.sql. Safe to re-run.
--
-- WHY THIS EXISTS
--   Migration 17 moved the seven operational tables behind app_read() and
--   revoked their direct PostgREST reads. That closed anonymous access, but
--   app_read only checked two things: the PIN/session is valid, and the row's
--   branch matches. It never looked at the caller's access tree.
--
--   Result: a STAFF account granted only "Reservation Slip" could call
--   app_read('purchase_orders') with their own PIN and read every supplier PO,
--   delivery, EOD cash report, physical count and sales row in their branch.
--   The hidden launchers were the only thing stopping them in the UI.
--
--   This migration adds the missing check: each sensitive table maps to the
--   module key(s) that legitimately read it. No key -> the RPC refuses.
--
-- WHY SOME TABLES STAY OPEN TO ANY ACTIVE ACCOUNT
--   dsr, stock_transfers and defective_units are read by Home's Hero Pulse
--   KPIs and by POS (return / collection lookups) for every role. Gating them
--   would blank the Home dashboard for cashiers and break POS lookup, so they
--   keep the pre-23 behaviour: valid PIN + branch scope, no module key.
--   The sales ledger therefore stays visible to selling staff, which is the
--   accepted trade-off of the "balanced" option.
--
-- WHAT IS ACTUALLY GATED
--   purchase_orders     -> po_view                      (po_create/po_receive imply it)
--   deliveries_received -> po_view, po_receive, inv_*   (Inventory SOH needs it)
--   eod_reports         -> pos_eod, ov_dashboard, ov_tracker
--   physical_counts     -> inv_pcount, inv_compare
--
-- SEPARATE LEAK CLOSED HERE
--   pos_item_master was never in the guarded list, so it was read straight
--   from PostgREST. The publishable key in the page source could fetch the
--   whole SKU catalogue INCLUDING default_cost, anonymously. Its direct SELECT
--   is revoked below and the read moves through app_read. Every module needs
--   the catalogue, so it only requires a valid PIN - the anonymous leak is
--   what closes.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Pre-flight
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.app_scope_branch(jsonb)') is null then
    raise exception 'Run 21_branch_scope.sql first.';
  end if;
  if to_regprocedure('public.app_is_owner_user(int)') is null then
    raise exception 'Run 19_executive_hierarchy.sql first.';
  end if;
  if to_regprocedure('public.app_read(text, text, text[], jsonb, jsonb, int, int)') is null then
    raise exception 'Run 17_phase3b_read_guard.sql first.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. The caller's effective permission list.
--    po_view is implied by po_create / po_receive, matching the tree editor
--    and canViewPo() in the browser. Legacy rows saved before rule A are
--    covered here too, so nobody loses the PO list they work from.
-- ---------------------------------------------------------------------------
create or replace function public.app_effective_modules(p_mods jsonb)
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(distinct m), array[]::text[])
  from (
    select jsonb_array_elements_text(
      case when jsonb_typeof(p_mods) = 'array' then p_mods else '[]'::jsonb end
    ) as m
    union
    select 'po_view'
    where jsonb_typeof(p_mods) = 'array'
      and p_mods ?| array['po_create', 'po_receive']
  ) s;
$$;

revoke all on function public.app_effective_modules(jsonb)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Table -> the key(s) that justify reading it.
--    NULL means "no module key required" (valid PIN + branch scope is enough).
-- ---------------------------------------------------------------------------
create or replace function public.app_table_read_keys(p_table text)
returns text[]
language sql
immutable
set search_path = public
as $$
  select case lower(trim(coalesce(p_table, '')))
    when 'purchase_orders' then
      array['po_view']
    when 'deliveries_received' then
      array['po_view', 'po_receive',
            'inv_soh', 'inv_compare', 'inv_age', 'inv_pcount', 'inv_defective']
    when 'eod_reports' then
      array['pos_eod', 'ov_dashboard', 'ov_tracker']
    when 'physical_counts' then
      array['inv_pcount', 'inv_compare']
    else
      null
  end;
$$;

revoke all on function public.app_table_read_keys(text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. app_read with the module gate
--    Body is 21_branch_scope.sql's version plus step 2c and the item master.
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
    'purchase_orders', 'deliveries_received', 'eod_reports', 'pos_item_master'
  ];
  v_table text := lower(trim(coalesce(p_table, '')));
  v_check jsonb;
  v_role text;
  v_mods text[];
  v_keys text[];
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
  v_branch := public.app_scope_branch(v_check);
  if v_branch is not null then
    v_branch_pred := public.app_branch_sql(v_table, 'src', v_branch);
    if v_branch_pred is not null then
      v_where := v_where || ' and ' || v_branch_pred;
    end if;
  end if;

  -- --- 2c. Module gate ----------------------------------------------------
  -- ADMIN, EXECUTIVE, the Owner and a full-access grant see everything.
  -- Everyone else needs at least one key that legitimately reads this table.
  v_keys := public.app_table_read_keys(v_table);
  if v_keys is not null and cardinality(v_keys) > 0 then
    v_role := upper(coalesce(v_check ->> 'role', ''));
    if not (
      v_role in ('ADMIN', 'EXECUTIVE')
      or public.app_is_owner_user(nullif(v_check ->> 'user_id', '')::int)
    ) then
      select public.app_effective_modules(coalesce(u.allowed_modules, '[]'::jsonb))
        into v_mods
      from public.pos_users u
      where u.id = nullif(v_check ->> 'user_id', '')::int
        and u.is_active = true;

      if v_mods is null then
        raise exception 'Your account is not active.';
      end if;

      if not ('ALL' = any (v_mods)) and not (v_mods && v_keys) then
        raise exception
          'Your access tree does not include the module that reads %. Ask the Owner or an Executive to grant: %.',
          v_table,
          array_to_string(v_keys, ' / ');
      end if;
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
-- 4. Close the anonymous SKU / cost read
--    app_read is SECURITY DEFINER, so the RPC keeps working for signed-in
--    users while direct PostgREST access disappears.
-- ---------------------------------------------------------------------------
revoke select on table public.pos_item_master from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Confirm
-- ---------------------------------------------------------------------------
select
  to_regprocedure('public.app_table_read_keys(text)') is not null as read_key_map_installed,
  to_regprocedure('public.app_effective_modules(jsonb)') is not null as module_implication_installed,
  (select count(*)
     from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name = 'pos_item_master'
      and privilege_type = 'SELECT'
      and grantee in ('anon', 'authenticated')) as direct_item_master_select_grants,
  (select count(*) from information_schema.role_routine_grants
    where routine_schema = 'public'
      and routine_name in ('app_table_read_keys', 'app_effective_modules')
      and grantee in ('anon', 'authenticated')) as leaked_helper_grants;

notify pgrst, 'reload schema';
