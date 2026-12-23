# JCT Inventory & Sales Control — 2026 Command Center

Multi-module retail operations portal for JANBC • CABL • TITANIUM (8 branches).
Static HTML portal connecting to Supabase PostgreSQL (sole data source for all modules, including Purchase Orders and Deliveries Received).

## 📦 Project Structure

```
titanium-portal-2026/
├── index.html           # Module 0: Home Command Hub (PIN gate, notifications, stock checker)
├── overview.html        # Module 1: Overview (executive dashboard, IMEI tracker, EOD)
├── inventory.html       # Module 2: Inventory (SOH matrix, transfers, P.Count, FIFO, reorder)
├── po.html              # Module 3: Purchase Order (PO ledger, deliveries, cross-check)
├── pos.html             # Module 4: POS (reservation → AR → SI → sales return)
├── system-control.html  # Module 5: System Control (18-table Supabase editor)
├── css/                 # One stylesheet per module
├── js/                  # One app script per module (+ home-pin-reset.js)
├── jct-shared.js        # Shared utilities (auth, Supabase client, access control)
├── jct-config.js        # Auto-generated config (from env vars at build time)
├── vendor/              # Locally hosted libraries (Tailwind, Lucide, Chart, XLSX, PDF)
├── supabase/            # SQL setup scripts (bootstrap, dsr table, PIN reset, hardening)
├── _headers             # Cloudflare Pages security headers (CSP, etc.)
├── robots.txt           # Disallow all (internal portal)
├── wrangler.toml        # Cloudflare Pages project config
├── deploy.bat           # One-click deploy: commit + push + publish
├── build.js             # Build script to inject env vars
├── .env.example         # Environment variable template
└── README.md            # This file
```

Only the portal files (`*.html`, `css/`, `js/`, `vendor/`, `jct-*.js`,
`_headers`, `robots.txt`) are published. `deploy.bat` stages those into a temp
folder and uploads just that, so `README.md`, `build.js`, `deploy.bat`,
`.env.example`, `supabase/` and config files stay off the web.

## 🚀 Deploy

### One click (normal workflow)

Double-click **`deploy.bat`**. It:

1. commits every change and pushes to GitHub
2. stages only the public portal files
3. publishes to Cloudflare Pages project `jct-portal`

Then hard-refresh the browser with **Ctrl + Shift + R**.

### Manual (if you prefer the terminal)

```bash
git add -A && git commit -m "Update JCT Portal" && git push origin main
npx wrangler pages deploy . --project-name jct-portal --branch main --commit-dirty=true
```

The manual command uploads the whole repo root, including `README.md`,
`deploy.bat`, `.env.example` and `supabase/`. Use `deploy.bat` if you want
those kept off the public site.

### Git-connected alternative

1. Push this folder to GitHub
2. Cloudflare Dashboard → **Pages → Create a project** → connect the repo
3. Build command: leave empty; output directory: `.`
4. Add environment variables: `SUPABASE_URL`, `SUPABASE_KEY`

A Git-connected project publishes the whole output directory, so the dev
files above would become publicly downloadable. The one-click `deploy.bat`
path avoids that.

### Option D: Local Testing

```bash
# 1. Copy env template
cp .env.example .env

# 2. Edit .env with your actual values
# (use your text editor to fill in SUPABASE_URL, SUPABASE_KEY)

# 3. Run build script to generate jct-config.js
node build.js

# 4. Serve locally (any static server)
npx serve .
# or
python -m http.server 8000
```

### Option E: Cloudflare Pages Local Development (with Wrangler)

```bash
# 1. Install wrangler CLI
npm install -g wrangler

# 2. Copy env template
cp .env.example .env

# 3. Run build script to generate jct-config.js
node build.js

# 4. Start local Pages development server
npx wrangler pages dev .
```

## 🔐 Supabase Setup

**The portal expects these RPC names exactly** (no `rpc_` prefix — the prefix in a
URL like `/rest/v1/rpc/verify_staff_pin` is PostgREST, not part of the name):

