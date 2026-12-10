-- =============================================================================
-- PHASE 3a — SESSION TOKENS (the browser stops storing PINs)
-- =============================================================================
-- RUN ORDER: 12, then 13, then this. Safe to re-run.
--
-- THE PROBLEM
--   Until now the signed-in PIN lived in localStorage / sessionStorage and was
--   re-sent on every RPC call. A shared branch PC or one XSS handed over a
--   working PIN, and there was no way to revoke it short of changing the PIN.
--
-- THE FIX
--   1. app_login(p_pin) verifies the PIN once (through verify_staff_pin, which
--      already has the per-IP lockout) and mints a 32-byte random token.
--      Only the SHA-256 of the token is stored, in public.pin_sessions.
--   2. Tokens expire after 12 hours and can be revoked by deleting the row.
--   3. Every existing guard accepts "a PIN or a session token" in the same
--      p_pin / p_admin_pin slot:
--        - pin_check_scoped           (operational writes, |write scope)
--        - verify_admin_pin_internal  (ADMIN actions, |admin scope)
--        - verify_admin_or_boss_pin_internal
--        - verify_staff_pin           (page gates that re-verify on load)
--      A token is 64 hex chars and a PIN is 4-8 digits, so they cannot be
--      confused. The token path skips bcrypt and the failure counters, which
--      also makes future read RPCs cheap.
--
--   No client call signature changes: the token simply travels in the slot the
--   PIN used to occupy. Code that has not been updated keeps working with a
--   real PIN, so this migration cannot strand an older build.
--
-- WHAT IS NOT IN THIS FILE
--   Reads are still anon-readable. That is Phase 3b (see README).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Session table
-- ---------------------------------------------------------------------------
create table if not exists public.pin_sessions (
  token_hash text primary key,
  user_id int not null,
  user_name text not null,
  role text not null,
  branch text not null,
  allowed_modules jsonb not null default '["ALL"]'::jsonb,
  needs_pin_upgrade boolean not null default false,
  device text,
  client_key text,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists idx_pin_sessions_user on public.pin_sessions (user_id);
create index if not exists idx_pin_sessions_expires on public.pin_sessions (expires_at);

alter table public.pin_sessions enable row level security;
-- No policies on purpose: only SECURITY DEFINER functions below touch this
-- table. Anon holding the key must not be able to mint or read a session.
revoke all on table public.pin_sessions from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Token -> user resolver (internal only)
--    Returns null when the secret is not a token, when the row is gone, when
--    it has expired, or when the user was deactivated/deleted. Role and branch
--    are read live from pos_users so a change takes effect on the next call.
-- ---------------------------------------------------------------------------
create or replace function public.app_session_user(p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := lower(trim(coalesce(p_secret, '')));
  v_hash text;
  v_row record;
begin
  if v_clean !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  v_hash := encode(extensions.digest(v_clean, 'sha256'), 'hex');

  select
    u.id,
    u.name::text as name,
    u.role::text as role,
    u.branch::text as branch,
    coalesce(u.allowed_modules, '["ALL"]'::jsonb) as allowed_modules,
    s.expires_at
  into v_row
  from public.pin_sessions s
  join public.pos_users u on u.id = s.user_id
  where s.token_hash = v_hash
    and s.expires_at > now()
    and u.is_active = true
  limit 1;

  if v_row.id is null then
    return null;
  end if;

  update public.pin_sessions
     set last_seen = now()
   where token_hash = v_hash;

  return jsonb_build_object(
    'user_id', v_row.id,
    'name', v_row.name,
    'role', v_row.role,
    'branch', v_row.branch,
    'allowed_modules', v_row.allowed_modules,
    'expires_at', v_row.expires_at
  );
end;
$$;

revoke all on function public.app_session_user(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Scoped guard: accept a live session token instead of a PIN
--    Token path is checked BEFORE the lockout, so an IP that is currently
--    locked out (from guessing PINs) can still use an already-issued session.
-- ---------------------------------------------------------------------------
create or replace function public.pin_check_scoped(
  p_pin text,
  p_scope text,
  p_roles text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_pin, ''));
  v_key text := public.get_request_client_key() || coalesce(p_scope, '');
  v_mins int;
  v_user record;
  v_sess jsonb;
begin
  -- --- session token -------------------------------------------------------
  if length(v_clean) = 64 and v_clean ~ '^[0-9a-fA-F]{64}$' then
    v_sess := public.app_session_user(v_clean);

    if v_sess is null then
      return jsonb_build_object(
        'ok', false,
        'expired', true,
        'error', 'Your session expired. Please sign in again.'
      );
    end if;

    if p_roles is not null and not ((v_sess ->> 'role') = any (p_roles)) then
      return jsonb_build_object(
        'ok', false,
        'error', 'Your role is not allowed to perform this action.'
      );
    end if;

    return jsonb_build_object(
      'ok', true,
      'user_id', (v_sess ->> 'user_id')::int,
      'role', v_sess ->> 'role',
      'branch', v_sess ->> 'branch',
      'via', 'session'
    );
  end if;

  -- --- PIN (unchanged behaviour) -------------------------------------------
  v_mins := public.pin_guard_remaining(v_key);
  if v_mins > 0 then
    return jsonb_build_object(
      'ok', false,
      'locked', true,
      'error', format('Too many failed PIN attempts. Locked for %s more minute(s).', v_mins)
    );
  end if;

  if v_clean !~ '^[0-9]{4,8}$' then
    perform public.pin_guard_fail(v_key);
    return jsonb_build_object('ok', false, 'error', 'Invalid or inactive PIN.');
  end if;

  select u.id, u.name::text as name, u.role::text as role, u.branch::text as branch
    into v_user
  from public.pos_users u
  where u.is_active = true
    and u.pin_hash <> ''
    and (p_roles is null or u.role::text = any (p_roles))
    and u.pin_hash = extensions.crypt(v_clean, u.pin_hash)
  limit 1;

  if v_user.id is null then
    perform public.pin_guard_fail(v_key);
    return jsonb_build_object('ok', false, 'error', 'Invalid or inactive PIN.');
  end if;

  perform public.pin_guard_clear(v_key);

  return jsonb_build_object(
    'ok', true,
    'user_id', v_user.id,
    'role', v_user.role,
    'branch', v_user.branch,
    'via', 'pin'
  );
end;
$$;

revoke all on function public.pin_check_scoped(text, text, text[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. ADMIN guard: token-aware (the 12_* wrappers call this by name)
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
    if v_sess is not null and (v_sess ->> 'role') = 'ADMIN' then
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
    and a.role::text = 'ADMIN'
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
-- 5. ADMIN-or-BOSS guard: token-aware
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
    if v_sess is not null and (v_sess ->> 'role') in ('ADMIN', 'BOSS') then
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
    and a.role::text in ('ADMIN', 'BOSS')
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
-- 6. STAFF login: token-aware
--    Kept so the per-page gates that re-verify a stored secret on load keep
--    working once that secret is a token instead of a PIN. The lockout rules
--    for real PINs are untouched.
-- ---------------------------------------------------------------------------
create or replace function public.verify_staff_pin(p_pin text)
returns table (
  id int,
  name text,
  role text,
  branch text,
  allowed_modules jsonb,
  needs_pin_upgrade boolean
)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_pin, ''));
  v_client text := public.get_request_client_key();
  v_locked_until timestamptz;
  v_fails int;
  v_mins_left int;
  v_user record;
  v_sess jsonb;
begin
  -- --- session token -------------------------------------------------------
  if length(v_clean) = 64 and v_clean ~ '^[0-9a-fA-F]{64}$' then
    v_sess := public.app_session_user(v_clean);
    if v_sess is null then
      return;
    end if;
    return query
    select
      (v_sess ->> 'user_id')::int,
      v_sess ->> 'name',
      v_sess ->> 'role',
      v_sess ->> 'branch',
      v_sess -> 'allowed_modules',
      false;
    return;
  end if;

  -- --- PIN (unchanged behaviour) -------------------------------------------
  -- Check active server-side lockout for this client IP
  select a.locked_until, a.failed_count
    into v_locked_until, v_fails
  from public.pin_login_attempts a
  where a.client_key = v_client;

  if v_locked_until is not null and v_locked_until > now() then
    v_mins_left := greatest(1, ceil(extract(epoch from (v_locked_until - now())) / 60.0)::int);
    raise exception 'Too many failed PIN attempts. Locked for % more minute(s).', v_mins_left;
  end if;

  if v_clean !~ '^[0-9]{4,8}$' then
    return;
  end if;

  select
    u.id,
    u.name::text as name,
    u.role::text as role,
    u.branch::text as branch,
    coalesce(u.allowed_modules, '["ALL"]'::jsonb) as allowed_modules
  into v_user
  from public.pos_users u
  where u.is_active = true
    and u.pin_hash <> ''
    and u.pin_hash = extensions.crypt(v_clean, u.pin_hash)
  limit 1;

  if v_user.id is null then
    -- Record failure server-side (5 failures -> 15 minute lock)
    insert into public.pin_login_attempts (client_key, failed_count, locked_until, last_attempt_at)
    values (v_client, 1, null, now())
    on conflict (client_key) do update set
      failed_count = case
        when pin_login_attempts.locked_until is not null and pin_login_attempts.locked_until <= now() then 1
        when pin_login_attempts.last_attempt_at < now() - interval '30 minutes' then 1
        else pin_login_attempts.failed_count + 1
      end,
      locked_until = case
        when (
          case
            when pin_login_attempts.locked_until is not null and pin_login_attempts.locked_until <= now() then 1
            when pin_login_attempts.last_attempt_at < now() - interval '30 minutes' then 1
            else pin_login_attempts.failed_count + 1
          end
        ) >= 5 then now() + interval '15 minutes'
        else null
      end,
      last_attempt_at = now();

    return;
  end if;

  -- Successful login: clear failed attempt counter
  delete from public.pin_login_attempts where client_key = v_client;

  return query
  select
    v_user.id,
    v_user.name,
    v_user.role,
    v_user.branch,
    v_user.allowed_modules,
    (length(v_clean) < 6) as needs_pin_upgrade;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. app_login: the only way to mint a token
--    p_pin accepts a real PIN (mints a new token) or an existing token
--    (returns the same session, so page gates can re-verify cheaply).
-- ---------------------------------------------------------------------------
create or replace function public.app_login(
  p_pin text,
  p_device text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := trim(coalesce(p_pin, ''));
  v_sess jsonb;
  v_user record;
  v_token text;
  v_expires timestamptz := now() + interval '12 hours';
begin
  -- --- existing token: refresh identity, keep the same token ----------------
  if length(v_clean) = 64 and v_clean ~ '^[0-9a-fA-F]{64}$' then
    v_sess := public.app_session_user(v_clean);
    if v_sess is null then
      return jsonb_build_object(
        'ok', false,
        'expired', true,
        'error', 'Your session expired. Please sign in again.'
      );
    end if;
    return jsonb_build_object(
      'ok', true,
      'token', lower(v_clean),
      'expires_at', v_sess -> 'expires_at',
      'user', jsonb_build_object(
        'id', (v_sess ->> 'user_id')::int,
        'name', v_sess ->> 'name',
        'role', v_sess ->> 'role',
        'branch', v_sess ->> 'branch',
        'allowed_modules', v_sess -> 'allowed_modules',
        'needs_pin_upgrade', false
      )
    );
  end if;

  -- --- real PIN ------------------------------------------------------------
  -- verify_staff_pin records a failure by RETURNING an empty row set (so the
  -- counter commits) and only raises on an active lockout (where nothing needs
  -- to be written). The block below therefore only has to translate the raise.
  begin
    select * into v_user from public.verify_staff_pin(v_clean);
  exception when others then
    return jsonb_build_object(
      'ok', false,
      'locked', (sqlerrm ilike 'Too many%'),
      'error', sqlerrm
    );
  end;

  if v_user.id is null then
    return jsonb_build_object('ok', false, 'locked', false, 'error', 'Invalid or inactive PIN.');
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');

  insert into public.pin_sessions (
    token_hash, user_id, user_name, role, branch, allowed_modules,
    needs_pin_upgrade, device, client_key, expires_at
  ) values (
    encode(extensions.digest(v_token, 'sha256'), 'hex'),
    v_user.id,
    v_user.name,
    v_user.role,
    v_user.branch,
    coalesce(v_user.allowed_modules, '["ALL"]'::jsonb),
    coalesce(v_user.needs_pin_upgrade, false),
    left(coalesce(p_device, ''), 80),
    public.get_request_client_key(),
    v_expires
  );

  -- housekeeping: drop sessions that expired more than two days ago
  delete from public.pin_sessions where expires_at < now() - interval '2 days';

  return jsonb_build_object(
    'ok', true,
    'token', v_token,
    'expires_at', v_expires,
    'user', jsonb_build_object(
      'id', v_user.id,
      'name', v_user.name,
      'role', v_user.role,
      'branch', v_user.branch,
      'allowed_modules', coalesce(v_user.allowed_modules, '["ALL"]'::jsonb),
      'needs_pin_upgrade', coalesce(v_user.needs_pin_upgrade, false)
    )
  );
end;
$$;

revoke all on function public.app_login(text, text) from public, anon, authenticated;
grant execute on function public.app_login(text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. app_logout: revoke the current session (best effort on sign-out)
-- ---------------------------------------------------------------------------
create or replace function public.app_logout(p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean text := lower(trim(coalesce(p_secret, '')));
begin
  if v_clean ~ '^[0-9a-f]{64}$' then
    delete from public.pin_sessions
     where token_hash = encode(extensions.digest(v_clean, 'sha256'), 'hex');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.app_logout(text) from public, anon, authenticated;
grant execute on function public.app_logout(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. Keep the Phase 2 entry point grants (unchanged signatures)
-- ---------------------------------------------------------------------------
grant execute on function public.verify_staff_pin(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 10. Verify
-- ---------------------------------------------------------------------------
select
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name = 'pin_sessions') as session_table,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('app_login', 'app_logout', 'app_session_user')) as session_functions,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'pin_sessions') as session_policies,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('pin_check_scoped', 'verify_admin_pin_internal',
                        'verify_admin_or_boss_pin_internal', 'verify_staff_pin')
  ) as token_aware_guards;

-- Make the new functions visible to PostgREST immediately.
notify pgrst, 'reload schema';
