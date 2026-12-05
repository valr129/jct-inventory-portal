// =========================================================================
// JCT SHARED UTILITIES — Loaded by ALL portal modules
// Edit once, applies everywhere.
// =========================================================================

// ---- Deployment-time config (env vars injected at build time) ----
const JCT_ENV = (() => {
  try {
    if (window.JCT_CONFIG && typeof window.JCT_CONFIG === "object") {
      return {
        SUPABASE_URL: window.JCT_CONFIG.SUPABASE_URL,
        SUPABASE_KEY: window.JCT_CONFIG.SUPABASE_KEY,
        LOGISTICS_API_URL: window.JCT_CONFIG.LOGISTICS_API_URL
      };
    }
  } catch (_) {}
  return null;
})();

const SUPABASE_URL = (JCT_ENV && JCT_ENV.SUPABASE_URL) || "https://pomqrlmmytveiyxpvjxw.supabase.co";
const SUPABASE_KEY = (JCT_ENV && JCT_ENV.SUPABASE_KEY) || "sb_publishable_KC3jp6hfDwN32aOcfIS2YQ_Lw57ewU4";
const LOGISTICS_API_URL = (JCT_ENV && JCT_ENV.LOGISTICS_API_URL) || "https://script.google.com/macros/s/AKfycbzJpqXpLcKu2Z-kNCGiH0dZ9bpbmqa_OIQ2cEPxcP2p9cfoFwxGb-C1c-M40W8YZ0oCxA/exec";

// ---- Storage keys ----
const SESSION_STORAGE_KEY = "TM_POS_USER_SESSION_2026";
const CACHE_PIN_VERIFY_KEY = "JCT_CACHE_PIN_VERIFY_2026";
const PIN_LOCKOUT_KEY = "JCT_PIN_LOCKOUT_2026";
const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_MINUTES = 15;

// ---- Namespaced shared defaults (avoids top-level const collisions across HTML modules) ----
// ---- Active year + POS ledger table (rolls over automatically each January) ----
// Override without code changes by setting ACTIVE_YEAR in jct-config.js.
const JCT_ACTIVE_YEAR = (() => {
  const forced = Number(window.JCT_CONFIG && window.JCT_CONFIG.ACTIVE_YEAR);
  if (Number.isFinite(forced) && forced >= 2000 && forced <= 2100) return forced;
  return new Date().getFullYear();
})();
const JCT_DSR_FALLBACK = "dsr";

window.JCT_YEAR = JCT_ACTIVE_YEAR;
window.JCT_DSR_FALLBACK = JCT_DSR_FALLBACK;
// One permanent ledger table for all years. Reports separate years with a Year filter.
window.JCT_DSR_TABLE = "dsr";

// Kept for backward compatibility with page code that awaits it.
window.jctYearReady = Promise.resolve("dsr");

// Keep the visible year in page titles in sync with the active year.
document.addEventListener("DOMContentLoaded", () => {
  try {
    document.title = document.title.replace(/\b2026\b/g, String(window.JCT_YEAR));
  } catch (_) {}
});

window.JCT_DEFAULTS = {
  CACHE_LOGISTICS_KEY: "JCT_CACHE_LOGISTICS_" + JCT_ACTIVE_YEAR,
  BRANCHES: ["SES MEGA", "SES GC", "AYALA", "SES CALOOCAN", "TMEI MEGA", "TMEI GC", "ONLINE", "SPS SAN PEDRO"],
  MOPS: ["CASH", "CREDIT CARD", "DEBIT CARD", "GCASH", "MAYA", "QRPH", "HOME CREDIT", "SALMON / BILLEASE", "BANK TRANSFER", "CHECK / VOUCHER", "FREEBIE / 0 TENDER"],
  BRANDS: ["SAMSUNG CLPHONES", "SAMSUNG TABLETS", "SAMSUNG WEARABLES", "SAMSUNG ACCS", "SAMSUNG CARE+", "PRE-ORDER", "MULTI-BRAND", "FREEBIE / FOC", "COLLECTION / AR"]
};

// ---- Role hierarchy ----
const ROLE_RANK = { STAFF: 1, MANAGER: 2, BOSS: 3, ADMIN: 4 };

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

// ---- Date / Manila timezone ----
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
  const yy = String(year == null ? (window.JCT_YEAR || new Date().getFullYear()) : year).slice(-2);
  return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    .map(m => m + " '" + yy);
}

