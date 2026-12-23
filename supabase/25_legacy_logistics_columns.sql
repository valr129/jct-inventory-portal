-- =============================================================================
-- 25 - LEGACY LOGISTICS COLUMN PARITY (purchase_orders + deliveries_received)
-- =============================================================================
-- RUN ORDER: after 24_item_master_bulk_upload.sql. Safe to re-run.
--
-- WHY THIS EXISTS
--   Supabase is the sole source for Purchase Orders and Deliveries Received.
--   The portal renders both from the fixed positional layout the legacy
--   sheets used, so every positional header must exist as a real column.
--   No Google Sheet / Apps Script rows are imported or moved here; tables
--   start clean and keep only the schema contract.
--
-- LEGACY PURCHASE ORDER LAYOUT (21 columns)
--   0 po_date           1 month          2 branch          3 po_no
--   4 model_code        5 variant        6 model           7 color
--   8 category          9 line_type     10 srp            11 qty
--  12 unit_cost        13 total_amt     14 served_qty     15 bal_qty
--  16 served_amt       17 bal_amt       18 status         19 remarks
--  20 extra_status
--
-- LEGACY DELIVERIES RECEIVED LAYOUT (20 columns)
--   0 delivery_date     1 month          2 source_tab      3 supplier
--   4 branch            5 dr_no          6 po_no           7 qty
--   8 model             9 variant       10 color          11 imei
--  12 item_type        13 is_foc        14 unit_cost      15 line_cost
--  16 line_srp         17 remarks       18 exact_item_code 19 grouped_model_color
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Pre-flight
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.purchase_orders') is null then
    raise exception 'Table public.purchase_orders is missing.';
  end if;
  if to_regclass('public.deliveries_received') is null then
    raise exception 'Table public.deliveries_received is missing.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Purchase Orders: add every legacy column that is missing.
--    Existing rows keep their data; new columns default to blank/zero.
--    Existing columns (with their original types) are left untouched.
-- ---------------------------------------------------------------------------
alter table public.purchase_orders
  add column if not exists po_date       text    not null default '',
  add column if not exists month         text    not null default '',
  add column if not exists branch        text    not null default '',
  add column if not exists po_no         text    not null default '',
  add column if not exists model_code    text    not null default '',
  add column if not exists variant       text    not null default '',
  add column if not exists model         text    not null default '',
  add column if not exists color         text    not null default '',
  add column if not exists category      text    not null default '',
  add column if not exists line_type     text    not null default '',
  add column if not exists srp           numeric not null default 0,
  add column if not exists qty           numeric not null default 0,
  add column if not exists unit_cost     numeric not null default 0,
  add column if not exists total_amt     numeric not null default 0,
  add column if not exists served_qty    numeric not null default 0,
  add column if not exists bal_qty       numeric not null default 0,
  add column if not exists served_amt    numeric not null default 0,
  add column if not exists bal_amt       numeric not null default 0,
  add column if not exists status        text    not null default 'UNSERVED',
  add column if not exists remarks       text    not null default '',
  add column if not exists extra_status  text    not null default '';

-- ---------------------------------------------------------------------------
-- 2. Deliveries Received: defensively ensure every legacy column exists.
--    Already present on current databases; add-if-missing only.
-- ---------------------------------------------------------------------------
alter table public.deliveries_received
  add column if not exists delivery_date        text    not null default '',
  add column if not exists month                text    not null default '',
  add column if not exists source_tab           text    not null default 'SAMSUNG',
  add column if not exists supplier             text    not null default 'SAMSUNG',
  add column if not exists branch               text    not null default '',
  add column if not exists dr_no                text    not null default '',
  add column if not exists po_no                text    not null default '',
  add column if not exists qty                  numeric not null default 1,
  add column if not exists model                text    not null default '',
  add column if not exists variant              text    not null default '',
  add column if not exists color                text    not null default '',
  add column if not exists imei                 text    not null default '',
  add column if not exists item_type            text    not null default 'SERIALIZED',
  add column if not exists is_foc               boolean not null default false,
  add column if not exists unit_cost            numeric not null default 0,
  add column if not exists line_cost            numeric not null default 0,
  add column if not exists line_srp             numeric not null default 0,
  add column if not exists remarks              text    not null default '',
  add column if not exists exact_item_code      text    not null default '',
  add column if not exists grouped_model_color  text    not null default '';

