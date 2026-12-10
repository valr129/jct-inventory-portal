-- =============================================================================
-- FIX — admin_save_user could not save anything (enum/text type error)
-- =============================================================================
-- RUN ORDER: any time after 11. Safe to re-run.
--
-- SYMPTOM
--   System Control -> save a user (add, edit, or change a PIN) fails with:
--     Save failed: column "role" is of type pos_role_enum but expression is of
--     type text
--
-- CAUSE
--   11_phase1_security_hardening.sql assigns the local `v_clean_role text`
--   straight into public.pos_users.role, which is a pos_role_enum. Postgres
--   does not cast text to an enum implicitly, so every INSERT and UPDATE in
--   that function raises 42804 at runtime. The role validation above it passes,
--   which is why the error only appears once the row is written.
--
--   01_seed_users_and_rpcs.sql does this correctly (`v.role::public.pos_role_enum`),
--   so a fresh database seeds fine and the bug only shows when saving from the
--   portal.
--
-- FIX
--   Validate the text, then cast once into a typed variable and use that for
--   every write. Signature and role allow-list are unchanged, so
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
  v_role public.pos_role_enum;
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

  -- The one line that was missing: text -> pos_role_enum.
  v_role := v_clean_role::public.pos_role_enum;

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

    insert into public.pos_users (name, pin, pin_hash, role, branch, is_active, allowed_modules)
    values (v_clean_name, 'PENDING_HASH', v_new_hash, v_role, v_clean_branch, coalesce(p_is_active, true), v_mods)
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
      name = v_clean_name,
      pin = 'HASHED_' || v_target_id::text,
      pin_hash = v_new_hash,
      role = v_role,
      branch = v_clean_branch,
      is_active = coalesce(p_is_active, true),
      allowed_modules = v_mods
    where id = v_target_id;
  else
    update public.pos_users
    set
      name = v_clean_name,
      role = v_role,
      branch = v_clean_branch,
      is_active = coalesce(p_is_active, true),
      allowed_modules = v_mods
    where id = v_target_id;
  end if;

  return v_target_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Verify: every write in this function now goes through a pos_role_enum value.
-- ---------------------------------------------------------------------------
select
  p.proname,
  pg_get_function_identity_arguments(p.oid) as args,
  (pg_get_functiondef(p.oid) like '%v_role := v_clean_role::public.pos_role_enum%') as casts_role
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'admin_save_user';

-- Make the recreated function visible to PostgREST immediately.
notify pgrst, 'reload schema';
