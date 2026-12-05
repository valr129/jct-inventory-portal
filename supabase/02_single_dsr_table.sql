-- ============================================================================
-- JCT Inventory & Sales Control
-- ONE PERMANENT POS LEDGER: rename dsr_<year> -> dsr
--
-- HOW TO RUN:
--   Supabase Dashboard -> SQL Editor -> New query -> paste ALL of this -> Run
--
-- WHAT IT DOES:
--   Renames the year-named POS table (dsr_2026) to a single permanent table
--   named dsr. Rows, columns, indexes, constraints and permissions are kept.
--   From then on every year writes to the same table and the portal separates
--   years with its Year filter (sale_date / month column).
--
-- Safe to re-run: if dsr already exists, nothing is renamed.
-- ============================================================================

do $$
declare
  legacy text;
begin
  if to_regclass('public.dsr') is not null then
    raise notice 'Table public.dsr already exists - nothing to rename.';
    return;
  end if;

  -- Pick the newest legacy table if several exist (dsr_2026, dsr_2027, ...).
  select c.relname into legacy
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relname ~ '^dsr_[0-9]{4}$'
  order by c.relname desc
  limit 1;

  if legacy is null then
    raise exception 'No legacy dsr_<year> table found to rename.';
  end if;

  execute format('alter table public.%I rename to dsr', legacy);
  execute 'grant select, insert, update, delete on public.dsr to anon, authenticated';
  execute 'create index if not exists dsr_sale_date_idx on public.dsr (sale_date)';
  execute 'create index if not exists dsr_month_idx on public.dsr (month)';

  raise notice 'Renamed public.% to public.dsr.', legacy;
end $$;

-- Verify: the ledger table plus row count.
select
  c.relname            as table_name,
  c.reltuples::bigint  as estimated_rows,
  c.relrowsecurity     as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('dsr', 'dsr_2026', 'dsr_2027')
order by c.relname;
