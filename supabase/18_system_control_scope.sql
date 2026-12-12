-- =============================================================================
-- 18 - SYSTEM CONTROL SCOPE FIX (owner identity + branch-scoped user admin)
-- =============================================================================
-- RUN ORDER: after 14 and 16. Safe to re-run.
-- NOTE: 19_delegated_access_tree.sql supersedes the user-administration
-- functions below. If you re-run 18, re-run 19 afterwards.
--
-- WHY THIS EXISTS
--   An earlier build of 16 treated allowed_modules containing "sys_owner_tables"
--   as Owner. That meant any ADMIN who was granted the System Control owner-only
--   category was also treated as the Owner: they could see the Owner row, edit
--   it, and pass the Owner-only guards. The client had the same rule, so the
--   account saw all 18 System Control tables instead of only the categories
--   granted.
--
-- WHAT IT CHANGES
--   1. Owner identity is the account itself only:
--        id = 1, OR the name contains the word OWNER.
--      "sys_owner_tables" is now a normal permission. It shows System Control
--      Groups 1 & 3, but it does not grant Owner powers, branch bypass, backup,
--      or access to the Owner row.
--   2. A branch-locked ADMIN can only list, create, edit, delete, or reset
--      users in their own branch. A branch value of ALL remains global.
--   3. Only the Owner can change a user's access tree. Non-Owner admins keep
--      the target's current allowed_modules; a new account they create starts
--      with no module access until the Owner grants it.
--
-- The client (jct-shared.js / js/system-control-app.js) enforces the same
-- rules. This file is the server-side boundary.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Owner test: identity only, never a permission checkbox
-- ---------------------------------------------------------------------------
create or replace function public.app_is_owner_user(p_id int)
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
      and (
        u.id = 1
        or u.name::text ~* '(^|[^A-Za-z0-9_])OWNER([^A-Za-z0-9_]|$)'
      )
  );
$$;

revoke all on function public.app_is_owner_user(int) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Users list: owner row hidden; branch-locked admins see their branch only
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
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_caller_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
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
    coalesce(u.allowed_modules, '["ALL"]'::jsonb),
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
-- 3. Save user: owner guards + branch lock + only Owner edits permissions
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
  v_clean_name text := upper(trim(coalesce(p_name, '')));
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_clean_role text := upper(trim(coalesce(nullif(p_role, ''), 'STAFF')));
  v_clean_branch text := upper(trim(coalesce(nullif(p_branch, ''), 'ALL')));
  v_mods jsonb := coalesce(p_allowed_modules, '["ALL"]'::jsonb);
  v_target_id int := coalesce(p_id, 0);
  v_new_hash text;
  v_row public.pos_users;
begin
  select admin_id into v_admin_id
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_admin_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  select upper(coalesce(u.branch::text, 'ALL'))
    into v_admin_branch
  from public.pos_users u
  where u.id = v_admin_id;

  v_admin_branch := coalesce(v_admin_branch, 'ALL');

  -- Only the Owner may touch an existing Owner row.
  if v_target_id > 0
     and public.app_is_owner_user(v_target_id)
     and not public.app_is_owner_user(v_admin_id) then
    raise exception 'The Owner account can only be managed by the Owner login.';
  end if;

  -- Only the Owner may name an account OWNER or grant Owner-level access.
  if not public.app_is_owner_user(v_admin_id) then
    if v_clean_name ~* '(^|[^A-Za-z0-9_])OWNER([^A-Za-z0-9_]|$)' then
      raise exception 'Only the Owner can create or rename an OWNER account.';
    end if;
    if v_mods @> '["sys_owner_tables"]'::jsonb then
      raise exception 'Only the Owner can grant Owner-level access.';
    end if;
  end if;

  -- Branch lock: a branch-specific ADMIN cannot manage another branch or move
  -- an account into it. ALL is the global/admin scope.
  if not public.app_is_owner_user(v_admin_id)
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

  -- Permissions are Owner-managed. Non-Owners preserve the target's current
  -- tree; a newly created account starts with no module access.
  if not public.app_is_owner_user(v_admin_id) then
    if v_target_id > 0 then
      select coalesce(u.allowed_modules, '["ALL"]'::jsonb)
        into v_mods
      from public.pos_users u
      where u.id = v_target_id;
      if v_mods is null then
        v_mods := '[]'::jsonb;
      end if;
    else
      v_mods := '[]'::jsonb;
    end if;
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
-- 4. Delete user: Owner guard + branch lock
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
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_admin_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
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
-- 5. PIN reset queue: branch-locked admins see their branch's requests only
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
  v_caller_branch text;
  v_filter text := upper(trim(coalesce(nullif(p_status, ''), 'PENDING')));
begin
  select admin_id into v_caller_id
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_caller_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  select upper(coalesce(u.branch::text, 'ALL'))
    into v_caller_branch
  from public.pos_users u
  where u.id = v_caller_id;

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
  order by r.created_at desc
  limit 100;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. PIN reset approval: Owner guard + branch lock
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
  v_admin_branch text;
  v_req public.pin_reset_requests%rowtype;
  v_action text := upper(trim(coalesce(p_action, '')));
  v_clean_pin text := trim(coalesce(p_new_pin, ''));
  v_remarks text := trim(coalesce(p_remarks, ''));
  v_user_id int;
  v_target_name text;
  v_target_branch text;
begin
  select admin_id, admin_name into v_admin_id, v_admin_name
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_admin_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  select upper(coalesce(u.branch::text, 'ALL'))
    into v_admin_branch
  from public.pos_users u
  where u.id = v_admin_id;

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

    select u.name::text, u.branch::text
      into v_target_name, v_target_branch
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
-- Verify
-- ---------------------------------------------------------------------------
select
  (select count(*)
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'app_is_owner_user') as owner_function,
  has_function_privilege('anon', 'public.app_is_owner_user(int)', 'EXECUTE') as anon_can_check_owner,
  (select pg_get_functiondef(p.oid) like '%sys_owner_tables%'
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'app_is_owner_user') as permission_is_identity;

notify pgrst, 'reload schema';
