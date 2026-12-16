-- =============================================================================
-- 24 - BATCH ITEM MASTER UPLOAD (Excel -> pos_item_master)
-- =============================================================================
-- RUN ORDER: after 23_read_permission_gate.sql. Safe to re-run.
--
-- WHY THIS EXISTS
--   System Control can edit one item at a time, and it is Owner/EXECUTIVE
--   only. Adding new accessory SKUs in bulk needed either an admin account or
--   30 manual saves. This RPC accepts one validated batch of up to 500 rows
--   and upserts them into pos_item_master.
--
-- WHO CAN USE IT
--   ADMIN / EXECUTIVE / Owner, or any active account whose access tree
--   contains "inv_item_upload" (new key: Inventory -> Batch Upload New Items).
--   Same shape as 22_home_content_delegation.sql: the role keeps working,
--   and a named grant can delegate the tool without handing over an account.
--
-- SAFETY
--   * Every row is validated before anything is written. One bad row rejects
--     the whole batch, so a half-imported catalogue is impossible.
--   * Only these columns are writable: code, description, brand, track type,
--     SRP, cost, active. `id` and `created_at` are never touched.
--   * Upsert is keyed on exact_item_code, the same key the admin writer uses,
--     so a re-upload updates the existing row instead of duplicating it.
--   * Duplicate codes inside one file collapse to the last row and are counted
--     in the response.
--   * Money must be a plain non-negative number, capped at 100,000,000.
--   * Direct PostgREST writes to pos_item_master were already revoked; this
--     function is SECURITY DEFINER and is the only new write path.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Pre-flight
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.pos_item_master') is null then
    raise exception 'Table public.pos_item_master is missing.';
  end if;
  if to_regprocedure('public.app_auth_has_module(jsonb, text)') is null then
    raise exception 'Run 22_home_content_delegation.sql first.';
  end if;
  if to_regprocedure('public.app_is_owner_user(int)') is null then
    raise exception 'Run 19_executive_hierarchy.sql first.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. The upsert key must be unique.
--    The admin writer already relies on it; create it if an older database
--    never had one, but refuse to guess when duplicates already exist.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1
    from pg_index i
    join pg_class c on c.oid = i.indrelid
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
    where c.oid = 'public.pos_item_master'::regclass
      and i.indisunique
      and a.attname = 'exact_item_code'
  ) then
    if exists (
      select 1
      from public.pos_item_master
      group by exact_item_code
      having count(*) > 1
    ) then
      raise exception
        'pos_item_master has duplicate exact_item_code rows. Remove them first: select exact_item_code, count(*) from public.pos_item_master group by 1 having count(*) > 1;';
    end if;
    create unique index pos_item_master_exact_item_code_key
      on public.pos_item_master (exact_item_code);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Batch upsert