| RPC | Purpose |
|-----|---------|
| `verify_staff_pin(p_pin text)` | PIN login (bcrypt + server-side lockout) |
| `app_login(p_pin, p_device)` | Exchanges a PIN for a 12-hour session token (Phase 3a) |
| `app_logout(p_secret)` | Revokes the current session on sign-out |
| `app_read(p_secret, p_table, p_columns, p_filters, p_order, p_limit, p_offset)` | Guarded dashboard reads: valid PIN + branch scope + the module key that owns the table (23) |
| `admin_list_users_v2(p_admin_pin text)` | System Control → Users list (never returns PINs) |
| `admin_save_user_v2(p_admin_pin, p_id int, …)` | System Control → add / edit user |
| `admin_delete_user_v2(p_admin_pin text, p_id int)` | System Control → delete user |
| `admin_upsert_config_row_v2(p_admin_pin, p_table_name, p_pk_value, p_payload)` | Save reference/config tables |
| `admin_delete_config_row_v2(p_admin_pin, p_table_name, p_pk_value)` | Delete reference/config rows |
| `ping_access_session(p_session_id, p_mark_offline)` | Access-log heartbeat |
| `register_pos_frontliner(p_name, p_branch)` | Auto-register a frontliner on sale |
| `submit_pin_reset_request(p_staff_name, p_branch, p_contact_note)` | Staff PIN reset request |
| `admin_list_pin_reset_requests_v2(p_admin_pin, p_status)` | Admin reset queue |
| `admin_resolve_pin_reset_request_v2(…)` | Approve / cancel a reset request |
| `app_save_home_content(p_secret, p_table, p_pk, p_payload)` | Store Bulletins / Portal Links for ADMIN, EXECUTIVE and `home_bulletins` / `home_links` grantees (22) |
| `app_bulk_upsert_item_master(p_secret, p_rows jsonb)` | Inventory → Batch Item Upload: validated Excel batch into `pos_item_master`, ADMIN/EXECUTIVE or `inv_item_upload` (24) |

Phase 2 operational writes (18/13) — all require an active PIN and are the only
write path once `13_phase2_write_guard.sql` has run:

| RPC | Purpose |
|-----|---------|
| `app_insert_rows(p_pin, p_table, p_rows jsonb)` | Bulk insert (POS ledger, P.Count batches, PO/DR lines) |
| `app_write_row(p_pin, p_table, p_pk, p_payload jsonb)` | Insert (empty `p_pk`) or update by `id` |
| `app_update_rows_by_ids(p_pin, p_table, p_ids text[], p_payload jsonb)` | Update many rows with one payload |
| `app_update_sale_doc(p_pin, p_table, p_txn_ref, p_si, p_branch, p_payload jsonb)` | POS void (whole receipt or one SI) |
| `app_delete_row(p_pin, p_table, p_pk)` | Delete one row |
| `admin_restore_rows(p_admin_pin, p_table, p_rows jsonb)` | Backup restore (upsert by `id`) |
| `list_access_logs(p_pin, p_limit int)` | Admin/Executive access-log read |

The portal still calls the pre-Phase-2 names while the new SQL has not been
applied, so a deploy can never outrun its database migration.

### Fresh install (scripts, run in order)

1. Supabase Dashboard → **SQL Editor** → **New query**
2. Paste the whole of [`supabase/01_seed_users_and_rpcs.sql`](supabase/01_seed_users_and_rpcs.sql) and **Run**
3. Paste the whole of [`supabase/11_phase1_security_hardening.sql`](supabase/11_phase1_security_hardening.sql) and **Run**
4. Paste the whole of [`supabase/12_admin_lockout.sql`](supabase/12_admin_lockout.sql) and **Run**
5. Paste the whole of [`supabase/13_phase2_write_guard.sql`](supabase/13_phase2_write_guard.sql) and **Run**
6. Paste the whole of [`supabase/14_phase3_sessions.sql`](supabase/14_phase3_sessions.sql) and **Run**
7. Paste the whole of [`supabase/16_owner_protection.sql`](supabase/16_owner_protection.sql) and **Run**
8. Paste the whole of [`supabase/17_phase3b_read_guard.sql`](supabase/17_phase3b_read_guard.sql) and **Run**
9. Paste the whole of [`supabase/18_system_control_scope.sql`](supabase/18_system_control_scope.sql) and **Run**
10. Paste the whole of [`supabase/19_executive_hierarchy.sql`](supabase/19_executive_hierarchy.sql) and **Run**
11. Paste the whole of [`supabase/20_security_hardening.sql`](supabase/20_security_hardening.sql) and **Run**
12. Paste the whole of [`supabase/21_branch_scope.sql`](supabase/21_branch_scope.sql) and **Run**
13. Paste the whole of [`supabase/22_home_content_delegation.sql`](supabase/22_home_content_delegation.sql) and **Run**
14. Paste the whole of [`supabase/23_read_permission_gate.sql`](supabase/23_read_permission_gate.sql) and **Run**
15. Paste the whole of [`supabase/24_item_master_bulk_upload.sql`](supabase/24_item_master_bulk_upload.sql) and **Run**
16. Paste the whole of [`supabase/25_legacy_logistics_columns.sql`](supabase/25_legacy_logistics_columns.sql) and **Run**
17. Optional, if you use the PIN reset UI: [`supabase/10_pin_reset_requests.sql`](supabase/10_pin_reset_requests.sql)

