// =========================================================================
// JCT SHARED UTILITIES — Loaded by ALL portal modules
// Phase 1 Security Hardened (Bcrypt PINs, Server Lockout, RPC Config Writes)
// =========================================================================

// ---- Deployment-time config (env vars injected at build time) ----
const JCT_ENV = (() => {
  try {
    if (window.JCT_CONFIG && typeof window.JCT_CONFIG === "object") {
      return {
        SUPABASE_URL: window.JCT_CONFIG.SUPABASE_URL,
        SUPABASE_KEY: window.JCT_CONFIG.SUPABASE_KEY
      };
    }
  } catch (_) {}
  return null;
})();

const SUPABASE_URL = (JCT_ENV && JCT_ENV.SUPABASE_URL) || "https://pomqrlmmytveiyxpvjxw.supabase.co";
const SUPABASE_KEY = (JCT_ENV && JCT_ENV.SUPABASE_KEY) || "sb_publishable_KC3jp6hfDwN32aOcfIS2YQ_Lw57ewU4";

// ---- Storage keys ----
const SESSION_STORAGE_KEY = "TM_POS_USER_SESSION_2026";
const CACHE_PIN_VERIFY_KEY = "JCT_CACHE_PIN_VERIFY_2026";
const PIN_LOCKOUT_KEY = "JCT_PIN_LOCKOUT_2026";
const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_MINUTES = 15;

// ---- Active Year + one permanent DSR ledger table ----
window.JCT_YEAR = Number(window.JCT_CONFIG?.YEAR) || new Date().getFullYear();
window.JCT_DSR_FALLBACK = "dsr";
window.JCT_DSR_TABLE = window.JCT_CONFIG?.DSR_TABLE || "dsr";

// ---- Namespaced shared defaults ----
window.JCT_DEFAULTS = {
  // Versioned cache key: old sessions that still hold Google Sheet rows are
  // ignored now that Supabase is the only source of stock rows.
  CACHE_LOGISTICS_KEY: "JCT_CACHE_CLOUD_STOCK_2026",
  BRANCHES: ["SES MEGA", "SES GC", "AYALA", "SES CALOOCAN", "TMEI MEGA", "TMEI GC", "ONLINE", "SPS SAN PEDRO"],
  MOPS: ["CASH", "CREDIT CARD", "DEBIT CARD", "GCASH", "MAYA", "QRPH", "HOME CREDIT", "SALMON / BILLEASE", "BANK TRANSFER", "CHECK / VOUCHER", "FREEBIE / 0 TENDER"],
  BRANDS: ["SAMSUNG CLPHONES", "SAMSUNG TABLETS", "SAMSUNG WEARABLES", "SAMSUNG ACCS", "SAMSUNG CARE+", "PRE-ORDER", "MULTI-BRAND", "FREEBIE / FOC", "COLLECTION / AR"]
};

// ---- Reference & Config tables locked read-only by Query 11 ----
const LOCKED_CONFIG_TABLES = new Set([
  "pos_item_master", "pos_branches", "pos_mops", "pos_brands",
  "pos_banks", "pos_terms", "pos_frontliners",
  "pos_announcements", "pos_portal_links"
]);

// ---- Role hierarchy ----
const ROLE_RANK = { STAFF: 1, MANAGER: 2, ADMIN: 3, EXECUTIVE: 4, BOSS: 4 };

// ---- DOM helper ----
const $ = (id) => document.getElementById(id);

// ---- Formatting ----
const fmtPhp = (n) => "₱" + (Number(n) || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtCompactPhp = (n) => {
  const a = Math.abs(Number(n) || 0);
  if (a >= 1e6) return "₱" + (n / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return "₱" + (n / 1e3).toFixed(1) + "K";
  return fmtPhp(n);
};
const fmtInt = (n) => Math.round(Number(n) || 0).toLocaleString("en-PH");
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));

// ---- Link helpers ----
function isValidHref(href) {
  const v = String(href ?? "").trim();
  if (!v || v === "#") return false;
  if (/^(javascript|vbscript|data):/i.test(v)) return false;
  return /^https?:\/\//i.test(v) || /^\.?\/[a-z0-9_\-\/.]+/i.test(v) || /^[a-z0-9_\-]+\.html/i.test(v);
}
function isExternalHref(href) {
  return /^(https?:)?\/\//i.test(String(href ?? "").trim());
}

// =========================================================================
// CLOUD LOGISTICS ROW ADAPTERS
// -------------------------------------------------------------------------
// Home, Overview, Inventory and Purchase Order render PO/DR figures from the
// fixed column positions the legacy stock sheets used. Supabase is now the
// only source, so these adapters translate Supabase objects into that same
// positional layout. Keep the order stable: consumers read by index.
//   PO: 21 columns (0-20), DR: 20 columns (0-19).
// =========================================================================
function cloudPoRowToArray(p) {
  const qty = Number(p?.qty) || 0;
  const unitCost = Number(p?.unit_cost) || 0;
  const servedQty = Number(p?.served_qty) || 0;
  const balQty = (p?.bal_qty !== null && p?.bal_qty !== undefined && p?.bal_qty !== "")
    ? Number(p.bal_qty)
    : Math.max(0, qty - servedQty);
  return [
    p?.po_date || "",
    p?.month || monthFromYmd(p?.po_date),
    p?.branch || "",
    p?.po_no || "",
    p?.model_code || "",
    p?.variant || "",
    p?.model || p?.model_code || "",
    p?.color || "",
    p?.category || "",
    p?.line_type || "",
    Number(p?.srp) || 0,
    qty,
    unitCost,
    Number(p?.total_amt) || round2(qty * unitCost),
    servedQty,
    balQty,
    (p?.served_amt !== null && p?.served_amt !== undefined && p?.served_amt !== "")
      ? Number(p.served_amt)
      : round2(servedQty * unitCost),
    (p?.bal_amt !== null && p?.bal_amt !== undefined && p?.bal_amt !== "")
      ? Number(p.bal_amt)
      : round2(balQty * unitCost),
    String(p?.status || (balQty <= 0 ? "FULLY SERVED" : "UNSERVED")).trim().toUpperCase(),
    p?.remarks || "",
    p?.extra_status || ""
  ];
}

