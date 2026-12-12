-- =============================================================================
-- 19 - DELEGATED ACCESS-TREE ADMINISTRATION
-- =============================================================================
-- RUN ORDER: after 14, 16, 17 and 18. Safe to re-run.
-- If 18 is re-run later, run 19 again afterwards.
--
-- WHY THIS EXISTS
--   18 made the access tree Owner-only. That protected the portal, but it also
--   meant an ADMIN/BOSS who was trusted with user administration could not
--   assign modules to anyone: their Staff PINs table loaded empty (a BOSS PIN
--   is not accepted by the ADMIN guard) and the tree editor was read-only.
--
-- WHAT IT CHANGES
--   1. Groups 1 & 3 stay Owner-only. The retired sys_owner_tables value is
--      never granted, never rendered and never unlocks those tables again.
--      Owner identity is still id = 1 or a name containing OWNER.
--   2. A delegated user administrator is:
--        - the Owner account, or
--        - an ADMIN or BOSS whose allowed_modules contains the explicit
--          "sys_master_setup" permission.
--      "ALL" alone does not delegate user administration.
--   3. Delegated administrators can list, create, edit and delete users in
--      their own branch (ALL = every branch), and can change normal module
--      permissions on other accounts. They cannot edit the Owner row, cannot
--      change their own permissions, and cannot grant sys_owner_tables.
--   4. Branch locking from 18 is unchanged. PIN-reset queue/approval remains
--      ADMIN-only.
--
-- The client (jct-shared.js / js/system-control-app.js) mirrors these rules.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Helpers: normalize stored modules + test the delegated permission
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

create or replace function public.app_has_master_setup(p_id int)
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
      and public.app_normalize_modules(u.allowed_modules) @> '["sys_master_setup"]'::jsonb
  );
$$;

revoke all on function public.app_has_master_setup(int) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. User-admin guard: ADMIN, Owner, or BOSS with explicit Master Setup
--    Token-aware, exactly like verify_admin_pin_internal.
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
    if (v_sess ->> 'role') = 'ADMIN'
       or public.app_is_owner_user(v_sess_id)
       or ((v_sess ->> 'role') = 'BOSS' and public.app_has_master_setup(v_sess_id)) then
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
      a.role::text = 'ADMIN'
      or public.app_is_owner_user(a.id)
      or (a.role::text = 'BOSS' and public.app_has_master_setup(a.id))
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
-- 3. Users list: owner row hidden; branch-locked administrators see their
--    branch only. Stored modules are normalized on the way out.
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
  v_caller_branch text;
begin
  select admin_id into v_caller_id
  from public.verify_user_admin_pin_internal(p_admin_pin);

  if v_caller_id is null then
    raise exception 'Unauthorized: Active ADMIN or Master Setup PIN required.';
  end if;

  select upper(coalesce(u.branch::text, 'ALL'))
    into v_caller_branch
  from public.pos_users u
  where u.id = v_caller_id;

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
  where public.app_is_owner_user(v_caller_id)
     or (
       not public.app_is_owner_user(u.id)
       and (
         v_caller_branch = 'ALL'
         or upper(coalesce(u.branch::text, '')) = v_caller_branch
       )
     )
  order by u.id asc;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Save user: delegated tree editing + branch lock + Owner guards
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
  v_admin_master boolean;
  v_clean_name text := upper(trim(coalesce(p_name, '')));
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_clean_role text := upper(trim(coalesce(nullif(p_role, ''), 'STAFF')));
  v_clean_branch text := upper(trim(coalesce(nullif(p_branch, ''), 'ALL')));
  v_mods jsonb := public.app_normalize_modules(p_allowed_modules);
  v_existing_mods jsonb := '[]'::jsonb;
  v_target_id int := coalesce(p_id, 0);
  v_new_hash text;
  v_row public.pos_users;
begin
  select admin_id into v_admin_id
  from public.verify_user_admin_pin_internal(p_admin_pin);

  if v_admin_id is null then
    raise exception 'Unauthorized: Active ADMIN or Master Setup PIN required.';
  end if;

  v_admin_owner := public.app_is_owner_user(v_admin_id);
  v_admin_master := public.app_has_master_setup(v_admin_id);

  select upper(coalesce(u.branch::text, 'ALL'))
    into v_admin_branch
  from public.pos_users u
  where u.id = v_admin_id;

  v_admin_branch := coalesce(v_admin_branch, 'ALL');

  if v_target_id > 0 then
    select public.app_normalize_modules(u.allowed_modules)
      into v_existing_mods
    from public.pos_users u
    where u.id = v_target_id;
    v_existing_mods := coalesce(v_existing_mods, '[]'::jsonb);
  end if;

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
  -- or move an account into it. ALL is the global/admin scope.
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

  -- The retired Owner-only category is never grantable by a non-Owner.
  if not v_admin_owner then
    v_mods := v_mods - 'sys_owner_tables';
  end if;

  -- Who may change the normal tree?
  --   Owner                          -> yes
  --   ADMIN/BOSS + explicit Master   -> yes, except their own account
  --   everyone else                  -> preserve the target, [] for a new one
  if not v_admin_owner then
    if not v_admin_master then
      if v_target_id > 0 then
        v_mods := v_existing_mods;
      else
        v_mods := '[]'::jsonb;
      end if;
    elsif v_target_id = v_admin_id then
      v_mods := v_existing_mods;
    end if;
  end if;

  -- Preserve a legacy Owner-only flag on an existing target when a non-Owner
  -- saves other fields. The flag is inert, but silently dropping it would
  -- rewrite a field the delegated editor never saw.
  if not v_admin_owner
     and v_target_id > 0
     and v_existing_mods @> '["sys_owner_tables"]'::jsonb then
    v_mods := (v_mods - 'sys_owner_tables') || '["sys_owner_tables"]'::jsonb;
  end if;

  if length(v_clean_name) < 2 then
    raise exception 'Staff / User Name is required.';
  end if;

  if v_clean_role not in ('STAFF', 'MANAGER', 'BOSS', 'ADMIN') then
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
-- 5. Delete user: Owner guard + branch lock (same delegated guard)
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
    raise exception 'Unauthorized: Active ADMIN or Master Setup PIN required.';
  end if;
  if v_admin_id = p_id then
    raise exception 'You cannot delete your own active Admin account.';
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
-- 6. Browser wrappers: accept the delegated guard for user administration
--    (PIN-reset wrappers stay ADMIN-only in 12_*.)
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
  if not exists (select 1 from public.verify_user_admin_pin_internal(p_admin_pin)) then
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN or Master Setup PIN required.');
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
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN or Master Setup PIN required.');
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
    return jsonb_build_object('ok', false, 'error', 'Unauthorized: Active ADMIN or Master Setup PIN required.');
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
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'app_has_master_setup') as master_setup_function,
  (select count(*)
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'verify_user_admin_pin_internal') as delegated_admin_guard,
  (select pg_get_functiondef(p.oid) like '%sys_owner_tables%'
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'app_is_owner_user') as permission_is_identity,
  has_function_privilege('anon', 'public.app_has_master_setup(int)', 'EXECUTE') as anon_can_check_master;

notify pgrst, 'reload schema';
