# JCT Inventory & Sales Control — 2026 Command Center

Multi-module retail operations portal for JANBC • CABL • TITANIUM (8 branches).
Static HTML portal connecting to Supabase PostgreSQL + Google Apps Script logistics.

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
`.env.example`, `supabase/` and config files stay off the web. Unknown paths
return a real 404 (there is no SPA catch-all `_redirects` file).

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
4. Add environment variables: `SUPABASE_URL`, `SUPABASE_KEY`, `LOGISTICS_API_URL`

A Git-connected project publishes the whole output directory, so the dev
files above would become publicly downloadable. The one-click `deploy.bat`
path avoids that.

### Option D: Local Testing

```bash
# 1. Copy env template
cp .env.example .env

# 2. Edit .env with your actual values
# (use your text editor to fill in SUPABASE_URL, SUPABASE_KEY, LOGISTICS_API_URL)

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
| `admin_list_users(p_admin_pin text)` | System Control → Users list (never returns PINs) |
| `admin_save_user(p_admin_pin, p_id int, …)` | System Control → add / edit user |
| `admin_delete_user(p_admin_pin text, p_id int)` | System Control → delete user |
| `admin_upsert_config_row(p_admin_pin, p_table_name, p_pk_value, p_payload)` | Save reference/config tables |
| `admin_delete_config_row(p_admin_pin, p_table_name, p_pk_value)` | Delete reference/config rows |
| `ping_access_session(p_session_id, p_mark_offline)` | Access-log heartbeat |
| `register_pos_frontliner(p_name, p_branch)` | Auto-register a frontliner on sale |
| `submit_pin_reset_request(p_staff_name, p_branch, p_contact_note)` | Staff PIN reset request |
| `admin_list_pin_reset_requests(p_admin_pin, p_status)` | Admin reset queue |
| `admin_resolve_pin_reset_request(…)` | Approve / cancel a reset request |

### Fresh install (two scripts, run in order)

1. Supabase Dashboard → **SQL Editor** → **New query**
2. Paste the whole of [`supabase/01_seed_users_and_rpcs.sql`](supabase/01_seed_users_and_rpcs.sql) and **Run**
3. Paste the whole of [`supabase/11_phase1_security_hardening.sql`](supabase/11_phase1_security_hardening.sql) and **Run**
4. Optional, if you use the PIN reset UI: [`supabase/10_pin_reset_requests.sql`](supabase/10_pin_reset_requests.sql)

`01_…sql` only creates the enum/table and seeds the three starter accounts when
`pos_users` is empty. `11_…sql` is the single source of truth for all RPCs: it
hashes every PIN with bcrypt, scrubs the plaintext column, adds the server-side
lockout table, makes `site_access_logs` append-only, and locks the reference
tables to read-only.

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
- The `anon` key is safe to ship only as far as RLS allows. In Phase 1 the
  reference/config tables and `pos_users` are locked down; the transactional
  tables (`dsr`, `purchase_orders`, …) are still readable with the anon key and
  are the Phase 2 item.


## 🔑 Default Credentials (fresh install only)

| Role | PIN | Branch | Access |
|------|-----|--------|--------|
| ADMIN (Owner) | `202600` | ALL | Full access |
| BOSS / Executive | `100100` | ALL | Full access |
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
- `site_access_logs` is append-only for `anon`; heartbeats go through
  `ping_access_session`.
- Reference/config tables are read-only for `anon`; saves go through
  `admin_upsert_config_row` / `admin_delete_config_row`.
- CSP is `'self'` except Google Fonts + Supabase + Apps Script;
  `'unsafe-eval'` is still required by the vendored Tailwind runtime.
- Known Phase 2 items: admin RPCs share the same 4–8 digit PIN space without
  their own lockout; transactional tables are still anon-readable; PINs live in
  browser storage while signed in. Cloudflare Access or Supabase Auth is the
  next step.
- All pages emit `noindex, nofollow`; the portal is for internal use only.

## 📱 Supported Browsers

- Chrome/Edge (desktop & mobile)
- Safari (iOS & macOS)
- Firefox

## 📄 License

Internal use — JCT Retail Group.