function cloudDrRowToArray(d) {
  const qty = (d?.qty !== null && d?.qty !== undefined && d?.qty !== "") ? Number(d.qty) : 1;
  return [
    d?.delivery_date || "",
    d?.month || monthFromYmd(d?.delivery_date),
    d?.source_tab || "SAMSUNG",
    d?.supplier || "SAMSUNG",
    d?.branch || "",
    d?.dr_no || "",
    d?.po_no || "",
    qty,
    d?.model || d?.exact_item_code || "",
    d?.variant || "",
    d?.color || "",
    d?.imei || "",
    d?.item_type || "SERIALIZED",
    d?.is_foc ? 1 : 0,
    Number(d?.unit_cost) || 0,
    Number(d?.line_cost) || 0,
    Number(d?.line_srp) || 0,
    d?.remarks || "",
    d?.exact_item_code || d?.model || "",
    d?.grouped_model_color || d?.model || d?.exact_item_code || ""
  ];
}

const emptyRow = (cols, msg = "No matching records.") =>
  `<tr><td colspan="${cols}" class="p-5 text-center text-slate-400 italic">${msg}</td></tr>`;

// ---- Debounce ----
function debounce(fn, ms = 180) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// ---- Toast ----
function toast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), 3600);
}

// ---- Clipboard (modern API with execCommand fallback) ----
async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    return true;
  } catch (_) { return false; }
}

function copyTextSafe(text, successMsg) {
  copyTextToClipboard(text).then(ok => {
    toast(ok ? (successMsg || "Copied!") : "Copy failed — please copy manually.");
  });
}

// ---- Icons ----
let _iconRaf = 0;
function refreshIcons() {
  if (_iconRaf) return;
  _iconRaf = requestAnimationFrame(() => {
    _iconRaf = 0;
    try { if (window.lucide && typeof window.lucide.createIcons === "function") window.lucide.createIcons(); } catch (_) {}
  });
}

// ---- Device detection ----
function detectDeviceType() {
  const ua = navigator.userAgent || "";
  return (/Mobi|Android|iPhone|iPad|iPod/i.test(ua) || window.innerWidth < 768) ? "Mobile" : "Desktop";
}

// ---- Date / Manila timezone / Multi-year helpers ----
function getManilaTodayStr() {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch (_) { return new Date().toISOString().slice(0, 10); }
}

function computeDaysAgo(ymd) {
  if (!ymd || ymd.length < 10) return 0;
  const todayMs = Date.parse(getManilaTodayStr() + "T00:00:00Z");
  const dtMs = Date.parse(ymd.slice(0, 10) + "T00:00:00Z");
  if (isNaN(todayMs) || isNaN(dtMs)) return 0;
  return Math.max(0, Math.round((todayMs - dtMs) / 86400000));
}

