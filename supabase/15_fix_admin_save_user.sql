-- =============================================================================
-- FIX — admin_save_user could not save anything (enum/text type errors)
-- =============================================================================
-- SUPERSEDED BY 16_owner_protection.sql
--   16 contains this entire fix plus the Owner-account guards. Run 15 BEFORE
--   16, never after it: re-running 15 replaces admin_save_user with a version
--   that has no Owner guard and would undo part of 16.
--
-- RUN ORDER: any time after 11. Safe to re-run.
--
-- SYMPTOMS (one per column, Postgres reports the first offender)
--     Save failed: column "role" is of type pos_role_enum but expression is
--     of type text
--     Save failed: column "branch" is of type pos_branch_enum but expression
--     is of type text
--
-- CAUSE
--   11_phase1_security_hardening.sql assigns local `text` variables straight
--   into public.pos_users.role and .branch. On this database both columns are
--   legacy enum types (pos_role_enum, pos_branch_enum), and Postgres never
--   casts text to an enum implicitly, so every INSERT/UPDATE raises 42804 at
--   runtime. The validations above them pass, which is why the error only
--   appears once the row is written.
--
--   01_seed_users_and_rpcs.sql casts `role` but creates `branch` as text, so a
--   brand-new database has a text branch column. The fix therefore must not
--   hard-code either type.
--
-- FIX
--   Build the row with jsonb_populate_record(null::public.pos_users, ...).
--   That runs each value through the column's own input function, so 'BOSS'
--   becomes a pos_role_enum here and stays text on a fresh install. One body
--   works on both schemas. Signature and role allow-list are unchanged, so
--   admin_save_user_v2 and the existing client calls keep working.
-- =============================================================================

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
  v_clean_name text := upper(trim(coalesce(p_name, '')));
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_clean_role text := upper(trim(coalesce(nullif(p_role, ''), 'STAFF')));
  v_clean_branch text := upper(trim(coalesce(nullif(p_branch, ''), 'ALL')));
  v_mods jsonb := coalesce(p_allowed_modules, '["ALL"]'::jsonb);
  v_target_id int := coalesce(p_id, 0);
  v_new_hash text;
  v_row public.pos_users;
begin
  if not exists (select 1 from public.verify_admin_pin_internal(p_admin_pin)) then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  if length(v_clean_name) < 2 then
    raise exception 'Staff / User Name is required.';
  end if;

  if v_clean_role not in ('STAFF', 'MANAGER', 'BOSS', 'ADMIN') then
    raise exception 'Invalid role "%".', v_clean_role;
  end if;

  -- The cast that was missing: run role + branch through the column types.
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
-- Verify: the body no longer assigns raw text to role/branch.
-- ---------------------------------------------------------------------------
select
  p.proname,
  pg_get_function_identity_arguments(p.oid) as args,
  (pg_get_functiondef(p.oid) like '%jsonb_populate_record(null::public.pos_users%') as builds_typed_row
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'admin_save_user';

-- Make the recreated function visible to PostgREST immediately.
notify pgrst, 'reload schema';
