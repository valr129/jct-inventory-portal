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
├── supabase/            # SQL setup scripts (users/RPCs, dsr table, PIN reset)
├── _headers             # Cloudflare Pages security headers (CSP, etc.)
├── _redirects           # Cloudflare Pages SPA fallback
├── robots.txt           # Disallow all (internal portal)
├── wrangler.toml        # Cloudflare Pages project config
├── deploy.bat           # One-click deploy: commit + push + publish
├── build.js             # Build script to inject env vars
├── .env.example         # Environment variable template
└── README.md            # This file
```

Only the portal files (`*.html`, `css/`, `js/`, `vendor/`, `jct-*.js`,
`_headers`, `_redirects`, `robots.txt`) are published. `deploy.bat` stages
those into a temp folder and uploads just that, so `README.md`, `build.js`,
`deploy.bat`, `.env.example`, `supabase/` and config files stay off the web.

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
| `verify_staff_pin(p_pin text)` | PIN login |
| `admin_list_users(p_admin_pin text)` | System Control → Users list |
| `admin_save_user(...)` | System Control → add / edit user |
| `admin_delete_user(p_admin_pin text, p_id bigint)` | System Control → soft delete |

### One-shot setup (recommended)

1. Supabase Dashboard → **SQL Editor** → **New query**
2. Paste the whole of [`supabase/01_seed_users_and_rpcs.sql`](supabase/01_seed_users_and_rpcs.sql)
3. **Run**

That single script:

- creates `pos_users` (if missing) and adds any missing columns
- adds a unique index on `pin`
- seeds **ADMIN `2026`**, **BOSS `1001`**, **STAFF `1111`** (skips existing PINs)
- replaces `verify_staff_pin` with a table-backed version
- creates `admin_list_users`, `admin_save_user`, `admin_delete_user`
- guards user management so only an active **ADMIN** PIN can add/edit/delete
- prevents deactivating the last active admin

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
window.JCT_CONFIG = { ACTIVE_YEAR: 2027 };
```

### Tables

`dsr`, `stock_transfers`, `physical_counts`, `defective_units`,
`purchase_orders`, `deliveries_received`, `eod_reports`, `pos_users`,
`pos_item_master`, `pos_branches`, `pos_mops`, `pos_brands`, `pos_banks`,
`pos_terms`, `pos_frontliners`, `pos_announcements`, `pos_portal_links`,
`site_access_logs`

### Notes

- Empty tables are fine — KPIs simply show `0` until transactions exist.
- The portal still works without this script by using built-in fallback PINs,
  but System Control's user editor needs the RPCs above.
- The `anon` key is safe to ship; all write access to users goes through the
  `SECURITY DEFINER` RPCs, which enforce the ADMIN PIN check.


## 🔑 Default Credentials

| Role | PIN | Branch | Access |
|------|-----|--------|--------|
| ADMIN (Owner) | `2026` | ALL | Full access |
| BOSS / Executive | `1001` | ALL | Full access |
| SES MEGA Staff | `1111` | SES MEGA | Store-locked |

## 🛡️ Security Notes

- Supabase anon key is exposed client-side — Row Level Security (RLS) is the server-side backstop
- CSP allows `unsafe-inline`/`unsafe-eval` (required by the Tailwind runtime)
- PIN verification has brute-force lockout (5 failed attempts = 15 min lockout)
- All pages use `noindex, nofollow` robots meta tag
- Portal is designed for internal network use only

## 📱 Supported Browsers

- Chrome/Edge (desktop & mobile)
- Safari (iOS & macOS)
- Firefox

## 📄 License

Internal use — JCT Retail Group.