-- ---------------------------------------------------------------------------
-- 3. Document the positional contract on the table itself.
-- ---------------------------------------------------------------------------
comment on column public.purchase_orders.po_date    is 'Legacy PO column 0: PO date';
comment on column public.purchase_orders.month      is 'Legacy PO column 1: month label';
comment on column public.purchase_orders.branch     is 'Legacy PO column 2: branch';
comment on column public.purchase_orders.po_no      is 'Legacy PO column 3: PO number';
comment on column public.purchase_orders.model_code is 'Legacy PO column 4: exact item code';
comment on column public.purchase_orders.variant    is 'Legacy PO column 5: variant';
comment on column public.purchase_orders.model      is 'Legacy PO column 6: model / description';
comment on column public.purchase_orders.color      is 'Legacy PO column 7: color';
comment on column public.purchase_orders.category   is 'Legacy PO column 8: category';
comment on column public.purchase_orders.line_type  is 'Legacy PO column 9: line type';
comment on column public.purchase_orders.srp        is 'Legacy PO column 10: SRP';
comment on column public.purchase_orders.qty        is 'Legacy PO column 11: PO qty';
comment on column public.purchase_orders.unit_cost  is 'Legacy PO column 12: unit cost';
comment on column public.purchase_orders.total_amt  is 'Legacy PO column 13: total amount';
comment on column public.purchase_orders.served_qty is 'Legacy PO column 14: served qty';
comment on column public.purchase_orders.bal_qty    is 'Legacy PO column 15: balance qty';
comment on column public.purchase_orders.served_amt is 'Legacy PO column 16: served amount';
comment on column public.purchase_orders.bal_amt    is 'Legacy PO column 17: balance amount';
comment on column public.purchase_orders.status     is 'Legacy PO column 18: status';
comment on column public.purchase_orders.remarks    is 'Legacy PO column 19: remarks';
comment on column public.purchase_orders.extra_status is 'Legacy PO column 20: extra status / remark';

comment on column public.deliveries_received.delivery_date       is 'Legacy DR column 0: delivery date';
comment on column public.deliveries_received.month               is 'Legacy DR column 1: month label';
comment on column public.deliveries_received.source_tab          is 'Legacy DR column 2: source tab';
comment on column public.deliveries_received.supplier            is 'Legacy DR column 3: supplier';
comment on column public.deliveries_received.branch              is 'Legacy DR column 4: branch';
comment on column public.deliveries_received.dr_no               is 'Legacy DR column 5: DR number';
comment on column public.deliveries_received.po_no               is 'Legacy DR column 6: PO number';
comment on column public.deliveries_received.qty                 is 'Legacy DR column 7: qty';
comment on column public.deliveries_received.model               is 'Legacy DR column 8: model / description';
comment on column public.deliveries_received.variant             is 'Legacy DR column 9: variant';
comment on column public.deliveries_received.color               is 'Legacy DR column 10: color';
comment on column public.deliveries_received.imei                is 'Legacy DR column 11: IMEI / serial';
comment on column public.deliveries_received.item_type           is 'Legacy DR column 12: item type';
comment on column public.deliveries_received.is_foc              is 'Legacy DR column 13: FOC flag';
comment on column public.deliveries_received.unit_cost           is 'Legacy DR column 14: unit cost';
comment on column public.deliveries_received.line_cost           is 'Legacy DR column 15: line cost';
comment on column public.deliveries_received.line_srp            is 'Legacy DR column 16: line SRP';
comment on column public.deliveries_received.remarks             is 'Legacy DR column 17: remarks';
comment on column public.deliveries_received.exact_item_code     is 'Legacy DR column 18: exact item code';
comment on column public.deliveries_received.grouped_model_color is 'Legacy DR column 19: grouped model + color';
