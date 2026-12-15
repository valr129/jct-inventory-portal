-- =============================================================================
-- 22 - HOME CONTENT DELEGATION (Store Bulletins + Portal Links)
-- =============================================================================
-- RUN ORDER: after 21_branch_scope.sql. Safe to re-run.
--
-- WHY THIS EXISTS
--   Migrations 19/20 give the Home page's content tools (Store Bulletins and
--   the Portal Links editor) only to ADMIN and above. The access tree cannot
--   delegate them, because the write path (admin_upsert_config_row) requires
--   an ADMIN PIN.
--
--   This migration adds one narrow RPC, app_save_home_content(), that writes
--   ONLY pos_announcements and pos_portal_links. It accepts either:
--     * ADMIN / EXECUTIVE / Owner          (unchanged behaviour), or
--     * an active user whose allowed_modules contains
--         home_bulletins  -> pos_announcements
--         home_links      -> pos_portal_links
--
--   System Control reference tables (branches, MOPs, brands, banks, terms,
--   item master, frontliners) are NOT reachable here. They stay Owner /
--   EXECUTIVE only, as set by migration 20.
--
-- SAFEGUARDS
--   * A delegated editor cannot create or archive a "PIN RESET REQUEST"
--     announcement: the internal reset queue stays admin-only, so a bulletin
--     editor can never forge a notice that looks like a staff reset request.
--   * A branch-locked delegated editor always posts to their own branch; the
--     target_branch field is overwritten server-side. ADMIN/EXECUTIVE keep
--     full choice of target branch.
--   * Column handling mirrors the original admin writer exactly (uppercase
--     normalisation, defaults, on-conflict slug upsert), so nothing changes
--     for the ADMIN path.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Pre-flight
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.app_scope_branch(jsonb)') is null then
    raise exception 'Run 21_branch_scope.sql first.';
  end if;
  if to_regprocedure('public.pin_check_scoped(text, text, text[])') is null then
    raise exception 'Run 14_phase3_sessions.sql first.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Does the authenticated caller's access tree contain this key?
