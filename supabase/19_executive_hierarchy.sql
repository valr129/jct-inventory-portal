-- =============================================================================
-- 19 - EXECUTIVE HIERARCHY (Owner > EXECUTIVE > ADMIN > MANAGER > STAFF)
-- =============================================================================
-- RUN ORDER: after 14, 16, 17 and 18. Safe to re-run.
-- If 18 is re-run later, run 19 again afterwards.
--
-- WHY THIS EXISTS
--   The portal used to treat ADMIN as the top operational role and BOSS as a
--   second admin role. That allowed a delegated ADMIN to open System Control,
--   edit access trees and see accounts above their level. The new hierarchy is
--   strict: the Owner rules everything, EXECUTIVE is the only other account
--   that can open System Control, and ADMIN/MANAGER/STAFF only use the modules
--   granted in their access tree.
--
-- WHAT IT CHANGES
--   1. The pos_role_enum value BOSS is renamed to EXECUTIVE. Existing rows keep
--      their identity; old cached sessions resolve the new label live.
--   2. Owner identity is still id = 1 or a name containing the word OWNER. The
--      Owner is above the role hierarchy and is hidden from every other
--      account, including EXECUTIVE.
--   3. EXECUTIVE can view/add/edit every table, user and access tree, but can
--      never see or edit the Owner account row.
--   4. ADMIN can still run the operational admin tools (live monitor, PIN-reset
--      queue, bulletins), but cannot open System Control and cannot call the
--      user save/delete RPCs. ADMIN/MANAGER/STAFF modules come only from their
--      allowed_modules tree.
--   5. sys_owner_tables, sys_master_setup and sys_admin are retired. Leftover
--      values are stripped and can never grant access again.
--   6. Account listing is hierarchy-filtered: the Owner sees everyone,
--      EXECUTIVE sees everyone except the Owner, ADMIN sees ADMIN/MANAGER/STAFF
--      in its branch, and no non-Owner ever sees the Owner row.
--   7. The Home PIN-reset queue follows the same hierarchy: an ADMIN cannot
--      see or reset an ADMIN/EXECUTIVE PIN, and an EXECUTIVE cannot reset the
--      Owner PIN. Branch scoping is unchanged.
--
-- The client (jct-shared.js / js/system-control-app.js) mirrors these rules.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Rename the enum label. Existing rows and indexes are updated in place.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1
    from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public'
      and t.typname = 'pos_role_enum'
      and e.enumlabel = 'BOSS'
  ) then
    alter type public.pos_role_enum rename value 'BOSS' to 'EXECUTIVE';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Tidy seeded / stored data after the rename
-- ---------------------------------------------------------------------------
update public.pos_users
set name = 'EXECUTIVE'
where name = 'BOSS / EXECUTIVE'
  and role::text = 'EXECUTIVE';

-- Retired permission keys are inert and are removed from every stored tree.
update public.pos_users
set allowed_modules = allowed_modules - 'sys_owner_tables' - 'sys_master_setup' - 'sys_admin'
where jsonb_typeof(allowed_modules) = 'array'
  and (
    allowed_modules ? 'sys_owner_tables'
    or allowed_modules ? 'sys_master_setup'
    or allowed_modules ? 'sys_admin'
  );