`15_fix_admin_save_user.sql` is kept only for older installs; **16 already
contains its enum fix**, so do not run 15 after 16.

Existing installation? Run **12**, **13**, **14**, **16**, **17**, **18**, then
**19**, **20**, **21**, **22**, **23**, **24**, **25** (in that order) after deploying the current
portal build. All of them are safe to re-run. If you re-run **16** after **18**,
run **18** again, then **19**, **20**, **21**, **22**, **23**, **24**, **25**, so the branch-scoped and
hierarchy rules stay in force. If you re-run **18** after **19**, run **19**,
**20**, **21**, **22**, **23**, **24**, **25** again.

`01_…sql` only creates the enum/table and seeds the three starter accounts when
`pos_users` is empty. `11_…sql` is the single source of truth for all RPCs: it
hashes every PIN with bcrypt, scrubs the plaintext column, adds the server-side
lockout table, makes `site_access_logs` append-only, and locks the reference
tables to read-only. `12_…sql` adds the escalating admin lockout and the `_v2`
admin RPCs. `13_…sql` moves every operational write behind a PIN-checked RPC and
closes anon reads on the access log. `14_…sql` replaces the stored PIN with a
12-hour session token (`app_login`), so the browser never keeps a PIN.
`16_…sql` hides and protects the OWNER account and defines Owner identity as
`id = 1` or a name containing `OWNER`. `17_…sql` closes anon reads on the seven
operational tables and `pos_users`; dashboards now read through `app_read`,
which requires a live PIN or session token. `18_…sql` adds branch-scoped user
administration and makes System Control Groups 1 & 3 Owner-only by identity.
`19_…sql` installs the strict hierarchy: **Owner > EXECUTIVE > ADMIN > MANAGER >
STAFF**. It renames the `BOSS` enum value to `EXECUTIVE`, makes System Control
Owner/EXECUTIVE-only, hides the Owner row from everyone else, and retires
`sys_owner_tables`, `sys_master_setup` and `sys_admin` as grant paths.

### One permanent ledger table (run once)

The POS ledger is a single table named `dsr` — no yearly tables to create.
Dates live in `sale_date` and the portal separates years with its **Year**
filter (defaults to the current year).

If your project still has the old `dsr_2026` table:

1. Supabase Dashboard → **SQL Editor** → **New query**
2. Paste the whole of [`supabase/02_single_dsr_table.sql`](supabase/02_single_dsr_table.sql)
3. **Run**

It renames `dsr_2026` → `dsr`, keeping rows, columns, indexes and permissions,
and is safe to re-run.

To default the reports to a specific year, set it in `jct-config.js`:

```js
window.JCT_CONFIG = { YEAR: 2027 };
```

### Tables

`dsr`, `stock_transfers`, `physical_counts`, `defective_units`,
`purchase_orders`, `deliveries_received`, `eod_reports`, `pos_users`,
`pos_item_master`, `pos_branches`, `pos_mops`, `pos_brands`, `pos_banks`,
`pos_terms`, `pos_frontliners`, `pos_announcements`, `pos_portal_links`,
`site_access_logs`

### Notes

- Empty tables are fine — KPIs simply show `0` until transactions exist.
- The portal needs these RPCs: there are no built-in fallback PINs anymore.
- The `anon` key is safe to ship only as far as RLS/grants allow. After Phase 2
  the reference/config tables are read-only for `anon`, the operational tables
  accept no direct writes (writes need a PIN-checked RPC), and
  `site_access_logs` is write-only for `anon` (reads need an Admin/Executive PIN).
  After Phase 3b the operational tables and `pos_users` accept no direct
  reads either; dashboards read through `app_read` with a live PIN or session
  token.


## 🔑 Default Credentials (fresh install only)