function shiftDateStr(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function monthLabels(year) {
  const yr2 = String(Number(year) || window.JCT_YEAR || new Date().getFullYear()).slice(-2);
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return names.map(m => `${m} '${yr2}`);
}

function monthFromYmd(ymd) {
  const yr = (ymd && ymd.length >= 4) ? Number(ymd.slice(0, 4)) : (window.JCT_YEAR || new Date().getFullYear());
  const labels = monthLabels(yr);
  if (!ymd || ymd.length < 7) return labels[0];
  const idx = parseInt(ymd.slice(5, 7), 10) - 1;
  return labels[idx] || labels[0];
}

function rowYear(r) {
  if (!r) return Number(window.JCT_YEAR) || new Date().getFullYear();
  if (typeof r.year === "number" && r.year >= 2000) return r.year;
  const d = String(r.sale_date || r.date || "").trim();
  if (/^\d{4}/.test(d)) return Number(d.slice(0, 4));
  const m = String(r.month || "").match(/'(\d{2})$/);
  if (m) return 2000 + Number(m[1]);
  return Number(window.JCT_YEAR) || new Date().getFullYear();
}

function availableYears(rows) {
  const set = new Set([Number(window.JCT_YEAR) || new Date().getFullYear()]);
  if (Array.isArray(rows)) {
    rows.forEach(r => {
      const y = rowYear(r);
      if (y >= 2020 && y <= 2100) set.add(y);
    });
  }
  return [...set].sort((a, b) => b - a);
}

// ---- IMEI normalization ----
function normalizeImeiKey(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (!s || s === "N/A" || s === "NONE" || s === "NIL" || s === "-") return "";
  const compact = s.replace(/[^A-Z0-9]/g, "");
  return (compact.length >= 5 && !/^0+$/.test(compact)) ? compact : "";
}

// ---- Reference number generator ----
function generateUniqueRef(prefix) {
  const ymd = getManilaTodayStr().replace(/-/g, "").slice(2, 8);
  let num = "";
  if (window.crypto && typeof window.crypto.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    window.crypto.getRandomValues(buf);
    num = String(100000 + (buf[0] % 900000));
  } else {
    num = String(Math.floor(100000 + Math.random() * 900000));
  }
  return `JCT-${prefix}-${ymd}-${num}`;
}

// ---- Branch-scoped PO number generator ----
// Format: "<ENTITY> <BRANCH CODE>-<8-digit sequence> <BRANCH SHORT NAME>"
// e.g. SES MEGA -> "JANBC 2-00000001 SES MG", SES GC -> "CABL 4-00000001 SES GC"
const PO_NUMBER_SCHEMES = new Map([
  ["SES MEGA", Object.freeze({ prefix: "JANBC", code: "2", suffix: "SES MG" })],
  ["SES GC", Object.freeze({ prefix: "CABL", code: "4", suffix: "SES GC" })],
  ["AYALA", Object.freeze({ prefix: "JANBC", code: "6", suffix: "SES AC" })],
  ["SES CALOOCAN", Object.freeze({ prefix: "CABL", code: "5", suffix: "SES NC" })],
  ["TMEI MEGA", Object.freeze({ prefix: "JANBC", code: "10", suffix: "TMEI MG" })],
  ["TMEI GC", Object.freeze({ prefix: "CABL", code: "11", suffix: "TMEI GC" })]
]);
const PO_BRANCH_ALIASES = new Map([
  ["SES MEGAMALL", "SES MEGA"],
  ["SES GRAND CENTRAL", "SES GC"],
  ["SES AYALA CIRCUIT", "AYALA"],
  ["SES AYALA", "AYALA"],
  ["SES NORTH CALOOCAN", "SES CALOOCAN"],
  ["TMEI MEGAMALL", "TMEI MEGA"],
  ["TMEI GRAND CENTRAL", "TMEI GC"]
]);

function normalizePoBranchKey(branch) {
  return String(branch || "").trim().toUpperCase().replace(/\s+/g, " ");
}

function getPoNumberScheme(branch) {
  const key = normalizePoBranchKey(branch);
  if (!key) return null;
  const canonical = PO_BRANCH_ALIASES.get(key) || key;
  return PO_NUMBER_SCHEMES.get(canonical) || null;
}

function extractPoSequence(poNo, scheme) {
  if (!scheme) return 0;
  const normalized = normalizePoBranchKey(poNo);
  if (!normalized) return 0;
  const suffixPattern = scheme.suffix.split(/\s+/).join("\\s+");
  const re = new RegExp(`^(?:${scheme.prefix}\\s+)?${scheme.code}\\s*-\\s*(\\d+)(?:\\s+${suffixPattern})?$`);
  const m = normalized.match(re);
  if (!m) return 0;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function generateNextPoNo(branch, existingPoNos) {
  const scheme = getPoNumberScheme(branch);
  if (!scheme) return "";
  const list = Array.isArray(existingPoNos) ? existingPoNos : [];
  let maxSeq = 0;
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    const val = (raw && typeof raw === "object") ? (raw.poNo ?? raw.po_no ?? "") : raw;
    const n = extractPoSequence(val, scheme);
    if (n > maxSeq) maxSeq = n;
  }
  const next = maxSeq + 1;
  return `${scheme.prefix} ${scheme.code}-${String(next).padStart(8, "0")} ${scheme.suffix}`;
}

// =========================================================================
// ACCESS CONTROL (shared across all modules)
// =========================================================================
function parseAllowedModules(raw) {
  if (raw === null || raw === undefined) return ["ALL"];
  let arr = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return ["ALL"];
    try { arr = JSON.parse(trimmed); } catch (_) { return ["ALL"]; }
  }
  if (!Array.isArray(arr)) return ["ALL"];
  return arr.map(x => String(x || "").trim()).filter(Boolean);
}

function isOwnerAccount(activeUser) {
  if (!activeUser) return false;
  // Owner identity is the account itself, never a permission checkbox.
  // sys_owner_tables and sys_master_setup are retired categories; leftover
  // values are inert and never unlock Owner powers or System Control.
  return Number(activeUser.id) === 1 ||
    /\bOWNER\b/.test(String(activeUser.name || "").toUpperCase());
}

// Role priority: Owner (identity) > EXECUTIVE > ADMIN > MANAGER > STAFF.
// System Control belongs only to the Owner and EXECUTIVE accounts.
// ADMIN/MANAGER/STAFF use exactly the modules granted in their access tree.
function isExecutive(activeUser) {
  return getUserRole(activeUser) === "EXECUTIVE";
}

function isOwnerOrExecutive(activeUser) {
  return isOwnerAccount(activeUser) || isExecutive(activeUser);
}

// Groups 1, 2 and 3 are visible to the Owner and EXECUTIVE only. The Executive
// never sees the Owner account itself (enforced by the users RPC).
function hasSystemControlGroupAccess(activeUser, group) {
  if (!isOwnerOrExecutive(activeUser)) return false;
  return group === "master" || group === "owner";
}

// User administration and access-tree editing: Owner and EXECUTIVE only.
function canManageUserAccessTrees(activeUser) {
  return isOwnerOrExecutive(activeUser);
}

function getLockedUserBranch(activeUser) {
  // The Owner is always global. Every other account (including EXECUTIVE) is
  // global only when its Assigned Branch is ALL, preserving branch scoping.
  if (isOwnerAccount(activeUser)) return "";
  const b = String(activeUser?.branch || "").trim().toUpperCase();
  return (!b || b === "ALL") ? "" : b;
}

function getUserRole(activeUser) {
  const role = String(activeUser?.role || "STAFF").toUpperCase();
  // Legacy cached sessions from before the BOSS -> EXECUTIVE rename.
  return role === "BOSS" ? "EXECUTIVE" : role;
}

function isAdminOrExecutive(activeUser) {
  return isAdminOnly(activeUser) || isExecutive(activeUser);
}

// "Admin tools" (live monitor, PIN-reset approvals, bulletin publishing) are
// available to ADMIN and to the higher Owner/EXECUTIVE accounts.
function isAdminOnly(activeUser) {
  return isOwnerOrExecutive(activeUser) || getUserRole(activeUser) === "ADMIN";
}

function hasMinRole(activeUser, minRole) {
  if (isOwnerAccount(activeUser)) return true;
  const target = String(minRole || "STAFF").toUpperCase();
  // A portal link saved with the old BOSS minimum still means Executive-level.
  const targetRank = ROLE_RANK[target === "BOSS" ? "EXECUTIVE" : target] || 1;
  return (ROLE_RANK[getUserRole(activeUser)] || 1) >= targetRank;
}

function hasTreePermission(activeUser, permKey, allowedModulesCache) {
  if (isOwnerOrExecutive(activeUser)) return true;
  const mods = allowedModulesCache !== undefined ? allowedModulesCache : parseAllowedModules(activeUser?.allowed_modules);
  if (mods.includes("ALL")) return true;
  return mods.includes(permKey);
}

function hasModuleAccess(activeUser, slug, moduleTreePrefixes) {
  if (isOwnerOrExecutive(activeUser)) return true;
  const mods = parseAllowedModules(activeUser?.allowed_modules);
  if (mods.includes("ALL")) return true;
  const prefixes = moduleTreePrefixes && moduleTreePrefixes[slug];
  if (!prefixes) return true;
  return mods.some(k => prefixes.some(p => String(k).startsWith(p)));
}

function hasPermission(activeUser, permKey) {
  if (!activeUser) return false;
  if (isOwnerOrExecutive(activeUser)) return true;
  const mods = parseAllowedModules(activeUser.allowed_modules);
  if (mods.includes("ALL")) return true;
  return mods.includes(permKey);
}

// Purchase Order: po_view is the gate, and po_create / po_receive imply it.
// A buyer or receiver who can raise or receive a PO must be able to see the
// PO list they work from, so the two rights can never exist without po_view.
const PO_VIEW_IMPLIED_BY = Object.freeze(["po_create", "po_receive"]);

function normalizeModuleList(raw) {
  const mods = parseAllowedModules(raw);
  if (mods.includes("ALL")) return ["ALL"];
  const set = new Set(mods);
  PO_VIEW_IMPLIED_BY.forEach(k => {
    if (set.has(k)) set.add("po_view");
  });
  return Array.from(set);
}

function canViewPo(activeUser) {
  if (!activeUser) return false;
  if (isOwnerOrExecutive(activeUser)) return true;
  const mods = normalizeModuleList(activeUser.allowed_modules);
  return mods.includes("ALL") || mods.includes("po_view");
}

// Home page content tools. These two are grantable from the access tree so an
// ADMIN can delegate them to a MANAGER without handing over an admin account.
// The monitor, branch check-in and PIN-reset queue stay role-gated.
function canManageBulletins(activeUser) {
  return isAdminOrExecutive(activeUser) || hasPermission(activeUser, "home_bulletins");
}

function canManagePortalLinks(activeUser) {
  return isAdminOnly(activeUser) || hasPermission(activeUser, "home_links");
}

// Mirrors the System Control page gate so the launcher and page agree.
// Only the Owner and EXECUTIVE accounts can open System Control. A module
// grant, ALL, sys_master_setup or the ADMIN role never opens it.
function canAccessSystemControlUser(activeUser) {
  return isOwnerOrExecutive(activeUser);
}

// =========================================================================
// PIN BRUTE-FORCE LOCKOUT (Client mirror + Server PostgreSQL lockout)
// =========================================================================
function pinLockoutIsActive() {
  try {
    const raw = sessionStorage.getItem(PIN_LOCKOUT_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.lockedUntil && Date.now() < parsed.lockedUntil) {
      return true;
    }
    sessionStorage.removeItem(PIN_LOCKOUT_KEY);
    return false;
  } catch (_) { return false; }
}

function pinLockoutMinutesLeft() {
  try {
    const raw = sessionStorage.getItem(PIN_LOCKOUT_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.lockedUntil) return 0;
    const leftMs = parsed.lockedUntil - Date.now();
    return Math.max(0, Math.ceil(leftMs / 60000));
  } catch (_) { return 0; }
}

function recordPinFailure() {
  try {
    const raw = sessionStorage.getItem(PIN_LOCKOUT_KEY);
    const parsed = raw ? JSON.parse(raw) : { attempts: 0, lockedUntil: 0 };
    const attempts = (parsed.attempts || 0) + 1;
    let lockedUntil = parsed.lockedUntil || 0;
    if (attempts >= PIN_MAX_ATTEMPTS) {
      lockedUntil = Date.now() + PIN_LOCKOUT_MINUTES * 60000;
    }
    sessionStorage.setItem(PIN_LOCKOUT_KEY, JSON.stringify({ attempts, lockedUntil }));
    return attempts;
  } catch (_) { return 0; }
}

function clearPinFailures() {
  try { sessionStorage.removeItem(PIN_LOCKOUT_KEY); } catch (_) {}
}

// =========================================================================
// SUPABASE POSTGREST CLIENT & PIN-CHECKED CONFIG RPC HELPERS
// =========================================================================
async function sbFetch(path, options = {}) {
  const headers = { "apikey": SUPABASE_KEY, "Accept": "application/json", ...(options.headers || {}) };
  if (SUPABASE_KEY.startsWith("eyJ")) headers["Authorization"] = "Bearer " + SUPABASE_KEY;
  const opts = { method: options.method || "GET", headers };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    opts.body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, opts);
  const text = await res.text();
  let parsed = null;
  if (text) { try { parsed = JSON.parse(text); } catch (_) { parsed = text; } }
  if (!res.ok) {
    const msg = (parsed && typeof parsed === "object" && (parsed.message || parsed.error || parsed.hint)) || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = parsed?.code || "";
    throw err;
  }
  return { data: parsed, headers: res.headers };
}