-- ---------------------------------------------------------------------------
create or replace function public.app_auth_has_module(p_auth jsonb, p_module text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id int;
  v_mods jsonb;
  v_key text := lower(trim(coalesce(p_module, '')));
begin
  if p_auth is null or not coalesce((p_auth ->> 'ok')::boolean, false) then
    return false;
  end if;
  if v_key = '' then
    return false;
  end if;

  v_id := nullif(p_auth ->> 'user_id', '')::int;
  if v_id is null then
    return false;
  end if;

  select coalesce(u.allowed_modules, '[]'::jsonb)
    into v_mods
  from public.pos_users u
  where u.id = v_id
    and u.is_active = true;

  if v_mods is null then
    return false;
  end if;

  if v_mods @> '["ALL"]'::jsonb then
    return true;
  end if;

  return v_mods @> jsonb_build_array(v_key);
end;
$$;

revoke all on function public.app_auth_has_module(jsonb, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Home content writer
-- ---------------------------------------------------------------------------
create or replace function public.app_save_home_content(
  p_secret text,
  p_table text,
  p_pk text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_auth jsonb;
  v_role text;
  v_tbl text := lower(trim(coalesce(p_table, '')));
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_pk bigint := coalesce(nullif(trim(coalesce(p_pk, '')), '')::bigint, 0);
  v_is_admin boolean;
  v_module text;
  v_scope text;
  v_out_id bigint := v_pk;
  v_count int := 0;
begin
  -- --- 1. Real PIN or live session token --------------------------------
  v_auth := public.pin_check_scoped(coalesce(p_secret, ''), '|home', null);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    return v_auth;
  end if;

  -- --- 2. Only the two Home tables are served here ----------------------
  if v_tbl not in ('pos_announcements', 'pos_portal_links') then
    return jsonb_build_object(
      'ok', false,
      'error', 'This endpoint only writes Store Bulletins and Portal Links.'
    );
  end if;

  -- ADMIN / EXECUTIVE / Owner keep the old behaviour. Roles come from the
  -- verified auth result, so a session token and a raw PIN behave the same.
  v_role := upper(coalesce(v_auth ->> 'role', ''));
  v_is_admin := v_role in ('ADMIN', 'EXECUTIVE')
    or public.app_is_owner_user(nullif(v_auth ->> 'user_id', '')::int);

  v_module := case v_tbl
    when 'pos_announcements' then 'home_bulletins'
    else 'home_links'
  end;

  if not v_is_admin and not public.app_auth_has_module(v_auth, v_module) then
    return jsonb_build_object(
      'ok', false,
      'error', format(
        'Your access tree does not include "%s". Ask the Owner or an Executive to grant it.',
        v_module
      )
    );
  end if;

  -- --- 3. Safeguards for delegated editors ------------------------------
  if v_tbl = 'pos_announcements' and not v_is_admin then
    if upper(btrim(coalesce(v_payload ->> 'title', ''))) = 'PIN RESET REQUEST' then
      return jsonb_build_object(
        'ok', false,
        'error', 'PIN reset notices are reserved for the admin queue.'
      );
    end if;

    if v_pk <> 0 and exists (
      select 1 from public.pos_announcements a
      where a.id = v_pk
        and upper(btrim(coalesce(a.title, ''))) = 'PIN RESET REQUEST'
    ) then
      return jsonb_build_object(
        'ok', false,
        'error', 'PIN reset notices are reserved for the admin queue.'
      );
    end if;

    -- A branch-locked editor may only address their own branch.
    v_scope := public.app_scope_branch(v_auth);
    if v_scope is not null then
      v_payload := jsonb_set(v_payload, '{target_branch}', to_jsonb(v_scope));
    end if;
  end if;

  -- --- 4. Write ---------------------------------------------------------
  if v_tbl = 'pos_announcements' then
    if v_pk = 0 then
      insert into public.pos_announcements
        (title, message, priority, target_branch, posted_by,
         attachment_url, attachment_name, attachment_type, is_active)
      values (
        trim(coalesce(v_payload ->> 'title', '')),
        trim(coalesce(v_payload ->> 'message', '')),
        upper(trim(coalesce(v_payload ->> 'priority', 'INFO'))),
        upper(trim(coalesce(nullif(v_payload ->> 'target_branch', ''), 'ALL'))),
        upper(trim(coalesce(v_payload ->> 'posted_by', 'ADMIN'))),
        coalesce(v_payload ->> 'attachment_url', ''),
        coalesce(v_payload ->> 'attachment_name', ''),
        coalesce(v_payload ->> 'attachment_type', ''),
        coalesce((v_payload ->> 'is_active')::boolean, true)
      )
      returning id into v_out_id;
    else
      update public.pos_announcements set
        title = coalesce(v_payload ->> 'title', title),
        message = coalesce(v_payload ->> 'message', message),
        priority = coalesce(upper(trim(v_payload ->> 'priority')), priority),
        target_branch = coalesce(upper(trim(v_payload ->> 'target_branch')), target_branch),
        posted_by = coalesce(upper(trim(v_payload ->> 'posted_by')), posted_by),
        attachment_url = coalesce(v_payload ->> 'attachment_url', attachment_url),
        attachment_name = coalesce(v_payload ->> 'attachment_name', attachment_name),
        attachment_type = coalesce(v_payload ->> 'attachment_type', attachment_type),
        is_active = coalesce((v_payload ->> 'is_active')::boolean, is_active)
      where id = v_pk;

      get diagnostics v_count = row_count;
      if v_count = 0 then
        return jsonb_build_object('ok', false, 'error', 'Bulletin not found.');
      end if;
    end if;

  else -- pos_portal_links
    if v_pk = 0 and trim(coalesce(v_payload ->> 'slug', '')) <> '' then
      insert into public.pos_portal_links
        (slug, category, title, subtitle, url, min_role, sort_order, is_active)
      values (
        trim(v_payload ->> 'slug'),
        upper(trim(coalesce(v_payload ->> 'category', 'SOP'))),
        trim(coalesce(v_payload ->> 'title', '')),
        trim(coalesce(v_payload ->> 'subtitle', '')),
        trim(coalesce(v_payload ->> 'url', '')),
        upper(trim(coalesce(v_payload ->> 'min_role', 'STAFF'))),
        coalesce((v_payload ->> 'sort_order')::int, 50),
        coalesce((v_payload ->> 'is_active')::boolean, true)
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
        slug = coalesce(nullif(trim(v_payload ->> 'slug'), ''), slug),
        category = coalesce(upper(trim(v_payload ->> 'category')), category),
        title = coalesce(v_payload ->> 'title', title),
        subtitle = coalesce(v_payload ->> 'subtitle', subtitle),
        url = coalesce(v_payload ->> 'url', url),
        min_role = coalesce(upper(trim(v_payload ->> 'min_role')), min_role),
        sort_order = coalesce((v_payload ->> 'sort_order')::int, sort_order),
        is_active = coalesce((v_payload ->> 'is_active')::boolean, is_active)
      where id = v_pk;

      get diagnostics v_count = row_count;
      if v_count = 0 then
        return jsonb_build_object('ok', false, 'error', 'Portal link not found.');
      end if;
    end if;
  end if;

  return jsonb_build_object('ok', true, 'id', v_out_id);
end;
$$;

revoke all on function public.app_save_home_content(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.app_save_home_content(text, text, text, jsonb)
  to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Confirm
-- ---------------------------------------------------------------------------
select
  to_regprocedure('public.app_save_home_content(text, text, text, jsonb)') is not null
    as home_writer_installed,
  to_regprocedure('public.app_auth_has_module(jsonb, text)') is not null
    as module_helper_installed,
  (select count(*)
     from information_schema.role_routine_grants
    where routine_schema = 'public'
      and routine_name in ('app_auth_has_module')
      and grantee in ('anon', 'authenticated')) as leaked_helper_grants;

notify pgrst, 'reload schema';