| Role | PIN | Branch | Access |
|------|-----|--------|--------|
| ADMIN (Owner) | `202600` | ALL | Full access, Owner row hidden from others |
| EXECUTIVE | `100100` | ALL | Full access, cannot see the Owner account |
| SES MEGA Staff | `111111` | SES MEGA | Store-locked |

Existing installations keep whatever PINs were set. Change these defaults in
System Control as soon as the site is live.

## 🛡️ Security Notes

- Supabase anon key is exposed client-side — Row Level Security and the
  `SECURITY DEFINER` RPCs are the server-side backstop, never the UI.
- PINs are stored as bcrypt hashes (`pin_hash`); the plaintext `pin` column is
  scrubbed to `HASHED_<id>`.
- `verify_staff_pin` enforces a server-side lockout (5 failures per IP = 15 min)
  and the client mirrors it in `sessionStorage`.
- Admin RPCs (`admin_list_users_v2`, `admin_save_user_v2`, …) have their own
  escalating lockout: 5 failures = 15 min, then 30 m, 60 m, 2 h … up to 24 h.
  The old names are revoked from `anon` and kept only as internal implementations.
- Operational writes (`dsr`, transfers, P.Count, defective, PO, DR, EOD) go
  through PIN-checked `SECURITY DEFINER` RPCs with a separate `|write` lockout
  scope. Direct `anon` INSERT/UPDATE/DELETE is revoked on those tables.
- `site_access_logs` is append-only for `anon`; heartbeats go through
  `ping_access_session`, and reads go through `list_access_logs`
  (Admin/Executive PIN).
- Reference/config tables are read-only for `anon`; saves go through
  `admin_upsert_config_row_v2` / `admin_delete_config_row_v2`.
- **Sessions (Phase 3a):** the PIN is exchanged once for a 64-character token via
  `app_login`; only its SHA-256 is stored, in `pin_sessions`. Tokens last 12 hours,
  die on sign-out (`app_logout`) or when the user is deactivated, and every guard
  accepts a token where it used to accept a PIN. The browser no longer stores a
  PIN after the first sign-in.
- **Reads (Phase 3b):** `app_read` checks the same PIN/token guard and only
  exposes the seven operational tables. Column, filter and order names are
  validated against `pg_attribute`, values are quoted, and anon direct
  `SELECT` is revoked. `pos_users` is admin-RPC-only.
- **Executive hierarchy (18 + 19):** Owner identity is `id 1` or a name
  containing `OWNER` — never a permission. The Owner sees and edits everything.
  EXECUTIVE is the only other role that can open System Control; it sees Groups
  1, 2 & 3 and can add/edit every table and access tree, but never the Owner
  account row. ADMIN keeps the operational admin tools (live monitor, PIN-reset
  queue, bulletins, access logs) but cannot open System Control or save/delete
  users. ADMIN/MANAGER/STAFF module access comes only from `allowed_modules`.
  `sys_owner_tables`, `sys_master_setup` and `sys_admin` are retired and stripped
  from stored trees. Account lists are hierarchy-filtered: the Owner sees
  everyone, EXECUTIVE sees everyone except the Owner, ADMIN sees
  ADMIN/MANAGER/STAFF in its branch. The Home PIN-reset queue follows the same
  rule: an ADMIN cannot see or reset an ADMIN/EXECUTIVE PIN, and an EXECUTIVE
  cannot reset the Owner PIN. Branch-locked accounts only see and manage their
  own branch's rows; new accounts start with the tree the creator assigns.
- **Logistics (25):** Supabase is the only source for Purchase Orders and
  Deliveries Received; the portal no longer calls Google Sheets or Apps Script.
  `25_legacy_logistics_columns.sql` aligns the tables with the legacy 21-column
  PO / 20-column DR layout (including PO `variant`, `category`, `line_type`,
  `remarks`, `extra_status`). No legacy Google rows are imported; the tables
  keep the legacy headers and can start clean.
- CSP is `'self'` except Google Fonts + Supabase;
  `'unsafe-eval'` is still required by the vendored Tailwind runtime.
- Remaining hardening: config/reference tables are still anon-readable;
  `register_pos_frontliner` has no PIN yet. Cloudflare Access or Supabase Auth is
  the next step after the read lockdown.
- All pages emit `noindex, nofollow`; the portal is for internal use only.

## 📱 Supported Browsers

- Chrome/Edge (desktop & mobile)
- Safari (iOS & macOS)
- Firefox

## 📄 License

Internal use — JCT Retail Group.