// =========================================================================
// PHASE 3b READ GUARD — app_read (17_phase3b_read_guard.sql)
// -------------------------------------------------------------------------
// The seven operational tables no longer accept direct anon SELECT. Their
// reads go through app_read with the active PIN or session token. While the
// matching SQL build has not been applied, the helper falls back to the
// legacy PostgREST path so a portal deploy can never outrun its migration.
// =========================================================================
const READ_GUARDED_TABLES = ["dsr", "stock_transfers", "physical_counts", "defective_units", "purchase_orders", "deliveries_received", "eod_reports", "pos_item_master"];

function getReadGuardTables() {
  const set = new Set(READ_GUARDED_TABLES);
  try {
    if (window.JCT_DSR_TABLE) set.add(String(window.JCT_DSR_TABLE).toLowerCase());
  } catch (_) {}
  return set;
}

function parseReadGuardPath(queryPath) {
  const raw = String(queryPath || "");
  const qIndex = raw.indexOf("?");
  const rawTable = (qIndex >= 0 ? raw.slice(0, qIndex) : raw).replace(/^\/+|\/+$/g, "").toLowerCase();
  if (!getReadGuardTables().has(rawTable)) return null;

  const params = new URLSearchParams(qIndex >= 0 ? raw.slice(qIndex + 1) : "");
  let columns = null;
  const select = params.get("select");
  if (select && select.trim() && select.trim() !== "*") {
    const parts = select.split(",").map(s => s.trim()).filter(Boolean);
    if (parts.length && !parts.includes("*")) columns = parts;
  }

  const filters = Object.create(null);
  const order = [];
  let limit = null;
  let offset = 0;

  for (const [key, value] of params.entries()) {
    if (key === "select") continue;
    if (key === "order") {
      value.split(",").forEach(part => {
        const bits = part.trim().split(".");
        const column = (bits[0] || "").trim();
        if (!column) return;
        const dir = /^desc$/i.test(bits[1] || "") ? "desc" : "asc";
        order.push({ column, dir });
      });
      continue;
    }
    if (key === "limit") { limit = Number(value) || null; continue; }
    if (key === "offset") { offset = Number(value) || 0; continue; }

    const dot = value.indexOf(".");
    const op = dot >= 0 ? value.slice(0, dot) : "eq";
    const val = dot >= 0 ? value.slice(dot + 1) : value;
    if (!filters[key]) filters[key] = Object.create(null);
    filters[key][op] = val;
  }

  return { table: rawTable, columns, filters, order, limit, offset };
}

