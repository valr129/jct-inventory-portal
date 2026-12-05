-- =============================================================================
-- Query 10: Dedicated PIN Reset Requests Table & Admin Approve/Cancel RPCs
-- Run once in Supabase -> SQL Editor -> + New query
-- =============================================================================

-- 1. DEDICATED TABLE (Keeps PIN resets 100% separate from public bulletins)
create table if not exists public.pin_reset_requests (
  id bigserial primary key,
  txn_ref text not null unique,
  staff_name text not null,
  branch text not null default 'ALL',
  contact_note text not null default '',
  matched_user_id int references public.pos_users(id) on delete set null,
  status text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'CANCELLED')),
  remarks text not null default '',
  resolved_by text not null default '',
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_pin_reset_requests_status_created
  on public.pin_reset_requests (status, created_at desc);

-- Lock down direct REST table reads so only SECURITY DEFINER RPCs can access rows
alter table public.pin_reset_requests enable row level security;
revoke all on table public.pin_reset_requests from anon, authenticated;

-- 2. ONE-TIME MIGRATION: Move any existing open PIN Reset rows out of pos_announcements
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'pos_announcements'
  ) then
    insert into public.pin_reset_requests (
      txn_ref, staff_name, branch, contact_note, matched_user_id, status, created_at
    )
    select
      'JCT-PIN-MIG-' || a.id::text,
      upper(trim(coalesce(
        (regexp_match(a.message, 'User "([^"]+)"'))[1],
        'STAFF REQUEST #' || a.id::text
      ))),
      upper(trim(coalesce(a.target_branch, 'ALL'))),
      coalesce(a.message, ''),
      (
        select u.id
        from public.pos_users u
        where upper(trim(u.name)) = upper(trim(coalesce((regexp_match(a.message, 'User "([^"]+)"'))[1], '')))
        order by u.is_active desc, u.id asc
        limit 1
      ),
      'PENDING',
      coalesce(a.created_at, now())
    from public.pos_announcements a
    where upper(trim(a.title)) = 'PIN RESET REQUEST'
      and a.is_active = true
    on conflict (txn_ref) do nothing;

    update public.pos_announcements
    set is_active = false
    where upper(trim(title)) = 'PIN RESET REQUEST'
      and is_active = true;
  end if;
end;
$$;

