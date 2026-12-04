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
├── jct-shared.js        # Shared utilities (auth, Supabase client, access control)
├── jct-config.js        # Auto-generated config (from env vars at build time)
├── _headers             # Netlify security headers (CSP, CORS, etc.)
├── robots.txt           # Disallow all (internal portal)
├── netlify.toml         # Netlify deployment config
├── vercel.json          # Vercel deployment config (alternative)
├── build.js             # Build script to inject env vars
├── .env.example         # Environment variable template
└── README.md            # This file
```

## 🚀 Quick Deploy

### Option A: Cloudflare Pages (Recommended)

1. Push this folder to a GitHub repository
2. Cloudflare Dashboard → **Pages → Create a project** → Connect your GitHub repo
3. **Build settings:**
   - Build command: leave empty (static site, no build step)
   - Build output directory: `.` (root folder)
4. Add environment variables: **Pages → Your Project → Settings → Environment variables** → Add:
   - `SUPABASE_URL` = your Supabase project URL
   - `SUPABASE_KEY` = your Supabase anon/public key
   - `LOGISTICS_API_URL` = your Google Apps Script webhook URL
5. Deploy! Cloudflare automatically reads `_headers` for security headers and `_redirects` for SPA fallback.

### Option B: Netlify

1. Push this folder to a GitHub repository
2. Connect the repo to Netlify
3. In Netlify dashboard: **Site settings → Environment variables**, add:
   - `SUPABASE_URL` = your Supabase project URL
   - `SUPABASE_KEY` = your Supabase anon/public key
   - `LOGISTICS_API_URL` = your Google Apps Script webhook URL
4. Deploy! Netlify reads `_headers` automatically for security headers.

### Option C: Vercel

1. Push to GitHub, connect to Vercel
2. Add the same 3 environment variables in **Project settings → Environment Variables**
3. Deploy! `vercel.json` handles routing and headers.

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

Run these SQL queries in your Supabase SQL Editor (in order):

**Query 01: Enable extensions**
```sql
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
```

**Query 02: Staff PIN verification RPC**
```sql
CREATE OR REPLACE FUNCTION rpc_verify_staff_pin(p_pin TEXT)
RETURNS TABLE (id INT, name TEXT, role TEXT, branch TEXT, allowed_modules JSONB)
LANGUAGE plpgsql AS $$
BEGIN
  RETURN QUERY
  SELECT id, name, role, branch, allowed_modules
  FROM pos_users
  WHERE pin = p_pin AND is_active = true;
END;
$$;
```

**Query 03: User management RPCs** (for System Control)
```sql
-- admin_list_users
CREATE OR REPLACE FUNCTION rpc_admin_list_users(p_admin_pin TEXT)
RETURNS TABLE (id INT, name TEXT, role TEXT, branch TEXT, allowed_modules JSONB, is_active BOOLEAN)
LANGUAGE plpgsql AS $$
BEGIN
  RETURN QUERY SELECT * FROM pos_users WHERE is_active = true;
END;
$$;

-- admin_save_user
CREATE OR REPLACE FUNCTION rpc_admin_save_user(
  p_admin_pin TEXT, p_id INT, p_name TEXT, p_pin TEXT,
  p_role TEXT, p_branch TEXT, p_is_active BOOLEAN, p_allowed_modules JSONB
) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  UPDATE pos_users SET name = p_name, pin = p_pin, role = p_role,
    branch = p_branch, is_active = p_is_active, allowed_modules = p_allowed_modules
  WHERE id = p_id;
END;
$$;

-- admin_delete_user
CREATE OR REPLACE FUNCTION rpc_admin_delete_user(p_admin_pin TEXT, p_id INT)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  UPDATE pos_users SET is_active = false WHERE id = p_id;
END;
$$;
```

**Query 04: Core tables** (`dsr_2026`, `stock_transfers`, `physical_counts`, `defective_units`, `purchase_orders`, `deliveries_received`, `eod_reports`, `pos_users`, `pos_item_master`, `pos_branches`, `pos_mops`, `pos_brands`, `pos_banks`, `pos_terms`, `pos_frontliners`, `pos_announcements`, `pos_portal_links`, `site_access_logs`)

**Query 05: Row Level Security** — Enable RLS on all tables and create policies for authenticated access.

**Query 06: Seed data** — Insert starter users (ADMIN pin `2026`, BOSS pin `1001`, STAFF pin `1111`).

**Query 07: Materialized views / functions** (optional, for performance)

**Query 08: Storage bucket** `portal-attachments` for PDF/image uploads.

## 🔑 Default Credentials

| Role | PIN | Branch | Access |
|------|-----|--------|--------|
| ADMIN (Owner) | `2026` | ALL | Full access |
| BOSS / Executive | `1001` | ALL | Full access |
| SES MEGA Staff | `1111` | SES MEGA | Store-locked |

## 🛡️ Security Notes

- Supabase anon key is exposed client-side — Row Level Security (RLS) is the server-side backstop
- CSP allows `unsafe-inline`/`unsafe-eval` (required for Tailwind CDN runtime)
- PIN verification has brute-force lockout (5 failed attempts = 15 min lockout)
- All pages use `noindex, nofollow` robots meta tag
- Portal is designed for internal network use only

## 📱 Supported Browsers

- Chrome/Edge (desktop & mobile)
- Safari (iOS & macOS)
- Firefox

## 📄 License

Internal use — JCT Retail Group.