// ---- High-volume paged reads ----------------------------------------------
// PostgREST (Supabase) caps a single response at 1000 rows, so every table
// larger than 1000 rows is read in 1000-row pages. Pages are fetched in small
// parallel waves (in order) and stitched back together in the exact order the
// query requested. The 1000-page ceiling is a runaway guard: 1,000,000 rows,
// far above the portal's current DSR / DR volume. Hitting it logs a warning
// instead of silently dropping data.
const SB_READ_PAGE_SIZE = 1000;
const SB_READ_WAVE_PAGES = 6;
const SB_READ_ALL_PAGES = 1000;
const SB_READ_MAX_INFLIGHT = 8;

let sbReadInFlight = 0;
const sbReadWaiters = [];

function sbReadAcquireSlot() {
  if (sbReadInFlight < SB_READ_MAX_INFLIGHT) {
    sbReadInFlight++;
    return Promise.resolve();
  }
  return new Promise(resolve => sbReadWaiters.push(resolve));
}

function sbReadReleaseSlot() {
  const next = sbReadWaiters.shift();
  if (next) next();
  else sbReadInFlight = Math.max(0, sbReadInFlight - 1);
}

async function sbReadWithSlot(fn) {
  await sbReadAcquireSlot();
  try {
    return await fn();
  } finally {
    sbReadReleaseSlot();
  }
}

function sbReadPageLimit(maxPages) {
  const n = Math.floor(Number(maxPages));
  if (!Number.isFinite(n) || n <= 0) return SB_READ_ALL_PAGES;
  return Math.min(n, SB_READ_ALL_PAGES);
}

async function sbCollectPageWaves(fetchPage, opts) {
  const pageSize = opts.pageSize;
  const maxPages = sbReadPageLimit(opts.maxPages);
  const maxRows = (opts.limit && opts.limit > 0) ? opts.limit : Infinity;
  const startOffset = Math.max(0, Number(opts.startOffset) || 0);
  const rows = [];
  let pagesDone = 0;
  let reachedEnd = false;
  let waveSize = 1;

  while (!reachedEnd && pagesDone < maxPages && rows.length < maxRows) {
    const rowsLeft = maxRows === Infinity ? Infinity : Math.max(1, maxRows - rows.length);
    const pagesByRows = maxRows === Infinity
      ? SB_READ_WAVE_PAGES
      : Math.max(1, Math.ceil(rowsLeft / pageSize));
    const waveCount = Math.min(waveSize, SB_READ_WAVE_PAGES, maxPages - pagesDone, pagesByRows);
    const offsets = [];
    for (let i = 0; i < waveCount; i++) {
      offsets.push(startOffset + (pagesDone + i) * pageSize);
    }

    const batches = await Promise.all(offsets.map(offset => fetchPage(offset)));
    for (let i = 0; i < batches.length; i++) {
      const batch = Array.isArray(batches[i]) ? batches[i] : [];
      const room = maxRows === Infinity ? batch.length : Math.max(0, maxRows - rows.length);
      if (room > 0) {
        if (batch.length > room) rows.push(...batch.slice(0, room));
        else rows.push(...batch);
      }
      if (batch.length < pageSize || rows.length >= maxRows) {
        reachedEnd = true;
        break;
      }
    }
    pagesDone += waveCount;
    if (!reachedEnd) waveSize = Math.min(SB_READ_WAVE_PAGES, waveSize * 2);
  }

  if (!reachedEnd && rows.length < maxRows && pagesDone >= maxPages) {
    console.warn(`[JCT] Read stopped at the safety cap of ${maxPages} pages (${maxPages * pageSize} rows). Increase SB_READ_ALL_PAGES if this table grows beyond that.`);
  }
  return rows;
}

async function sbFetchAllPagesLegacy(queryPath, maxPages = SB_READ_ALL_PAGES) {
  const pageSize = SB_READ_PAGE_SIZE;
  return sbCollectPageWaves(async (offset) => {
    const from = offset;
    const to = offset + pageSize - 1;
    return sbReadWithSlot(() => sbFetch(queryPath, {
      method: "GET",
      headers: { "Range-Unit": "items", "Range": `${from}-${to}` }
    }).then(({ data }) => Array.isArray(data) ? data : []));
  }, { pageSize, maxPages, limit: null, startOffset: 0 });
}

async function sbReadGuardedPages(spec, maxPages = SB_READ_ALL_PAGES) {
  const secret = getActivePin();
  if (!secret) return null;

  const pageSize = spec.limit ? Math.min(spec.limit, SB_READ_PAGE_SIZE) : SB_READ_PAGE_SIZE;
  let unsupported = false;
  const rows = await sbCollectPageWaves(async (offset) => {
    const r = await sbReadWithSlot(() => sbTryRpc("app_read", {
      p_secret: secret,
      p_table: spec.table,
      p_columns: spec.columns,
      p_filters: spec.filters,
      p_order: spec.order.length ? spec.order : null,
      p_limit: pageSize,
      p_offset: offset
    }));

    if (!r.supported) {
      unsupported = true;
      return [];
    }

    const data = r.data;
    if (data && data.ok === false) {
      const err = new Error(data.error || "Read rejected by the server.");
      err.rpcRejected = true;
      throw err;
    }
    return Array.isArray(data) ? data : [];
  }, { pageSize, maxPages, limit: spec.limit, startOffset: spec.offset });

  if (unsupported) return null;
  return spec.limit ? rows.slice(0, spec.limit) : rows;
}

async function sbFetchAllPages(queryPath, maxPages = SB_READ_ALL_PAGES) {
  const spec = parseReadGuardPath(queryPath);
  if (!spec) return sbFetchAllPagesLegacy(queryPath, maxPages);

  const secret = getActivePin();
  if (!secret) {
    // Pre-3b databases still allow the legacy read. Once 17 is applied this
    // fails closed (empty) and the page reloads after sign-in.
    try { return await sbFetchAllPagesLegacy(queryPath, maxPages); } catch (_) { return []; }
  }

  let guarded = null;
  try {
    guarded = await sbReadGuardedPages(spec, maxPages);
  } catch (err) {
    // A database build whose app_read predates this table (23_*.sql not run
    // yet). Keep the legacy read so deploy still cannot outrun migration.
    if (!/not readable through this endpoint/i.test(String(err && err.message || ""))) throw err;
    guarded = null;
  }
  if (guarded !== null) return guarded;

  // 17_*.sql not installed yet: keep the exact legacy behaviour.
  return sbFetchAllPagesLegacy(queryPath, maxPages);
}