-- ---------------------------------------------------------------------------
-- 3. Shared helpers
-- ---------------------------------------------------------------------------
create or replace function public.app_normalize_modules(p_modules jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v jsonb := p_modules;
begin
  if v is null then
    return '[]'::jsonb;
  end if;

  -- Some older rows stored the array as a JSON string. Accept both shapes.
  if jsonb_typeof(v) = 'string' then
    begin
      v := (v #>> '{}')::jsonb;
    exception when others then
      return '[]'::jsonb;
    end;
  end if;

  if jsonb_typeof(v) <> 'array' then
    return '[]'::jsonb;
  end if;

  return v;
end;
$$;

revoke all on function public.app_normalize_modules(jsonb) from public, anon, authenticated;

-- Numeric rank used for account visibility. The Owner is handled separately by
-- app_is_owner_user() and is always rank 5.
create or replace function public.app_role_rank(p_role text)
returns int
language sql
immutable
set search_path = public
as $$
  select case upper(trim(coalesce(p_role, 'STAFF')))
    when 'EXECUTIVE' then 4
    when 'BOSS'      then 4   -- legacy sessions/rows during the rename
    when 'ADMIN'     then 3
    when 'MANAGER'   then 2
    else 1
  end;
$$;

revoke all on function public.app_role_rank(text) from public, anon, authenticated;

create or replace function public.app_is_executive_user(p_id int)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.pos_users u
    where u.id = p_id
      and u.role::text = 'EXECUTIVE'
  );
$$;

revoke all on function public.app_is_executive_user(int) from public, anon, authenticated;

-- Kept for backwards compatibility with an older deployment, but no longer a
-- grant path. System Control is role-based now.
create or replace function public.app_has_master_setup(p_id int)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select false;
$$;

revoke all on function public.app_has_master_setup(int) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. ADMIN guard: token-aware. ADMIN + EXECUTIVE (Owner is an ADMIN account).
--    This guard covers operational admin tools: PIN-reset queue, config rows,
--    bulletins and access logs. It never opens the user save/delete RPCs.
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
  v_sess jsonb;
begin
  if length(v_clean) = 64 and v_clean ~ '^[0-9a-fA-F]{64}$' then
    v_sess := public.app_session_user(v_clean);
    if v_sess is not null
       and (v_sess ->> 'role') in ('ADMIN', 'EXECUTIVE') then
      return query select (v_sess ->> 'user_id')::int, v_sess ->> 'name';
    end if;
    return;
  end if;

  perform public.pin_guard_assert(v_key);

  if v_clean !~ '^[0-9]{4,8}$' then
    perform public.pin_guard_fail(v_key);
    return;
  end if;

  select a.id, a.name::text as name
    into v_user
  from public.pos_users a
  where a.is_active = true
    and a.role::text in ('ADMIN', 'EXECUTIVE')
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

revoke all on function public.verify_admin_pin_internal(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. ADMIN-or-EXECUTIVE guard (announcements / access logs). The function name
--    is kept so older SQL and client calls keep working.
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
  v_sess jsonb;
begin
  if length(v_clean) = 64 and v_clean ~ '^[0-9a-fA-F]{64}$' then
    v_sess := public.app_session_user(v_clean);
    if v_sess is not null
       and (v_sess ->> 'role') in ('ADMIN', 'EXECUTIVE') then
      return query select (v_sess ->> 'user_id')::int, v_sess ->> 'name', v_sess ->> 'role';
    end if;
    return;
  end if;

  perform public.pin_guard_assert(v_key);

  if v_clean !~ '^[0-9]{4,8}$' then
    perform public.pin_guard_fail(v_key);
    return;
  end if;

  select a.id, a.name::text as name, a.role::text as role
    into v_user
  from public.pos_users a
  where a.is_active = true
    and a.role::text in ('ADMIN', 'EXECUTIVE')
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

revoke all on function public.verify_admin_or_boss_pin_internal(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Write-guard helper used by admin_restore_rows / list_access_logs.
--    p_allow_boss = true -> ADMIN + EXECUTIVE (access logs)
--    p_allow_boss = false -> ADMIN only (Owner-sensitive database restore)
-- ---------------------------------------------------------------------------
create or replace function public.app_assert_admin(p_pin text, p_allow_boss boolean default false)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.pin_check_scoped(
    p_pin,
    '|admin',
    case
      when coalesce(p_allow_boss, false) then array['ADMIN', 'EXECUTIVE']
      else array['ADMIN']
    end
  );
$$;

revoke all on function public.app_assert_admin(text, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. User-administration guard: Owner and EXECUTIVE only.
--    ADMIN/MANAGER/STAFF can never save or delete users, even with ALL or a
--    retired sys_master_setup/sys_admin value in their tree.
-- ---------------------------------------------------------------------------
create or replace function public.verify_user_admin_pin_internal(p_pin text)
returns table (admin_id int, admin_name text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_pin, ''));
  v_key text := public.get_request_client_key() || '|useradmin';
  v_user record;
  v_sess jsonb;
  v_sess_id int;
begin
  -- --- session token -------------------------------------------------------
  if length(v_clean) = 64 and v_clean ~ '^[0-9a-fA-F]{64}$' then
    v_sess := public.app_session_user(v_clean);
    if v_sess is null then
      return;
    end if;

    v_sess_id := (v_sess ->> 'user_id')::int;
    if public.app_is_owner_user(v_sess_id)
       or (v_sess ->> 'role') = 'EXECUTIVE' then
      return query select v_sess_id, v_sess ->> 'name';
    end if;
    return;
  end if;

  -- --- numeric PIN (legacy / first sign-in) --------------------------------
  perform public.pin_guard_assert(v_key);

  if v_clean !~ '^[0-9]{4,8}$' then
    perform public.pin_guard_fail(v_key);
    return;
  end if;

  select a.id, a.name::text as name
    into v_user
  from public.pos_users a
  where a.is_active = true
    and (
      a.role::text = 'EXECUTIVE'
      or public.app_is_owner_user(a.id)
    )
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

revoke all on function public.verify_user_admin_pin_internal(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Users list: hierarchy-filtered + branch-scoped.
--    - Owner          -> every account
--    - EXECUTIVE      -> every account except the Owner
--    - ADMIN          -> ADMIN/MANAGER/STAFF only, own branch unless ALL
--    - lower roles    -> denied by the guard
-- ---------------------------------------------------------------------------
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
declare
  v_caller_id int;
  v_caller_role text;
  v_caller_branch text;
  v_caller_owner boolean;
begin
  select admin_id into v_caller_id
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_caller_id is null then
    raise exception 'Unauthorized: Active ADMIN or EXECUTIVE PIN required.';
  end if;

  v_caller_owner := public.app_is_owner_user(v_caller_id);

  select
    upper(coalesce(u.role::text, 'STAFF')),
    upper(coalesce(u.branch::text, 'ALL'))
    into v_caller_role, v_caller_branch
  from public.pos_users u
  where u.id = v_caller_id;

  v_caller_role := coalesce(v_caller_role, 'STAFF');
  v_caller_branch := coalesce(v_caller_branch, 'ALL');

  return query
  select
    u.id,
    u.name::text,
    (coalesce(u.pin_hash, '') <> '') as has_pin,
    u.role::text,
    u.branch::text,
    public.app_normalize_modules(u.allowed_modules),
    u.is_active,
    u.created_at
  from public.pos_users u
  where
    case
      when v_caller_owner then true
      when v_caller_role = 'EXECUTIVE' then
        not public.app_is_owner_user(u.id)
        and (
          v_caller_branch = 'ALL'
          or upper(coalesce(u.branch::text, '')) = v_caller_branch
        )
      else
        not public.app_is_owner_user(u.id)
        and public.app_role_rank(u.role::text) <= public.app_role_rank(v_caller_role)
        and (
          v_caller_branch = 'ALL'
          or upper(coalesce(u.branch::text, '')) = v_caller_branch
        )
    end
  order by u.id asc;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Save user: Owner and EXECUTIVE only. Owner rows are untouchable by an
--    EXECUTIVE, and nobody else may create an OWNER-named account.
-- ---------------------------------------------------------------------------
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
  v_admin_id int;
  v_admin_branch text;
  v_admin_owner boolean;
  v_clean_name text := upper(trim(coalesce(p_name, '')));
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_clean_role text := upper(trim(coalesce(nullif(p_role, ''), 'STAFF')));
  v_clean_branch text := upper(trim(coalesce(nullif(p_branch, ''), 'ALL')));
  v_mods jsonb := public.app_normalize_modules(p_allowed_modules);
  v_target_id int := coalesce(p_id, 0);
  v_new_hash text;
  v_row public.pos_users;
begin
  select admin_id into v_admin_id
  from public.verify_user_admin_pin_internal(p_admin_pin);

  if v_admin_id is null then
    raise exception 'Unauthorized: Active OWNER or EXECUTIVE PIN required.';
  end if;

  v_admin_owner := public.app_is_owner_user(v_admin_id);

  select upper(coalesce(u.branch::text, 'ALL'))
    into v_admin_branch
  from public.pos_users u
  where u.id = v_admin_id;

  v_admin_branch := coalesce(v_admin_branch, 'ALL');

  -- Only the Owner may touch an existing Owner row.
  if v_target_id > 0
     and public.app_is_owner_user(v_target_id)
     and not v_admin_owner then
    raise exception 'The Owner account can only be managed by the Owner login.';
  end if;

  -- Only the Owner may name an account OWNER.
  if not v_admin_owner
     and v_clean_name ~* '(^|[^A-Za-z0-9_])OWNER([^A-Za-z0-9_]|$)' then
    raise exception 'Only the Owner can create or rename an OWNER account.';
  end if;

  -- Branch lock: a branch-specific administrator cannot manage another branch
  -- or move an account into it. ALL is the global scope.
  if not v_admin_owner
     and v_admin_branch <> 'ALL' then
    if v_clean_branch <> v_admin_branch then
      raise exception 'You can only assign accounts to your own branch (%).', v_admin_branch;
    end if;
    if v_target_id > 0 and exists (
      select 1
      from public.pos_users u
      where u.id = v_target_id
        and upper(coalesce(u.branch::text, '')) <> v_admin_branch
    ) then
      raise exception 'That account belongs to another branch.';
    end if;
  end if;

  -- Retired System Control keys are never stored again.
  v_mods := v_mods - 'sys_owner_tables' - 'sys_master_setup' - 'sys_admin';

  if length(v_clean_name) < 2 then
    raise exception 'Staff / User Name is required.';
  end if;

  -- Accept the old label from a stale cached page exactly once.
  if v_clean_role = 'BOSS' then
    v_clean_role := 'EXECUTIVE';
  end if;

  if v_clean_role not in ('STAFF', 'MANAGER', 'ADMIN', 'EXECUTIVE') then
    raise exception 'Invalid role "%".', v_clean_role;
  end if;

  -- Run role + branch through the column types (enum on the live database,
  -- text on a fresh install from 01_seed_users_and_rpcs.sql).
  begin
    v_row := jsonb_populate_record(null::public.pos_users, jsonb_build_object(
      'name', v_clean_name,
      'role', v_clean_role,
      'branch', v_clean_branch,
      'is_active', coalesce(p_is_active, true),
      'allowed_modules', v_mods
    ));
  exception when invalid_text_representation then
    raise exception 'Branch "%" is not a branch this portal knows about. Pick one from the Assigned Branch list.', v_clean_branch;
  end;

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
    v_row.pin_hash := v_new_hash;
    v_row.pin := 'PENDING_HASH';

    insert into public.pos_users (name, pin, pin_hash, role, branch, is_active, allowed_modules)
    values (v_row.name, v_row.pin, v_row.pin_hash, v_row.role, v_row.branch, v_row.is_active, v_row.allowed_modules)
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
      name = v_row.name,
      pin = 'HASHED_' || v_target_id::text,
      pin_hash = v_new_hash,
      role = v_row.role,
      branch = v_row.branch,
      is_active = v_row.is_active,
      allowed_modules = v_row.allowed_modules
    where id = v_target_id;
  else
    update public.pos_users
    set
      name = v_row.name,
      role = v_row.role,
      branch = v_row.branch,
      is_active = v_row.is_active,
      allowed_modules = v_row.allowed_modules
    where id = v_target_id;
  end if;

  return v_target_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Delete user: Owner and EXECUTIVE only. The Owner row is protected.
-- ---------------------------------------------------------------------------
create or replace function public.admin_delete_user(p_admin_pin text, p_id int)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin_id int;
  v_admin_branch text;
begin
  select admin_id into v_admin_id
  from public.verify_user_admin_pin_internal(p_admin_pin);

  if v_admin_id is null then
    raise exception 'Unauthorized: Active OWNER or EXECUTIVE PIN required.';
  end if;
  if v_admin_id = p_id then
    raise exception 'You cannot delete your own active account.';
  end if;
  if public.app_is_owner_user(p_id)
     and not public.app_is_owner_user(v_admin_id) then
    raise exception 'The Owner account can only be deleted by the Owner login.';
  end if;

  select upper(coalesce(u.branch::text, 'ALL'))
    into v_admin_branch
  from public.pos_users u
  where u.id = v_admin_id;

  v_admin_branch := coalesce(v_admin_branch, 'ALL');

  if not public.app_is_owner_user(v_admin_id)
     and v_admin_branch <> 'ALL'
     and exists (
       select 1
       from public.pos_users u
       where u.id = p_id
         and upper(coalesce(u.branch::text, '')) <> v_admin_branch
     ) then
    raise exception 'That account belongs to another branch.';
  end if;

  delete from public.pos_users where id = p_id;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. PIN reset queue: branch-scoped and hierarchy-filtered. An ADMIN can
--     only see and reset accounts below ADMIN. EXECUTIVE sees every request
--     except the Owner's, matching the rest of the hierarchy.
-- ---------------------------------------------------------------------------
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
  v_caller_id int;
  v_caller_role text;
  v_caller_branch text;
  v_filter text := upper(trim(coalesce(nullif(p_status, ''), 'PENDING')));
begin
  select admin_id into v_caller_id
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_caller_id is null then
    raise exception 'Unauthorized: Active ADMIN or EXECUTIVE PIN required.';
  end if;

  select
    upper(coalesce(u.role::text, 'STAFF')),
    upper(coalesce(u.branch::text, 'ALL'))
    into v_caller_role, v_caller_branch
  from public.pos_users u
  where u.id = v_caller_id;

  v_caller_role := coalesce(v_caller_role, 'STAFF');
  v_caller_branch := coalesce(v_caller_branch, 'ALL');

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
    and (
      public.app_is_owner_user(v_caller_id)
      or v_caller_branch = 'ALL'
      or upper(coalesce(r.branch::text, '')) = v_caller_branch
    )
    and (
      public.app_is_owner_user(v_caller_id)
      or r.matched_user_id is null
      or not public.app_is_owner_user(r.matched_user_id)
    )
    and (
      public.app_is_owner_user(v_caller_id)
      or public.app_role_rank(v_caller_role) >= 4
      or r.matched_user_id is null
      or public.app_role_rank(u.role::text) < public.app_role_rank(v_caller_role)
    )
  order by r.created_at desc
  limit 100;
end;
$$;

-- ---------------------------------------------------------------------------
-- 12. PIN reset approval: Owner guard, branch lock and rank lock.
-- ---------------------------------------------------------------------------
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
  v_admin_role text;
  v_admin_branch text;
  v_req public.pin_reset_requests%rowtype;
  v_action text := upper(trim(coalesce(p_action, '')));
  v_clean_pin text := trim(coalesce(p_new_pin, ''));
  v_remarks text := trim(coalesce(p_remarks, ''));
  v_user_id int;
  v_target_name text;
  v_target_role text;
  v_target_branch text;
begin
  select admin_id, admin_name into v_admin_id, v_admin_name
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_admin_id is null then
    raise exception 'Unauthorized: Active ADMIN or EXECUTIVE PIN required.';
  end if;

  select
    upper(coalesce(u.role::text, 'ADMIN')),
    upper(coalesce(u.branch::text, 'ALL'))
    into v_admin_role, v_admin_branch
  from public.pos_users u
  where u.id = v_admin_id;

  v_admin_role := coalesce(v_admin_role, 'ADMIN');
  v_admin_branch := coalesce(v_admin_branch, 'ALL');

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

  -- A branch-locked admin cannot act on another branch's request.
  if not public.app_is_owner_user(v_admin_id)
     and v_admin_branch <> 'ALL'
     and upper(coalesce(v_req.branch::text, '')) <> v_admin_branch then
    raise exception 'That PIN reset request belongs to another branch.';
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

    select u.name::text, upper(coalesce(u.role::text, 'STAFF')), u.branch::text
      into v_target_name, v_target_role, v_target_branch
    from public.pos_users u
    where u.id = v_user_id;

    if v_target_name is null then
      raise exception 'Selected staff account was not found in pos_users.';
    end if;

    -- The takeover path: a lower Admin approving a reset for the Owner.
    if public.app_is_owner_user(v_user_id)
       and not public.app_is_owner_user(v_admin_id) then
      raise exception 'The Owner PIN can only be reset by the Owner login.';
    end if;

    -- An ADMIN cannot reset an ADMIN or EXECUTIVE PIN. Only the Owner and
    -- EXECUTIVE can reach accounts at or above ADMIN rank.
    if not public.app_is_owner_user(v_admin_id)
       and public.app_role_rank(v_admin_role) < 4
       and public.app_role_rank(v_target_role) >= public.app_role_rank(v_admin_role) then
      raise exception 'You can only reset PINs for accounts below your role.';
    end if;

    -- A branch-locked admin cannot reset another branch's user.
    if not public.app_is_owner_user(v_admin_id)
       and v_admin_branch <> 'ALL'
       and upper(coalesce(v_target_branch, '')) <> v_admin_branch then
      raise exception 'You can only reset PINs for your assigned branch.';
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

-- ---------------------------------------------------------------------------
-- 13. Browser wrappers (the only admin path reachable from the browser)
-- ---------------------------------------------------------------------------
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
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN or EXECUTIVE PIN required.');
  end if;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
    into v_users
  from public.admin_list_users(p_admin_pin) x;

  return jsonb_build_object('ok', true, 'users', v_users);
end;
$$;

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
  if not exists (select 1 from public.verify_user_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active OWNER or EXECUTIVE PIN required.');
  end if;

  v_id := public.admin_save_user(
    p_admin_pin, p_id, p_name, p_pin, p_role, p_branch, p_is_active, p_allowed_modules
  );

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function public.admin_delete_user_v2(p_admin_pin text, p_id int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted boolean;
begin
  if not exists (select 1 from public.verify_user_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active OWNER or EXECUTIVE PIN required.');
  end if;

  v_deleted := public.admin_delete_user(p_admin_pin, p_id);
  return jsonb_build_object('ok', true, 'deleted', coalesce(v_deleted, false));
end;
$$;

grant execute on function public.admin_list_users_v2(text) to anon, authenticated;
grant execute on function public.admin_save_user_v2(text, int, text, text, text, text, boolean, jsonb) to anon, authenticated;
grant execute on function public.admin_delete_user_v2(text, int) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Verify
-- ---------------------------------------------------------------------------
select
  (select count(*)
     from pg_enum e
     join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public'
      and t.typname = 'pos_role_enum'
      and e.enumlabel = 'EXECUTIVE') as executive_enum_label,
  (select count(*)
     from pg_enum e
     join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public'
      and t.typname = 'pos_role_enum'
      and e.enumlabel = 'BOSS') as legacy_boss_label,
  (select count(*)
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'verify_user_admin_pin_internal') as user_admin_guard,
  (select count(*)
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'app_role_rank') as role_rank_helper,
  (select count(*)
     from public.pos_users u
    where jsonb_typeof(u.allowed_modules) = 'array'
      and (
        u.allowed_modules ? 'sys_owner_tables'
        or u.allowed_modules ? 'sys_master_setup'
        or u.allowed_modules ? 'sys_admin'
      )) as retired_module_rows;

notify pgrst, 'reload schema';
