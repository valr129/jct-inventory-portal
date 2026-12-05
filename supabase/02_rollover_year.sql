-- ============================================================================
-- JCT Inventory & Sales Control
-- YEAR ROLLOVER: create the next year's POS ledger table
--
-- HOW TO RUN:
--   Supabase Dashboard -> SQL Editor -> New query -> paste ALL of this -> Run
--
-- WHEN TO RUN:
--   Once per year, any time in December or the first week of January.
--   The portal switches tables automatically on January 1st; if the new
--   table does not exist yet it keeps using the previous year's ledger
--   (see window.jctYearReady in jct-shared.js).
--
-- WHAT IT DOES:
--   Copies the previous year's table structure (columns, defaults, indexes,
--   constraints) into dsr_<current year> and grants the same access the
--   portal already uses. It does NOT copy rows.
--
--   Run it in 2027 -> creates dsr_2027 from dsr_2026
--   Run it in 2028 -> creates dsr_2028 from dsr_2027
--   Safe to re-run: it exits early if the table already exists.
-- ============================================================================

do $$
declare
  this_year int := extract(year from now())::int;
  dst text := 'dsr_' || this_year::text;
  src text := 'dsr_' || (this_year - 1)::text;
begin
  if to_regclass('public.' || dst) is not null then
    raise notice 'Table public.% already exists - nothing to do.', dst;
    return;
  end if;

  -- Fall back to the original ledger if last year's table is missing.
  if to_regclass('public.' || src) is null then
    src := 'dsr_2026';
  end if;

  if to_regclass('public.' || src) is null then
    raise exception 'Source table public.% does not exist', src;
  end if;

  execute format('create table public.%I (like public.%I including all)', dst, src);

  -- Match the source table's RLS setting (the portal writes with the public key).
  execute format(
    'alter table public.%I %s row level security',
    dst,
    case when (select relrowsecurity from pg_class where oid = ('public.' || src)::regclass)
         then 'enable' else 'disable' end
  );

  execute format('grant select, insert, update, delete on public.%I to anon, authenticated', dst);

  raise notice 'Created public.% from public.% (RLS matches source).', dst, src;
end $$;

-- Verify: shows the newest ledger tables and their row counts.
select
  c.relname                as table_name,
  c.reltuples::bigint      as estimated_rows,
  c.relrowsecurity         as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname like 'dsr\_%'
order by c.relname;