// One permanent ledger table for all years. Reports split by the Year filter.
window.jctYearReady = Promise.resolve(window.JCT_DSR_TABLE);

// Home page content that an access-tree grant may write. Both tables are
// still writable by ADMIN/EXECUTIVE through the same RPC, so nothing changes
// for them.
const HOME_CONTENT_TABLES = Object.freeze(["pos_announcements", "pos_portal_links"]);

async function sbUpsertConfigRow(adminPin, tableName, pkValue, payload) {
  const tbl = String(tableName || "").toLowerCase();
  if (HOME_CONTENT_TABLES.includes(tbl)) {
    const home = await sbTryRpc("app_save_home_content", {
      p_secret: adminPin || "",
      p_table: tbl,
      p_pk: pkValue ? String(pkValue) : "",
      p_payload: payload || {}
    });
    if (home.supported) {
      const data = assertRpcOk(home.data);
      return (data && Object.prototype.hasOwnProperty.call(data, "id")) ? data.id : data;
    }
  }
  return sbAdminRpc("admin_upsert_config_row", "id", {
    p_admin_pin: adminPin || "",
    p_table_name: tableName,
    p_pk_value: pkValue ? String(pkValue) : "",
    p_payload: payload || {}
  });
}

async function sbDeleteConfigRow(adminPin, tableName, pkValue) {
  return sbAdminRpc("admin_delete_config_row", "deleted", {
    p_admin_pin: adminPin || "",
    p_table_name: tableName,
    p_pk_value: String(pkValue)
  });
}

// =========================================================================
// PHASE 2 WRITE GUARD — PIN-CHECKED SERVER RPCs
// -------------------------------------------------------------------------
// Every operational write goes through a SECURITY DEFINER RPC that verifies
// an active PIN and enforces its own lockout. While the matching SQL build
// (13_phase2_write_guard.sql) has not been applied yet, the helpers fall back
// to the legacy direct PostgREST calls so a portal deploy can never outrun
// its database migration.
// =========================================================================
// Returns the credential to send as p_pin / p_admin_pin: a session token when
// Phase 3a is live, otherwise the legacy PIN. Callers do not need to care.
function getActivePin() {
  try {
    const sess = readSharedHomeSession();
    if (sess && (sess.token || sess.pin)) return String(sess.token || sess.pin);
  } catch (_) {}
  try {
    const raw = sessionStorage.getItem(CACHE_PIN_VERIFY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.token || parsed.pin) && (Date.now() - (parsed.verifiedAt || 0)) < 600000) {
        return String(parsed.token || parsed.pin);
      }
    }
  } catch (_) {}
  return "";
}

function isMissingRpcError(err) {
  if (!err) return false;
  if (err.code === "PGRST202") return true;
  return err.status === 404 && /could not find the function|does not exist/i.test(String(err.message || ""));
}

async function sbTryRpc(fn, body) {
  try {
    const { data } = await sbFetch(`rpc/${fn}`, { method: "POST", body });
    return { supported: true, data };
  } catch (err) {
    if (isMissingRpcError(err)) return { supported: false, data: null };
    throw err;
  }
}

function assertRpcOk(data) {
  if (data && data.ok === false) {
    const err = new Error(data.error || "Write rejected by the server.");
    err.locked = Boolean(data.locked);
    err.rpcRejected = true;
    throw err;
  }
  return data || {};
}

// Admin RPCs: 12_admin_lockout.sql adds *_v2 wrappers that return {ok:...}
// so a wrong PIN is counted instead of rolled back. Old names still work
// until that SQL is applied.
async function sbAdminRpc(name, unwrapKey, body) {
  const r = await sbTryRpc(`${name}_v2`, body);
  if (!r.supported) {
    const { data } = await sbFetch(`rpc/${name}`, { method: "POST", body });
    return data;
  }
  const data = assertRpcOk(r.data);
  if (unwrapKey && Object.prototype.hasOwnProperty.call(data, unwrapKey)) return data[unwrapKey];
  return data;
}

async function sbAdminListUsers(pin) {
  const users = await sbAdminRpc("admin_list_users", "users", { p_admin_pin: pin || "" });
  return Array.isArray(users) ? users : [];
}

async function sbAdminSaveUser(pin, id, name, newPin, role, branch, isActive, allowedModules) {
  const body = {
    p_admin_pin: pin || "",
    p_id: Number(id) || 0,
    p_name: name,
    p_pin: newPin || "",
    p_role: role,
    p_branch: branch,
    p_is_active: Boolean(isActive),
    p_allowed_modules: normalizeModuleList(allowedModules || ["ALL"])
  };
  const savedId = await sbAdminRpc("admin_save_user", "id", body);
  return Number(savedId) || 0;
}

async function sbAdminDeleteUser(pin, id) {
  const deleted = await sbAdminRpc("admin_delete_user", "deleted", { p_admin_pin: pin || "", p_id: Number(id) });
  return Boolean(deleted);
}

async function sbAdminListResetRequests(pin, status) {
  const requests = await sbAdminRpc("admin_list_pin_reset_requests", "requests", {
    p_admin_pin: pin || "",
    p_status: status || "PENDING"
  });
  return Array.isArray(requests) ? requests : [];
}

async function sbAdminResolveResetRequest(pin, requestId, action, targetUserId, newPin, remarks) {
  const result = await sbAdminRpc("admin_resolve_pin_reset_request", "result", {
    p_admin_pin: pin || "",
    p_request_id: Number(requestId),
    p_action: action,
    p_target_user_id: targetUserId == null ? null : Number(targetUserId),
    p_new_pin: newPin || null,
    p_remarks: remarks || ""
  });
  return result || {};
}