-- ---------------------------------------------------------------------------
create or replace function public.app_bulk_upsert_item_master(
  p_secret text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_auth jsonb;
  v_role text;
  v_is_admin boolean;
  v_row jsonb;
  v_idx int := 0;
  v_clean jsonb := '[]'::jsonb;
  v_errors jsonb := '[]'::jsonb;
  v_code text;
  v_desc text;
  v_brand text;
  v_track text;
  v_srp_txt text;
  v_cost_txt text;
  v_active_txt text;
  v_srp numeric;
  v_cost numeric;
  v_active boolean;
  v_codes text[];
  v_unique int := 0;
  v_total int := 0;
  v_dupes int := 0;
  v_existing int := 0;
  v_inserted int := 0;
  v_updated int := 0;
begin
  -- --- 1. Real PIN or live session ---------------------------------------
  v_auth := public.pin_check_scoped(coalesce(p_secret, ''), '|items', null);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  -- --- 2. Who may upload --------------------------------------------------
  v_role := upper(coalesce(v_auth ->> 'role', ''));
  v_is_admin := v_role in ('ADMIN', 'EXECUTIVE')
    or public.app_is_owner_user(nullif(v_auth ->> 'user_id', '')::int);

  if not v_is_admin and not public.app_auth_has_module(v_auth, 'inv_item_upload') then
    return jsonb_build_object(
      'ok', false,
      'error', 'Your access tree does not include "inv_item_upload". Ask the Owner or an Executive to grant it.'
    );
  end if;

  -- --- 3. Shape of the batch ---------------------------------------------
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return jsonb_build_object('ok', false, 'error', 'p_rows must be a JSON array of item rows.');
  end if;

  v_total := jsonb_array_length(p_rows);
  if v_total = 0 then
    return jsonb_build_object('ok', false, 'error', 'The file has no data rows.');
  end if;
  if v_total > 500 then
    return jsonb_build_object('ok', false, 'error', 'Upload at most 500 items per batch. Split the file.');
  end if;

  -- --- 4. Validate every row before writing anything ----------------------
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_idx := v_idx + 1;
    v_code := upper(btrim(coalesce(v_row ->> 'exact_item_code', '')));

    if v_code = '' then
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', 'EXACT_ITEM_CODE is required.');
      continue;
    end if;
    if length(v_code) > 64 then
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', 'EXACT_ITEM_CODE is longer than 64 characters.');
      continue;
    end if;
    if v_code ~ '[[:cntrl:]]' then
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', 'EXACT_ITEM_CODE contains control characters.');
      continue;
    end if;

    v_desc := upper(btrim(coalesce(v_row ->> 'grouped_model_color', '')));
    if v_desc = '' then
      v_desc := v_code;
    end if;
    if length(v_desc) > 200 then
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', 'MODEL_DESCRIPTION is longer than 200 characters.');
      continue;
    end if;

    v_brand := upper(btrim(coalesce(v_row ->> 'brand', '')));
    if v_brand = '' then
      v_brand := 'SAMSUNG ACCS';
    end if;
    if length(v_brand) > 60 then
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', 'BRAND is longer than 60 characters.');
      continue;
    end if;

    v_track := upper(btrim(coalesce(v_row ->> 'track_type', '')));
    if v_track = '' then
      v_track := 'NON-SERIALIZED';
    end if;
    v_track := replace(v_track, ' ', '-');
    if v_track in ('CARE-PLUS', 'CARE+') then
      v_track := 'CARE_PLUS';
    end if;
    if v_track not in ('SERIALIZED', 'NON-SERIALIZED', 'CARE_PLUS') then
      v_errors := v_errors || jsonb_build_object(
        'row', v_idx,
        'message', format('TRACK_TYPE "%s" must be SERIALIZED, NON-SERIALIZED or CARE_PLUS.', v_track)
      );
      continue;
    end if;

    v_srp_txt := btrim(coalesce(v_row ->> 'default_srp', ''));
    if v_srp_txt <> '' and v_srp_txt !~ '^[0-9]+(\.[0-9]+)?$' then
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', format('SRP "%s" is not a valid non-negative number.', v_srp_txt));
      continue;
    end if;
    v_srp := case when v_srp_txt = '' then 0 else v_srp_txt::numeric end;
    if v_srp > 100000000 then
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', 'SRP is unrealistically high (max 100,000,000).');
      continue;
    end if;

    v_cost_txt := btrim(coalesce(v_row ->> 'default_cost', ''));
    if v_cost_txt <> '' and v_cost_txt !~ '^[0-9]+(\.[0-9]+)?$' then
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', format('COST "%s" is not a valid non-negative number.', v_cost_txt));
      continue;
    end if;
    v_cost := case when v_cost_txt = '' then 0 else v_cost_txt::numeric end;
    if v_cost > 100000000 then
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', 'COST is unrealistically high (max 100,000,000).');
      continue;
    end if;

    v_active_txt := upper(btrim(coalesce(v_row ->> 'is_active', '')));
    if v_active_txt = '' or v_active_txt in ('TRUE', '1', 'YES', 'Y', 'ACTIVE') then
      v_active := true;
    elsif v_active_txt in ('FALSE', '0', 'NO', 'N', 'INACTIVE') then
      v_active := false;
    else
      v_errors := v_errors || jsonb_build_object('row', v_idx, 'message', format('ACTIVE "%s" must be TRUE or FALSE.', v_active_txt));
      continue;
    end if;

    v_clean := v_clean || jsonb_build_object(
      'exact_item_code', v_code,
      'grouped_model_color', v_desc,
      'brand', v_brand,
      'track_type', v_track,
      'default_srp', v_srp,
      'default_cost', v_cost,
      'is_active', v_active
    );
  end loop;

  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object(
      'ok', false,
      'error', format('%s row(s) need fixing. Nothing was saved.', jsonb_array_length(v_errors)),
      'errors', v_errors
    );
  end if;

  -- --- 5. Count what this batch will do -----------------------------------
  select array_agg(distinct value ->> 'exact_item_code'), count(*)
    into v_codes, v_total
  from jsonb_array_elements(v_clean);

  v_unique := coalesce(cardinality(v_codes), 0);
  v_dupes := greatest(v_total - v_unique, 0);

  select count(*)
    into v_existing
  from public.pos_item_master m
  where m.exact_item_code = any (v_codes);

  v_updated := v_existing;
  v_inserted := greatest(v_unique - v_existing, 0);

  -- --- 6. Write ------------------------------------------------------------
  -- Later rows win when the same code appears twice in one file.
  for v_row in select value from jsonb_array_elements(v_clean) loop
    insert into public.pos_item_master
      (exact_item_code, grouped_model_color, brand, track_type,
       default_srp, default_cost, is_active)
    values (
      v_row ->> 'exact_item_code',
      v_row ->> 'grouped_model_color',
      v_row ->> 'brand',
      v_row ->> 'track_type',
      (v_row ->> 'default_srp')::numeric,
      (v_row ->> 'default_cost')::numeric,
      (v_row ->> 'is_active')::boolean
    )
    on conflict (exact_item_code) do update set
      grouped_model_color = excluded.grouped_model_color,
      brand = excluded.brand,
      track_type = excluded.track_type,
      default_srp = excluded.default_srp,
      default_cost = excluded.default_cost,
      is_active = excluded.is_active;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'total', v_total,
    'unique', v_unique,
    'inserted', v_inserted,
    'updated', v_updated,
    'duplicates', v_dupes
  );
end;
$$;

revoke all on function public.app_bulk_upsert_item_master(text, jsonb)
  from public, anon, authenticated;
grant execute on function public.app_bulk_upsert_item_master(text, jsonb)
  to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Confirm
-- ---------------------------------------------------------------------------
select
  to_regprocedure('public.app_bulk_upsert_item_master(text, jsonb)') is not null
    as item_upload_rpc_installed,
  (select count(*)
     from pg_index i
     join pg_class c on c.oid = i.indrelid
     join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
    where c.oid = 'public.pos_item_master'::regclass
      and i.indisunique
      and a.attname = 'exact_item_code') as unique_code_index_count,
  (select count(*)
     from information_schema.role_routine_grants
    where routine_schema = 'public'
      and routine_name = 'app_bulk_upsert_item_master'
      and grantee in ('anon', 'authenticated')) as browser_grants;

notify pgrst, 'reload schema';
