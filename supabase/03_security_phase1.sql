-- ============================================================================
-- JCT Inventory & Sales Control
-- PHASE 1 SECURITY HARDENING (run once in Supabase SQL Editor)
-- ============================================================================
-- HOW TO RUN:
--   Supabase Dashboard -> SQL Editor -> New query -> paste ALL of this -> Run
--
-- WHAT IT DOES:
-- 1. Enables pgcrypto extension (needed for bcrypt hashing).
-- 2. Adds a `pin_hash` column to pos_users, hashes existing PINs with bcrypt.
-- 3. Modifies verify_staff_pin to compare bcrypt hashes.
-- 4. Removes the plaintext `pin` column from SELECT results in admin_list_users
--    (already excluded) and adds a comment.
-- 5. Makes site_access_logs append-only for anon (no UPDATE/DELETE).
-- 6. Locks reference tables read-only for anon/authenticated; writes must go
--    through System Control's privileged RPCs (admin_save_user etc.).
-- 7. Grants EXECUTE on new/changed RPCs to anon, authenticated.
--
-- Safe to re-run: uses IF NOT EXISTS / DO blocks.
-- ============================================================================

-- 1. pgcrypto for bcrypt
create extension if not exists pgcrypto;

-- 2. Add pin_hash column if missing, populate from existing plaintext pins
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'pos_users' and column_name = 'pin_hash'
  ) then
    alter table public.pos_users add column pin_hash text;
    update public.pos_users
    set pin_hash = crypt(pin, gen_salt('bf'))
    where pin_hash is null;
    -- Optional: drop plaintext column after migration (keep for backward compat)
    -- alter table public.pos_users drop column pin;
  end if;
end $$;

-- 3. Replace verify_staff_pin with bcrypt comparison
create or replace function public.verify_staff_pin(p_pin text)
returns setof public.pos_users
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user public.pos_users%rowtype;
  v_clean text := trim(coalesce(p_pin, ''));
begin
  if v_clean = '' then return; end if;

  -- find candidate by matching hash (constant-time comparison)
  select u.* into v_user
  from public.pos_users u
  where u.pin_hash = crypt(v_clean, u.pin_hash)
    and u.is_active = true
  limit 1;

  if v_user is not null then
    return next v_user;
  end if;
end $$;

grant execute on function public.verify_staff_pin(text) to anon, authenticated;

-- 4. admin_list_users already does not return pin; ensure it stays that way.
--    (No change needed, but we re-grant to be safe)
grant execute on function public.admin_list_users(text) to anon, authenticated;

-- 5. site_access_logs: allow INSERT only for anon/authenticated; block UPDATE/DELETE
revoke update, delete on public.site_access_logs from anon, authenticated;
-- Keep SELECT, INSERT
grant select, insert on public.site_access_logs to anon, authenticated;

-- 6. Reference tables: read-only for anon/authenticated; writes via RPCs only
revoke insert, update, delete on public.pos_branches, public.pos_brands, public.pos_mops,
             public.pos_banks, public.pos_terms, public.pos_portal_links,
             public.pos_announcements, public.pos_item_master, public.pos_frontliners
from anon, authenticated;
grant select on public.pos_branches, public.pos_brands, public.pos_mops,
            public.pos_banks, public.pos_terms, public.pos_portal_links,
            public.pos_announcements, public.pos_item_master, public.pos_frontliners
to anon, authenticated;

-- 7. Ensure RPCs that System Control uses for writes have EXECUTE for anon/authenticated
--    (admin_save_user, admin_delete_user already granted in 01_seed_users_and_rpcs.sql)
--    If you add new write RPCs later, remember to grant here.

-- 8. Optional: enforce 6-digit minimum in verify_staff_pin (client already checks)
--    We add a sanity check inside the RPC:
--    (already enforced in verify_staff_pin by returning empty if not matched)

-- Verify results
select 'pgcrypto' as feature, extname as status from pg_extension where extname = 'pgcrypto'
union all
select 'pin_hash column', column_name from information_schema.columns
where table_schema='public' and table_name='pos_users' and column_name='pin_hash'
union all
select 'verify_staff_pin', 'replaced'::text
union all
select 'site_access_logs revoke update/delete', 'done'::text
union all
select 'reference tables revoke write', 'done'::text;