// ---- Operational writes (PIN-checked, legacy fallback) ----
function sbDirectInsert(table, rows) {
  return sbFetch(table, { method: "POST", headers: { "Prefer": "return=minimal" }, body: rows });
}

function sbDirectPatchById(table, id, patch) {
  return sbFetch(`${table}?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Prefer": "return=minimal" },
    body: patch
  });
}

function sbDirectDeleteById(table, id) {
  return sbFetch(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
}

async function sbInsertRows(table, rows) {
  const list = Array.isArray(rows) ? rows : [rows];
  if (!list.length) return { ok: true, rows: 0 };
  const pin = getActivePin();
  if (!pin) return sbDirectInsert(table, list);
  const r = await sbTryRpc("app_insert_rows", { p_pin: pin, p_table: table, p_rows: list });
  if (!r.supported) return sbDirectInsert(table, list);
  return assertRpcOk(r.data);
}

async function sbWriteRow(table, id, patch) {
  const pin = getActivePin();
  if (!pin) return sbDirectPatchById(table, id, patch);
  const r = await sbTryRpc("app_write_row", {
    p_pin: pin,
    p_table: table,
    p_pk: id == null ? "" : String(id),
    p_payload: patch
  });
  if (!r.supported) return sbDirectPatchById(table, id, patch);
  return assertRpcOk(r.data);
}

async function sbUpdateIds(table, ids, patch) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean).map(String);
  if (!list.length) return { ok: true, rows: 0 };
  const pin = getActivePin();
  if (!pin) {
    for (const id of list) await sbDirectPatchById(table, id, patch);
    return { ok: true, rows: list.length };
  }
  const r = await sbTryRpc("app_update_rows_by_ids", { p_pin: pin, p_table: table, p_ids: list, p_payload: patch });
  if (!r.supported) {
    for (const id of list) await sbDirectPatchById(table, id, patch);
    return { ok: true, rows: list.length };
  }
  return assertRpcOk(r.data);
}

async function sbDeleteById(table, id) {
  const pin = getActivePin();
  if (!pin) return sbDirectDeleteById(table, id);
  const r = await sbTryRpc("app_delete_row", { p_pin: pin, p_table: table, p_pk: String(id) });
  if (!r.supported) return sbDirectDeleteById(table, id);
  return assertRpcOk(r.data);
}

// One receipt / one SI at a time (POS void). Empty p_txn_ref selects by SI.
async function sbUpdateSaleDoc(table, keys, patch) {
  const opts = keys || {};
  const pin = getActivePin();
  if (!pin) {
    const q = opts.txnRef
      ? `${table}?txn_ref=eq.${encodeURIComponent(opts.txnRef)}&status=neq.VOIDED`
      : `${table}?branch=eq.${encodeURIComponent(opts.branch || "")}&si=eq.${encodeURIComponent(opts.si || "")}&status=neq.VOIDED`;
    return sbFetch(q, { method: "PATCH", headers: { "Prefer": "return=minimal" }, body: patch });
  }
  const r = await sbTryRpc("app_update_sale_doc", {
    p_pin: pin,
    p_table: table,
    p_txn_ref: opts.txnRef || "",
    p_si: opts.si || "",
    p_branch: opts.branch || "",
    p_payload: patch
  });
  if (!r.supported) {
    const q = opts.txnRef
      ? `${table}?txn_ref=eq.${encodeURIComponent(opts.txnRef)}&status=neq.VOIDED`
      : `${table}?branch=eq.${encodeURIComponent(opts.branch || "")}&si=eq.${encodeURIComponent(opts.si || "")}&status=neq.VOIDED`;
    return sbFetch(q, { method: "PATCH", headers: { "Prefer": "return=minimal" }, body: patch });
  }
  return assertRpcOk(r.data);
}

// Admin backup restore. Returns null when the RPC is not installed yet so the
// caller can use the legacy upsert path.
async function sbRestoreRows(table, rows) {
  const list = Array.isArray(rows) ? rows : [rows];
  if (!list.length) return { ok: true, rows: 0 };
  const pin = getActivePin();
  if (!pin) return null;
  const r = await sbTryRpc("admin_restore_rows", { p_admin_pin: pin, p_table: table, p_rows: list });
  if (!r.supported) return null;
  return assertRpcOk(r.data);
}

// Admin/Executive access logsheet. Returns null when the RPC is not installed yet.
async function sbListAccessLogs(limit = 2000) {
  const pin = getActivePin();
  if (!pin) return null;
  const r = await sbTryRpc("list_access_logs", { p_pin: pin, p_limit: limit });
  if (!r.supported) return null;
  const data = assertRpcOk(r.data);
  return Array.isArray(data.logs) ? data.logs : [];
}

// =========================================================================
// SESSION & PIN AUTH
// =========================================================================
function readSharedHomeSession() {
  try {
    const rawLocal = localStorage.getItem(SESSION_STORAGE_KEY);
    if (rawLocal) return JSON.parse(rawLocal);
    const rawSess = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (rawSess) return JSON.parse(rawSess);
  } catch (_) {}
  return null;
}

function readCachedPinUser(pin) {
  try {
    const raw = sessionStorage.getItem(CACHE_PIN_VERIFY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.pin === pin && parsed.user && (Date.now() - (parsed.verifiedAt || 0)) < 600000) {
      return parsed.user;
    }
  } catch (_) {}
  return null;
}

function writeCachedPinUser(pin, user) {
  try {
    sessionStorage.setItem(CACHE_PIN_VERIFY_KEY, JSON.stringify({ pin, user, verifiedAt: Date.now() }));
  } catch (_) {}
}

// =========================================================================
// PHASE 3a — SESSION TOKEN (14_phase3_sessions.sql)
// -------------------------------------------------------------------------
// The PIN is exchanged once for a 12-hour token. From then on the token
// travels in the slot the PIN used to occupy (`activeUser.pin`), so no RPC
// call signature changed and an older build keeps working with a real PIN.
// The token is a bearer credential: the server stores only its SHA-256, it
// expires, and it dies on sign-out or when the user is deactivated.
// While 14_*.sql has not been applied, this falls back to verify_staff_pin
// and the caller keeps the raw PIN, which is exactly the old behaviour.
// =========================================================================
function describeAuthDevice() {
  try { return String(navigator.userAgent || "").slice(0, 80); } catch (_) { return ""; }
}

async function sbLoginSession(pin, device) {
  const clean = String(pin || "").trim();
  if (!clean) return { ok: false, error: "Please enter your PIN." };

  let r;
  try {
    r = await sbTryRpc("app_login", { p_pin: clean, p_device: device || describeAuthDevice() });
  } catch (err) {
    return { ok: false, network: true, error: err?.message || "Network error" };
  }

  if (!r.supported) {
    // Pre-3a database: keep the exact legacy behaviour.
    try {
      const { data } = await sbFetch("rpc/verify_staff_pin", { method: "POST", body: { p_pin: clean } });
      if (Array.isArray(data) && data.length > 0) {
        const u = data[0];
        return {
          ok: true,
          secret: clean,
          user: {
            id: u.id,
            name: String(u.name || "").trim().toUpperCase(),
            role: String(u.role || "STAFF").trim().toUpperCase(),
            branch: String(u.branch || "ALL").trim().toUpperCase(),
            allowed_modules: parseAllowedModules(u.allowed_modules),
            needs_pin_upgrade: Boolean(u.needs_pin_upgrade),
            pin: clean,
            source: "RPC"
          }
        };
      }
      return { ok: false, error: "Invalid or inactive PIN. Please check with Admin." };
    } catch (err) {
      return { ok: false, network: true, error: err?.message || "Network error" };
    }
  }

  const data = r.data || {};
  if (!data.ok) {
    return {
      ok: false,
      expired: Boolean(data.expired),
      locked: Boolean(data.locked),
      error: data.error || "Invalid or inactive PIN."
    };
  }

  const u = data.user || {};
  const secret = String(data.token || clean);
  return {
    ok: true,
    secret,
    expiresAt: data.expires_at || null,
    user: {
      id: u.id,
      name: String(u.name || "").trim().toUpperCase(),
      role: String(u.role || "STAFF").trim().toUpperCase(),
      branch: String(u.branch || "ALL").trim().toUpperCase(),
      allowed_modules: parseAllowedModules(u.allowed_modules),
      needs_pin_upgrade: Boolean(u.needs_pin_upgrade),
      // Legacy slot on purpose: every existing caller passes .pin to the RPCs.
      pin: secret,
      token: data.token || null,
      expires_at: data.expires_at || null,
      source: "RPC"
    }
  };
}

// Best-effort revocation on sign-out. keepalive so the request survives the
// redirect that immediately follows.
function sbRevokeSession(secret) {
  const clean = String(secret || "").trim();
  if (!/^[0-9a-f]{64}$/i.test(clean)) return;
  const headers = { "apikey": SUPABASE_KEY, "Content-Type": "application/json" };
  if (SUPABASE_KEY.startsWith("eyJ")) headers["Authorization"] = "Bearer " + SUPABASE_KEY;
  try {
    fetch(`${SUPABASE_URL}/rest/v1/rpc/app_logout`, {
      method: "POST",
      keepalive: true,
      headers,
      body: JSON.stringify({ p_secret: clean })
    }).catch(() => {});
  } catch (_) {}
}

async function verifyPin(pin) {
  const clean = String(pin || "").trim();
  if (!clean) return { ok: false, error: "Please enter your PIN." };

  if (pinLockoutIsActive()) {
    return { ok: false, error: `Too many failed attempts. Try again in ${pinLockoutMinutesLeft()} minute(s).` };
  }

  const res = await sbLoginSession(clean);

  if (res.ok) {
    writeCachedPinUser(res.secret, res.user);
    clearPinFailures();
    return { ok: true, source: "RPC", user: res.user };
  }

  if (res.locked || res.expired) return { ok: false, error: res.error };

  if (res.network) {
    recordPinFailure();
    return { ok: false, error: "Sign-in failed: " + (res.error || "Network error") };
  }

  recordPinFailure();
  return { ok: false, error: res.error || "Invalid or inactive PIN. Please check with Admin." };
}

// =========================================================================
// ACCESS SESSION / HEARTBEAT (Append-only site_access_logs + server RPC)
// =========================================================================
async function startAccessSession(activeUser, pageName) {
  if (!activeUser) return;
  const nowIso = new Date().toISOString();
  const accessSessionId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const accessTimeInMs = Date.now();
  try {
    await sbFetch("site_access_logs", {
      method: "POST",
      headers: { "Prefer": "return=minimal" },
      body: [{
        id: accessSessionId,
        user_id: activeUser.id || null,
        viewer_name: activeUser.name,
        role: activeUser.role,
        branch: getLockedUserBranch(activeUser) || activeUser.branch || "ALL",
        page_name: pageName,
        device_type: detectDeviceType(),
        time_in: nowIso,
        last_seen: nowIso,
        status: "ONLINE",
        duration_mins: 0
      }]
    });
  } catch (_) {}
  return { accessSessionId, accessTimeInMs };
}

function sendAccessHeartbeat(accessSessionId, _accessTimeInMs) {
  if (!accessSessionId) return;
  sbFetch("rpc/ping_access_session", {
    method: "POST",
    headers: { "Prefer": "return=minimal" },
    body: { p_session_id: accessSessionId, p_mark_offline: false }
  }).catch(() => {});
}

function stampAccessTimeOut(accessSessionId, _accessTimeInMs, useKeepalive = true) {
  if (!accessSessionId) return;
  const headers = { "apikey": SUPABASE_KEY, "Content-Type": "application/json", "Prefer": "return=minimal" };
  if (SUPABASE_KEY.startsWith("eyJ")) headers["Authorization"] = "Bearer " + SUPABASE_KEY;
  try {
    fetch(`${SUPABASE_URL}/rest/v1/rpc/ping_access_session`, {
      method: "POST",
      keepalive: useKeepalive,
      headers,
      body: JSON.stringify({ p_session_id: accessSessionId, p_mark_offline: true })
    }).catch(() => {});
  } catch (_) {}
}

function handleSignOutToHome() {
  // Phase 3a: revoke the server-side session before dropping local state.
  try { sbRevokeSession(getActivePin()); } catch (_) {}
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(CACHE_PIN_VERIFY_KEY);
    sessionStorage.removeItem(PIN_LOCKOUT_KEY);
  } catch (_) {}
  window.location.href = "./index.html";
}

// =========================================================================
// SHARED SESSION HELPERS
// =========================================================================