-- =============================================================================
-- 3. STAFF RPC: Submit PIN Reset Request (Deduplicates open requests & auto-matches user)
-- =============================================================================
drop function if exists public.submit_pin_reset_request(text, text, text);
create or replace function public.submit_pin_reset_request(
  p_staff_name text,
  p_branch text default 'ALL',
  p_contact_note text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_branch text;
  v_note text;
  v_matched_id int;
  v_existing_id bigint;
  v_existing_ref text;
  v_new_id bigint;
  v_ref text;
  v_try int := 0;
begin
  v_name := upper(trim(coalesce(p_staff_name, '')));
  v_branch := upper(trim(coalesce(nullif(p_branch, ''), 'ALL')));
  v_note := left(trim(coalesce(p_contact_note, '')), 240);

  if length(v_name) < 2 then
    raise exception 'Please enter your full name (at least 2 characters).';
  end if;

  -- Check if this staff member already has a PENDING request to prevent queue spam
  select r.id, r.txn_ref
    into v_existing_id, v_existing_ref
  from public.pin_reset_requests r
  where r.status = 'PENDING'
    and r.staff_name = v_name
    and r.branch = v_branch
  order by r.created_at desc
  limit 1;

  if v_existing_id is not null then
    update public.pin_reset_requests
    set
      contact_note = case when v_note <> '' then v_note else contact_note end,
      created_at = now()
    where id = v_existing_id;

    return jsonb_build_object(
      'ok', true,
      'id', v_existing_id,
      'txn_ref', v_existing_ref,
      'deduplicated', true
    );
  end if;

  -- Auto-match against pos_users by exact name (without exposing PINs to caller)
  select u.id
    into v_matched_id
  from public.pos_users u
  where upper(trim(u.name)) = v_name
  order by u.is_active desc, u.id asc
  limit 1;

  loop
    v_try := v_try + 1;
    v_ref := 'JCT-PIN-' || to_char(timezone('Asia/Manila', now()), 'YYMMDD') || '-' ||
             lpad((floor(random() * 9000) + 1000)::int::text, 4, '0');
    exit when not exists (select 1 from public.pin_reset_requests where txn_ref = v_ref) or v_try > 20;
  end loop;

  insert into public.pin_reset_requests (
    txn_ref, staff_name, branch, contact_note, matched_user_id, status
  )
  values (
    v_ref, v_name, v_branch, v_note, v_matched_id, 'PENDING'
  )
  returning id into v_new_id;

  return jsonb_build_object(
    'ok', true,
    'id', v_new_id,
    'txn_ref', v_ref,
    'deduplicated', false
  );
end;
$$;

-- =============================================================================
-- 4. ADMIN RPC: List PIN Reset Requests (Joined with matched pos_users info)
-- =============================================================================
drop function if exists public.admin_list_pin_reset_requests(text, text);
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
set search_path = public
as $$
declare
  v_filter text;
begin
  if not exists (
    select 1 from public.pos_users a
    where a.pin = trim(coalesce(p_admin_pin, ''))
      and a.is_active = true
      and a.role::text = 'ADMIN'
  ) then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  v_filter := upper(trim(coalesce(nullif(p_status, ''), 'PENDING')));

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
  order by r.created_at desc
  limit 100;
end;
$$;

-- =============================================================================
-- 5. ADMIN RPC: Approve (Assign Unique PIN) or Cancel (Mandatory Remarks)
-- =============================================================================
drop function if exists public.admin_resolve_pin_reset_request(text, bigint, text, int, text, text);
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
set search_path = public
as $$
declare
  v_admin_id int;
  v_admin_name text;
  v_req public.pin_reset_requests%rowtype;
  v_action text;
  v_clean_pin text;
  v_remarks text;
  v_user_id int;
  v_target_name text;
  v_target_branch text;
begin
  -- Verify caller is an active ADMIN
  select a.id, a.name::text
    into v_admin_id, v_admin_name
  from public.pos_users a
  where a.pin = trim(coalesce(p_admin_pin, ''))
    and a.is_active = true
    and a.role::text = 'ADMIN'
  limit 1;

  if v_admin_id is null then
    raise exception 'Unauthorized: Active ADMIN PIN required.';
  end if;

  -- Lock request row to prevent double-resolution race conditions
  select *
    into v_req
  from public.pin_reset_requests
  where id = p_request_id
  for update;

  if v_req.id is null then
    raise exception 'PIN reset request not found.';
  end if;

  if v_req.status <> 'PENDING' then
    raise exception 'This request was already % by %.', lower(v_req.status), coalesce(nullif(v_req.resolved_by, ''), 'another Admin');
  end if;

  v_action := upper(trim(coalesce(p_action, '')));
  v_remarks := trim(coalesce(p_remarks, ''));

  -- BRANCH A: CANCEL REQUEST (Mandatory Remarks enforced in SQL)
  if v_action = 'CANCEL' then
    if v_remarks = '' then
      raise exception 'Remarks / cancellation reason is required when cancelling a request.';
    end if;

    update public.pin_reset_requests
    set
      status = 'CANCELLED',
      remarks = v_remarks,
      resolved_by = v_admin_name,
      resolved_at = now()
    where id = v_req.id;

    return jsonb_build_object(
      'ok', true,
      'status', 'CANCELLED',
      'txn_ref', v_req.txn_ref,
      'staff_name', v_req.staff_name,
      'remarks', v_remarks,
      'resolved_by', v_admin_name
    );
  end if;

  -- BRANCH B: APPROVE REQUEST & UPDATE pos_users PIN ATOMICALLY
  if v_action = 'APPROVE' then
    v_clean_pin := trim(coalesce(p_new_pin, ''));
    if v_clean_pin !~ '^[0-9]{4,6}$' then
      raise exception 'New PIN must be 4 to 6 numeric digits.';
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

    -- Prevent duplicate PIN collisions across all users
    if exists (
      select 1 from public.pos_users u
      where u.pin = v_clean_pin
        and u.id <> v_user_id
    ) then
      raise exception 'That PIN is already assigned to another staff account. Click Generate or enter a unique PIN.';
    end if;

    update public.pos_users
    set
      pin = v_clean_pin,
      is_active = true
    where id = v_user_id;

    update public.pin_reset_requests
    set
      status = 'APPROVED',
      matched_user_id = v_user_id,
      remarks = coalesce(nullif(v_remarks, ''), 'Approved & temporary PIN assigned'),
      resolved_by = v_admin_name,
      resolved_at = now()
    where id = v_req.id;

    return jsonb_build_object(
      'ok', true,
      'status', 'APPROVED',
      'txn_ref', v_req.txn_ref,
      'user_id', v_user_id,
      'user_name', v_target_name,
      'user_branch', v_target_branch,
      'new_pin', v_clean_pin,
      'updated_self', (v_user_id = v_admin_id),
      'resolved_by', v_admin_name
    );
  end if;

  raise exception 'Invalid action "%". Expected APPROVE or CANCEL.', v_action;
end;
$$;

grant execute on function public.submit_pin_reset_request(text, text, text) to anon, authenticated;
grant execute on function public.admin_list_pin_reset_requests(text, text) to anon, authenticated;
grant execute on function public.admin_resolve_pin_reset_request(text, bigint, text, int, text, text) to anon, authenticated;