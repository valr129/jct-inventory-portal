-- =============================================================================
-- 16 - OWNER ACCOUNT PROTECTION (hide + lock the primary Owner row)
-- =============================================================================
-- RUN ORDER: after 11 and 12. Safe to run whether or not 14 / 15 were applied:
--   * works with the Phase 1 (PIN-only) and Phase 3a (token-aware) guards;
--   * contains the enum fix from 15, so running 16 alone also repairs saves.
-- Safe to re-run.
--
-- IMPORTANT: if 18_system_control_scope.sql has already been applied, re-run
-- 18 after re-running this file. 16 replaces admin_list_users/admin_save_user
-- with its owner-only versions, and 18 adds the branch-scoped rules on top.
--
-- WHAT IT DOES
--   1. admin_list_users hides every Owner-flagged row from non-Owner Admins.
--   2. admin_save_user refuses to edit an Owner row, or to create/promote a
--      new Owner (name containing OWNER), unless the caller is the Owner.
--   3. admin_delete_user refuses to delete an Owner row unless the caller is
--      the Owner.
--   4. admin_resolve_pin_reset_request refuses to reset the Owner PIN unless
--      the caller is the Owner - otherwise any ADMIN could take over by
--      approving a reset request against the Owner account.
--   5. admin_list_pin_reset_requests hides requests already matched to the
--      Owner from non-Owner Admins, matching the hidden row in the picker.
--
-- OWNER RULE (identical to isOwnerAccount() in jct-shared.js)
--   id = 1, OR name contains the word OWNER. The ALL module and the
--   "sys_owner_tables" permission do NOT make an account the Owner; they are
--   access grants, not identity. (18_system_control_scope.sql adds the
--   branch-scoped user-admin rules on top of this file.)
--
-- The Owner can still manage their own row normally (change name, PIN,
-- branch, access tree). Only other Admin accounts are blocked.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Shared Owner test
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
-- 2. Users list: Owner row is invisible to every other Admin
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
begin
  select admin_id into v_caller_id
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_caller_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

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
     or not public.app_is_owner_user(u.id)
  order by u.id asc;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Save user: Owner row is read-only for non-Owners; Owner cannot be
--    created or granted by a non-Owner. Includes the 15 enum fix.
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
-- 4. Delete user: only the Owner may delete an Owner row
-- ---------------------------------------------------------------------------
create or replace function public.admin_delete_user(p_admin_pin text, p_id int)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_admin_id int;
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

  delete from public.pos_users where id = p_id;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. PIN reset requests: hide Owner-matched requests from non-Owners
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
  v_filter text := upper(trim(coalesce(nullif(p_status, ''), 'PENDING')));
begin
  select admin_id into v_caller_id
  from public.verify_admin_pin_internal(p_admin_pin);

  if v_caller_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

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
      or r.matched_user_id is null
      or not public.app_is_owner_user(r.matched_user_id)
    )
  order by r.created_at desc
  limit 100;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Approving a reset request: non-Owners cannot reset the Owner PIN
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
  p.proname,
  pg_get_function_identity_arguments(p.oid) as args,
  (pg_get_functiondef(p.oid) like '%app_is_owner_user%') as enforces_owner
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'admin_list_users',
    'admin_save_user',
    'admin_delete_user',
    'admin_list_pin_reset_requests',
    'admin_resolve_pin_reset_request'
  )
order by p.proname;

notify pgrst, 'reload schema';