function monthFromYmd(ymd) {
  const fallback = monthLabels(window.JCT_YEAR || new Date().getFullYear())[0];
  if (!ymd || ymd.length < 7) return fallback;
  const year = parseInt(ymd.slice(0, 4), 10);
  const idx = parseInt(ymd.slice(5, 7), 10) - 1;
  const labels = monthLabels(Number.isFinite(year) && year > 1900 ? year : (window.JCT_YEAR || new Date().getFullYear()));
  return labels[idx] || labels[0];
}

// Which calendar year a ledger row belongs to (date first, then the month label).
function rowYear(row) {
  const d = String((row && (row.sale_date || row.date)) || "");
  const byDate = d.match(/^(\d{4})-\d{2}/);
  if (byDate) return Number(byDate[1]);
  const byLabel = String((row && row.month) || "").match(/'(\d{2})\s*$/);
  return byLabel ? 2000 + Number(byLabel[1]) : null;
}

function availableYears(rows) {
  const years = new Set();
  (Array.isArray(rows) ? rows : []).forEach(r => {
    const y = rowYear(r);
    if (y) years.add(y);
  });
  years.add(window.JCT_YEAR || new Date().getFullYear());
  return Array.from(years).sort((a, b) => b - a);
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
  // Empty array [] means ZERO permissions (never fall back to "ALL")
  return arr.map(x => String(x || "").trim()).filter(Boolean);
}

function getLockedUserBranch(activeUser) {
  const b = String(activeUser?.branch || "").trim().toUpperCase();
  return (!b || b === "ALL") ? "" : b;
}

function getUserRole(activeUser) {
  return String(activeUser?.role || "STAFF").toUpperCase();
}

function isAdminOrBoss(activeUser) {
  const r = getUserRole(activeUser);
  return r === "ADMIN" || r === "BOSS";
}

function isAdminOnly(activeUser) {
  return getUserRole(activeUser) === "ADMIN";
}

function hasMinRole(activeUser, minRole) {
  return (ROLE_RANK[getUserRole(activeUser)] || 1) >= (ROLE_RANK[String(minRole || "STAFF").toUpperCase()] || 1);
}

function hasTreePermission(activeUser, permKey, allowedModulesCache) {
  if (isAdminOnly(activeUser)) return true;
  const mods = allowedModulesCache !== undefined ? allowedModulesCache : parseAllowedModules(activeUser?.allowed_modules);
  if (mods.includes("ALL")) return true;
  return mods.includes(permKey);
}

function hasModuleAccess(activeUser, slug, moduleTreePrefixes) {
  if (isAdminOnly(activeUser)) return true;
  const mods = parseAllowedModules(activeUser?.allowed_modules);
  if (mods.includes("ALL")) return true;
  const prefixes = moduleTreePrefixes && moduleTreePrefixes[slug];
  if (!prefixes) return true;
  return mods.some(k => prefixes.some(p => String(k).startsWith(p)));
}

function hasPermission(activeUser, permKey) {
  if (!activeUser) return false;
  if (String(activeUser.role || "").toUpperCase() === "ADMIN") return true;
  const mods = parseAllowedModules(activeUser.allowed_modules);
  if (mods.includes("ALL")) return true;
  return mods.includes(permKey);
}

// =========================================================================
// PIN BRUTE-FORCE LOCKOUT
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
// SUPABASE POSTGREST CLIENT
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

async function sbFetchAllPages(queryPath, maxPages = 50) {
  const PAGE_SIZE = 1000;
  const all = [];
  let from = 0;
  for (let p = 0; p < maxPages; p++) {
    const to = from + PAGE_SIZE - 1;
    const { data } = await sbFetch(queryPath, {
      method: "GET",
      headers: { "Range-Unit": "items", "Range": `${from}-${to}` }
    });
    const batch = Array.isArray(data) ? data : [];
    all.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return all;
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

async function verifyPin(pin) {
  const clean = String(pin || "").trim();
  if (!clean) return { ok: false, error: "Please enter your PIN." };
  if (!/^\d{6,}$/.test(clean)) return { ok: false, error: "PIN must be at least 6 numeric digits." };

  if (pinLockoutIsActive()) {
    return { ok: false, error: `Too many failed attempts. Try again in ${pinLockoutMinutesLeft()} minute(s).` };
  }

  try {
    const { data } = await sbFetch("rpc/verify_staff_pin", { method: "POST", body: { p_pin: clean } });
    if (Array.isArray(data) && data.length > 0) {
      const u = data[0];
      const userObj = {
        id: u.id,
        name: String(u.name || "").trim().toUpperCase(),
        role: String(u.role || "STAFF").trim().toUpperCase(),
        branch: String(u.branch || "ALL").trim().toUpperCase(),
        allowed_modules: parseAllowedModules(u.allowed_modules),
        pin: clean,
        source: "RPC"
      };
      writeCachedPinUser(clean, userObj);
      clearPinFailures();
      return { ok: true, source: "RPC", user: userObj };
    }
    recordPinFailure();
    return { ok: false, error: "Invalid or inactive PIN. Please check with Admin." };
  } catch (_) {
    try {
      const { data } = await sbFetch(`pos_users?select=id,name,pin,role,branch,allowed_modules,is_active&pin=eq.${encodeURIComponent(clean)}&is_active=eq.true&limit=1`);
      if (Array.isArray(data) && data.length > 0) {
        const u = data[0];
        const userObj = {
          id: u.id,
          name: String(u.name || "").trim().toUpperCase(),
          role: String(u.role || "STAFF").trim().toUpperCase(),
          branch: String(u.branch || "ALL").trim().toUpperCase(),
          allowed_modules: parseAllowedModules(u.allowed_modules),
          pin: clean,
          source: "SQL"
        };
        writeCachedPinUser(clean, userObj);
        clearPinFailures();
        return { ok: true, source: "SQL", user: userObj };
      }
      recordPinFailure();
      return { ok: false, error: "Invalid or inactive PIN. Please check with Admin." };
    } catch (err) {
      if (err.status === 404 || /pos_users|relation|schema cache/i.test(String(err.message || ""))) {
        const fb = FALLBACK_STARTER_USERS.find(u => u.pin === clean);
        if (fb) {
          clearPinFailures();
          return { ok: true, source: "FALLBACK", user: { ...fb } };
        }
        recordPinFailure();
        return { ok: false, error: "Invalid or inactive PIN. Please check with Admin." };
      }
      recordPinFailure();
      return { ok: false, error: "Sign-in failed: " + (err.message || "Network error") };
    }
  }
}

// =========================================================================
// ACCESS SESSION / HEARTBEAT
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

function sendAccessHeartbeat(accessSessionId, accessTimeInMs) {
  if (!accessSessionId) return;
  const nowIso = new Date().toISOString();
  const mins = round2((Date.now() - accessTimeInMs) / 60000);
  sbFetch(`site_access_logs?id=eq.${encodeURIComponent(accessSessionId)}`, {
    method: "PATCH",
    headers: { "Prefer": "return=minimal" },
    body: { last_seen: nowIso, duration_mins: mins, status: "ONLINE" }
  }).catch(() => {});
}

function stampAccessTimeOut(accessSessionId, accessTimeInMs, useKeepalive = true) {
  if (!accessSessionId) return;
  const nowIso = new Date().toISOString();
  const mins = round2((Date.now() - accessTimeInMs) / 60000);
  const headers = { "apikey": SUPABASE_KEY, "Content-Type": "application/json", "Prefer": "return=minimal" };
  if (SUPABASE_KEY.startsWith("eyJ")) headers["Authorization"] = "Bearer " + SUPABASE_KEY;
  try {
    fetch(`${SUPABASE_URL}/rest/v1/site_access_logs?id=eq.${encodeURIComponent(accessSessionId)}`, {
      method: "PATCH", keepalive: useKeepalive, headers,
      body: JSON.stringify({ last_seen: nowIso, time_out: nowIso, duration_mins: mins, status: "OFFLINE" })
    }).catch(() => {});
  } catch (_) {}
}

function handleSignOutToHome() {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(CACHE_PIN_VERIFY_KEY);
    sessionStorage.removeItem(PIN_LOCKOUT_KEY);
  } catch (_) {}
  window.location.href = "./index.html";
}

// =========================================================================
// FALLBACK USERS (shared default set)
// =========================================================================
const FALLBACK_STARTER_USERS = [
  { id: 1, name: "ADMIN (OWNER)", pin: "2026", role: "ADMIN", branch: "ALL", allowed_modules: ["ALL"] },
  { id: 2, name: "BOSS / EXECUTIVE", pin: "1001", role: "BOSS", branch: "ALL", allowed_modules: ["ALL"] },
  { id: 3, name: "SES MEGA STAFF", pin: "1111", role: "STAFF", branch: "SES MEGA", allowed_modules: ["ALL"] }
];