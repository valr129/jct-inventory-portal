// =========================================================================
// CONFIG — MODULE 2: INVENTORY CONTROL (PHASE 1 HARDENED & PROTOTYPE-SAFE)
// =========================================================================
const CURRENT_PAGE_NAME = "Inventory Module";
const CACHE_LOGISTICS_KEY = (window.JCT_DEFAULTS && window.JCT_DEFAULTS.CACHE_LOGISTICS_KEY) || "JCT_CACHE_LOGISTICS_2026";
const CACHE_INV_SNAP_KEY = "JCT_CACHE_INV_SNAP_" + (window.JCT_YEAR || new Date().getFullYear());

const TAB_PERM_MAP = {
  soh:       ["inv_soh"],
  transfer:  ["inv_req_transfer", "inv_approve_transfer", "inv_receive_transfer"],
  pcount:    ["inv_pcount"],
  compare:   ["inv_compare"],
  age:       ["inv_age"],
  defective: ["inv_defective"],
  reorder:   ["inv_soh"],
  items:     ["inv_item_upload"]
};

const FALLBACK_BRANCHES = [
  { name: "SES MEGA", shortLabel: "SES MEGA" },
  { name: "SES GC", shortLabel: "SES GC" },
  { name: "AYALA", shortLabel: "AYALA" },
  { name: "SES CALOOCAN", shortLabel: "SES CAL" },
  { name: "TMEI MEGA", shortLabel: "TMEI MEGA" },
  { name: "TMEI GC", shortLabel: "TMEI GC" },
  { name: "ONLINE", shortLabel: "ONLINE" },
  { name: "SPS SAN PEDRO", shortLabel: "SAN PEDRO" }
];
const CARE_PLUS_RE = /(^|[\s\-\/(])(SAMSUNG\s*CARE\s*(\+|PLUS)?|CARE\+|SC\+|S-?CARE\s*(\+|PLUS)?)($|[\s\-\/)])/i;

const state = {
  activeUser: null,
  accessSessionId: "",
  accessTimeInMs: 0,
  heartbeatTimer: null,
  branches: [...FALLBACK_BRANCHES],
  delivRows: [],
  sbDelivRows: [],
  salesRows: [],
  transfersRows: [],
  pcountRows: [],
  defectiveRows: [],
  pendingPcRows: [],
  pendingPcFileName: "",
  itemMasterRows: [],
  skuLookupList: [],
  skuCatalog: Object.create(null),
  imeiCatalog: Object.create(null),
  inStockSerials: [],
  skuMatrixList: [],
  stockAlerts: [],
  nextTrRef: "",
  nextPcRef: "",
  nextDefRef: "",
  armedDeleteKey: "",
  pendingRejectTransferId: "",
  activeTab: "soh",
  sohSearch: "",
  sohStatusFilter: "IN_STOCK",
  transferSearch: "",
  transferStatusFilter: "ALL",
  pcountLogSearch: "",
  defSearch: "",
  ageTier: "SELL_FIRST",
  ageBranch: "ALL",
  ageSearch: "",
  cmpBranch: "ALL",
  cmpPcStart: "",
  cmpPcEnd: "",
  cmpSohStart: "",
  cmpSohEnd: "",
  cmpVarianceFilter: "ALL",
  isSyncing: false,
  reorderLeadTime: 7,
  reorderSafetyDays: 3,
  reorderLookbackDays: 30,
  reorderSuggestions: [],
  pendingItemRows: [],
  pendingItemErrors: [],
  pendingItemFileName: ""
};
const getBranchNames = () => state.branches.map(b => (typeof b === "string" ? b : b.name)).filter(Boolean);

function isTabAllowed(tabName) {
  // Default-deny: a tab that is not listed in TAB_PERM_MAP stays hidden. That
  // way a new tab added to the HTML is never exposed to every account until
  // someone deliberately grants it.
  const req = TAB_PERM_MAP[tabName];
  if (!req) return false;
  return req.some(k => hasPermission(state.activeUser, k));
}

function applyInventoryPermissions() {
  let firstAllowedTab = "";
  document.querySelectorAll(".inv-tab").forEach(btn => {
    const t = btn.dataset.tab;
    const allowed = isTabAllowed(t);
    btn.classList.toggle("hidden", !allowed);
    if (!allowed) {
      $("tab-" + t)?.classList.add("hidden");
    } else if (!firstAllowedTab) {
      firstAllowedTab = t;
    }
  });

  if (!firstAllowedTab) {
    $("invNavBar")?.classList.add("hidden");
    document.querySelectorAll(".inv-panel").forEach(p => p.classList.add("hidden"));
    $("noInvAccessNotice")?.classList.remove("hidden");
    return;
  }

  $("invNavBar")?.classList.remove("hidden");
  $("noInvAccessNotice")?.classList.add("hidden");

  if (!isTabAllowed(state.activeTab)) {
    switchTab(firstAllowedTab);
  } else {
    switchTab(state.activeTab);
  }

  const canReqTransfer = hasPermission(state.activeUser, "inv_req_transfer");
  $("transferRequestCard")?.classList.toggle("hidden", !canReqTransfer);
  if ($("transferLedgerCard")) {
    $("transferLedgerCard").className = canReqTransfer
      ? "lg:col-span-7 bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 space-y-3"
      : "lg:col-span-12 bg-white rounded-2xl p-4 sm:p-5 border border-slate-200 space-y-3";
  }
}

function refreshNextInvRefs() {
  state.nextTrRef = generateUniqueRef("TRF");
  state.nextPcRef = generateUniqueRef("PC");
  state.nextDefRef = generateUniqueRef("DEF");
  if ($("nextTrRefBadge")) $("nextTrRefBadge").textContent = state.nextTrRef;
  if ($("nextPcRefBadge")) $("nextPcRefBadge").textContent = state.nextPcRef;
  if ($("nextDefRefBadge")) $("nextDefRefBadge").textContent = state.nextDefRef;
}

function setPill(mode, text) {
  const pill = $("syncPill"), dot = $("syncDot"), lbl = $("syncText");
  if (!pill || !dot || !lbl) return;
  lbl.textContent = text;
  const styles = {
    live:    ["bg-emerald-50 text-emerald-700 border-emerald-200", "bg-emerald-500"],
    syncing: ["bg-teal-50 text-teal-700 border-teal-200", "bg-teal-500 animate-pulse"],
    err:     ["bg-rose-50 text-rose-700 border-rose-200", "bg-rose-500"]
  };
  const [pCls, dCls] = styles[mode] || styles.syncing;
  pill.className = "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold border " + pCls;
  dot.className = "w-1.5 h-1.5 rounded-full " + dCls;
}

// =========================================================================
// SESSION & PHASE 1 BCRYPT PIN AUTH
// =========================================================================
async function verifyHomeSessionPin(pin) {
  const clean = String(pin || "").trim();
  if (!clean) return null;
  // Phase 3a: PIN -> session token, or re-validate an existing token.
  const res = await sbLoginSession(clean);
  if (res.ok) {
    writeCachedPinUser(res.secret, res.user);
    return res.user;
  }
  if (res.network) return "OFFLINE_TRUST";
  return null;
}

function applyVerifiedUserToUi(user) {
  user.allowed_modules = parseAllowedModules(user.allowed_modules);
  state.activeUser = user;
  const locked = getLockedUserBranch(state.activeUser);
  $("userUidLabel").textContent = locked ? `${user.name} • ${locked}` : `${user.name} • ${user.role}`;
  $("btnSignOut")?.classList.remove("hidden");

  if (locked) {
    state.ageBranch = locked;
    state.cmpBranch = locked;
  }
  applyInventoryPermissions();
}

async function initInheritedSession() {
  const saved = readSharedHomeSession();
  if (saved && saved.pin) {
    const cachedUser = readCachedPinUser(saved.pin) || (saved.name ? {
      id: saved.id || null,
      name: String(saved.name).toUpperCase(),
      role: String(saved.role || "STAFF").toUpperCase(),
      branch: String(saved.branch || "ALL").toUpperCase(),
      allowed_modules: parseAllowedModules(saved.allowed_modules),
      pin: saved.pin
    } : null);

    if (cachedUser) {
      applyVerifiedUserToUi(cachedUser);
      verifyHomeSessionPin(saved.pin).then(verified => {
        if (verified && verified !== "OFFLINE_TRUST") {
          applyVerifiedUserToUi(verified);
          try {
            const updatedPayload = JSON.stringify({
              id: verified.id,
              name: verified.name,
              role: verified.role,
              branch: verified.branch,
              allowed_modules: verified.allowed_modules,
              pin: verified.pin,
              verifiedAt: Date.now()
            });
            if (localStorage.getItem(SESSION_STORAGE_KEY)) localStorage.setItem(SESSION_STORAGE_KEY, updatedPayload);
            else sessionStorage.setItem(SESSION_STORAGE_KEY, updatedPayload);
          } catch (_) {}
        } else if (verified === null) {
          handleSignOutToHome();
        }
      }).catch(() => {});
      startAccessSession();
      return true;
    }

    const verified = await verifyHomeSessionPin(saved.pin);
    if (verified && verified !== "OFFLINE_TRUST") {
      applyVerifiedUserToUi(verified);
      startAccessSession();
      return true;
    }
  }

  $("authGuardOverlay")?.classList.remove("hidden");
  return false;
}

function handleSignOutToHome() {
  stampAccessTimeOut(false);
  if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(CACHE_PIN_VERIFY_KEY);
  } catch (_) {}
  window.location.href = "./index.html";
}

async function startAccessSession() {
  if (!state.activeUser) return;
  const nowIso = new Date().toISOString();
  state.accessSessionId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  state.accessTimeInMs = Date.now();
  try {
    await sbFetch("site_access_logs", {
      method: "POST",
      headers: { "Prefer": "return=minimal" },
      body: [{
        id: state.accessSessionId,
        user_id: state.activeUser.id || null,
        viewer_name: state.activeUser.name,
        role: state.activeUser.role,
        branch: getLockedUserBranch(state.activeUser) || state.activeUser.branch || "ALL",
        page_name: CURRENT_PAGE_NAME,
        device_type: detectDeviceType(),
        time_in: nowIso,
        last_seen: nowIso,
        status: "ONLINE",
        duration_mins: 0
      }]
    });
  } catch (_) {}
  if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
  state.heartbeatTimer = setInterval(() => {
    if (document.visibilityState === "visible") sendAccessHeartbeat();
  }, 45000);
}

// Phase 1 Hardened: append-only site_access_logs updated via narrow server RPC
function sendAccessHeartbeat() {
  if (!state.accessSessionId) return;
  sbFetch("rpc/ping_access_session", {
    method: "POST",
    headers: { "Prefer": "return=minimal" },
    body: { p_session_id: state.accessSessionId, p_mark_offline: false }
  }).catch(() => {});
}

function stampAccessTimeOut(useKeepalive = true) {
  if (!state.accessSessionId) return;
  const headers = { "apikey": SUPABASE_KEY, "Content-Type": "application/json", "Prefer": "return=minimal" };
  if (SUPABASE_KEY.startsWith("eyJ")) headers["Authorization"] = "Bearer " + SUPABASE_KEY;
  try {
    fetch(`${SUPABASE_URL}/rest/v1/rpc/ping_access_session`, {
      method: "POST",
      keepalive: useKeepalive,
      headers,
      body: JSON.stringify({ p_session_id: state.accessSessionId, p_mark_offline: true })
    }).catch(() => {});
  } catch (_) {}
}

// =========================================================================
// STALE-WHILE-REVALIDATE CACHE & DATA LOADERS
// =========================================================================
function hydrateFromCache() {
  try {
    const logRaw = sessionStorage.getItem(CACHE_LOGISTICS_KEY);
    if (logRaw) {
      const logCache = JSON.parse(logRaw);
      if (Array.isArray(logCache.delivRows)) state.delivRows = logCache.delivRows;
    }
    const invRaw = sessionStorage.getItem(CACHE_INV_SNAP_KEY);
    if (invRaw) {
      const snap = JSON.parse(invRaw);
      if (Array.isArray(snap.branches) && snap.branches.length) {
        state.branches = snap.branches.map(b => typeof b === "string" ? { name: b, shortLabel: b } : b);
      }
      if (Array.isArray(snap.sbDelivRows)) state.sbDelivRows = snap.sbDelivRows;
      if (Array.isArray(snap.salesRows)) state.salesRows = snap.salesRows;
      if (Array.isArray(snap.transfersRows)) state.transfersRows = snap.transfersRows;
      if (Array.isArray(snap.pcountRows)) state.pcountRows = snap.pcountRows;
      if (Array.isArray(snap.defectiveRows)) state.defectiveRows = snap.defectiveRows;
      if (Array.isArray(snap.itemMasterRows)) state.itemMasterRows = snap.itemMasterRows;

      buildSkuLookupCatalog();
      const computed = computeSystemSohSnapshot("", "");
      state.skuMatrixList = computed.skuList;
      state.inStockSerials = computed.inStockSerials;
      state.imeiCatalog = computed.imeiToInfo;

      populateFormSelects();
      renderHealthKpis();
      renderSohTab();
      renderTransfersTab();
      renderPCountsTab();
      renderCompareTab();
      renderAgeTrackerTab();
      renderDefectiveTab();
      calcReorderSuggestions();
      renderReorderSuggestions();
    }
  } catch (_) {}
}

function persistInventoryCache() {
  try {
    sessionStorage.setItem(CACHE_INV_SNAP_KEY, JSON.stringify({
      ts: Date.now(),
      branches: state.branches,
      sbDelivRows: state.sbDelivRows,
      salesRows: state.salesRows,
      transfersRows: state.transfersRows,
      pcountRows: state.pcountRows,
      defectiveRows: state.defectiveRows,
      itemMasterRows: state.itemMasterRows
    }));
  } catch (_) {}
}

async function loadBranches() {
  try {
    const { data } = await sbFetch("pos_branches?select=name,short_label,sort_order&is_active=eq.true&order=sort_order.asc,name.asc");
    if (Array.isArray(data) && data.length) {
      state.branches = data.map(b => ({
        name: String(b.name || "").trim().toUpperCase(),
        shortLabel: String(b.short_label || b.name || "").trim().toUpperCase()
      })).filter(b => b.name);
    }
  } catch (_) {}
}

async function loadLogisticsDeliveries(forceSheetRefresh = false) {
  const url = forceSheetRefresh ? `${LOGISTICS_API_URL}?refresh=1` : LOGISTICS_API_URL;
  const res = await fetch(url, { method: "GET", redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  state.delivRows = Array.isArray(json?.delivRows) ? json.delivRows : [];
  try {
    const prev = JSON.parse(sessionStorage.getItem(CACHE_LOGISTICS_KEY) || "{}");
    sessionStorage.setItem(CACHE_LOGISTICS_KEY, JSON.stringify({
      ts: Date.now(),
      poRows: prev.poRows || (Array.isArray(json?.poRows) ? json.poRows : []),
      delivRows: state.delivRows
    }));
  } catch (_) {}
}

async function loadSupabaseTables() {
  if (window.jctYearReady) {
    try { await window.jctYearReady; } catch (_) {}
  }
  const DSR_TABLE = window.JCT_DSR_TABLE || window.JCT_DSR_FALLBACK || "dsr";
  const [salesRaw, trRaw, pcRaw, defRaw, sbDrRaw, imRaw] = await Promise.all([
    sbFetchAllPages(DSR_TABLE + "?select=sale_date,branch,brand,model,grouped_model,qty,imei,imei_key,track_mode,doc_type,status&status=neq.VOIDED&order=sale_date.asc,created_at_ms.asc", 50).catch(() => []),
    sbFetchAllPages("stock_transfers?select=*&order=transfer_date.asc,created_at_ms.asc", 20).catch(() => []),
    sbFetchAllPages("physical_counts?select=*&order=count_date.desc,created_at_ms.desc", 20).catch(() => []),
    sbFetchAllPages("defective_units?select=*&order=reported_date.desc,created_at_ms.desc", 10).catch(() => []),
    sbFetchAllPages("deliveries_received?select=*&order=delivery_date.asc", 20).catch(() => []),
    sbFetchAllPages("pos_item_master?select=*&is_active=eq.true&order=exact_item_code.asc", 10).catch(() => [])
  ]);

  state.itemMasterRows = Array.isArray(imRaw) ? imRaw : [];

  state.sbDelivRows = sbDrRaw.map(d => [
    d.delivery_date, d.month, d.source_tab || "SAMSUNG", d.supplier || "SAMSUNG", d.branch,
    d.dr_no, d.po_no || "", d.qty || 1, d.model || d.exact_item_code, d.variant || "", d.color || "",
    d.imei || "", d.item_type || "SERIALIZED", d.is_foc ? 1 : 0, d.unit_cost || 0, d.line_cost || 0,
    d.line_srp || 0, d.remarks || "", d.exact_item_code, d.grouped_model_color || d.model || d.exact_item_code
  ]);

  state.salesRows = salesRaw.map(r => {
    const qty = r.qty !== null && r.qty !== undefined && r.qty !== "" ? Number(r.qty) : 1;
    const track = String(r.track_mode || "").toUpperCase();
    const docType = String(r.doc_type || "SALES INVOICE").toUpperCase();
    const status = String(r.status || "ACTIVE").toUpperCase();
    const isSplit = track === "SPLIT_PAYMENT" || qty === 0;
    const brand = String(r.brand || "").toUpperCase();
    const model = String(r.model || "").toUpperCase();
    const imeiKey = r.imei_key || normalizeImeiKey(r.imei);
    return {
      date: String(r.sale_date || "").trim(),
      branch: String(r.branch || "").trim().toUpperCase(),
      brand, model,
      grouped: String(r.grouped_model || model).trim().toUpperCase(),
      qty: Number.isFinite(qty) ? qty : 0,
      docType, status, imeiKey,
      isSerialized: Boolean(!isSplit && imeiKey && Math.abs(qty) === 1),
      isPhysical: Boolean(!isSplit && docType !== "COLLECTION / AR" && status !== "CONVERTED" && qty !== 0 && !CARE_PLUS_RE.test(brand + " " + model))
    };
  });

  state.transfersRows = trRaw.map(t => ({
    id: t.id,
    txnRef: String(t.txn_ref || t.id).trim().toUpperCase(),
    date: String(t.transfer_date || "").trim(),
    fromBranch: String(t.from_branch || "").trim().toUpperCase(),
    toBranch: String(t.to_branch || "").trim().toUpperCase(),
    code: String(t.exact_item_code || "").trim().toUpperCase(),
    grouped: String(t.grouped_model || t.exact_item_code || "").trim().toUpperCase(),
    imei: String(t.imei || "").trim().toUpperCase(),
    imeiKey: t.imei_key || normalizeImeiKey(t.imei),
    qty: Number(t.qty) || 1,
    status: String(t.status || "COMPLETED").trim().toUpperCase(),
    requestedBy: String(t.requested_by || t.created_by || "").trim().toUpperCase(),
    approverName: String(t.approver_name || "").trim().toUpperCase(),
    approvedBy: String(t.approved_by || "").trim().toUpperCase(),
    approvedAtMs: Number(t.approved_at_ms) || 0,
    receivedBy: String(t.received_by || "").trim().toUpperCase(),
    receivedAtMs: Number(t.received_at_ms) || 0,
    rejectReason: String(t.reject_reason || "").trim(),
    notes: String(t.notes || "").trim(),
    createdBy: String(t.created_by || "").trim()
  }));

  state.pcountRows = pcRaw.map(p => ({
    id: p.id,
    txnRef: String(p.txn_ref || p.id).trim().toUpperCase(),
    fileName: String(p.file_name || "").trim(),
    date: String(p.count_date || "").trim(),
    branch: String(p.branch || "").trim().toUpperCase(),
    code: String(p.exact_item_code || "").trim().toUpperCase(),
    grouped: String(p.grouped_model || p.exact_item_code || "").trim().toUpperCase(),
    imei: String(p.imei || "").trim().toUpperCase(),
    imeiKey: p.imei_key || normalizeImeiKey(p.imei),
    countedQty: Number(p.counted_qty) || 0,
    countedBy: String(p.counted_by || "").trim(),
    remarks: String(p.remarks || "").trim()
  }));

  state.defectiveRows = defRaw.map(d => ({
    id: d.id,
    txnRef: String(d.txn_ref || d.id).trim().toUpperCase(),
    date: String(d.reported_date || "").trim(),
    branch: String(d.branch || "").trim().toUpperCase(),
    code: String(d.exact_item_code || "").trim().toUpperCase(),
    grouped: String(d.grouped_model || d.exact_item_code || "").trim().toUpperCase(),
    imei: String(d.imei || "").trim().toUpperCase(),
    imeiKey: d.imei_key || normalizeImeiKey(d.imei),
    qty: Number(d.qty) || 1,
    issue: String(d.issue_desc || "").trim(),
    status: String(d.status || "DEFECTIVE - ON HAND").trim().toUpperCase(),
    rma: String(d.rma_ref || "").trim().toUpperCase(),
    reportedBy: String(d.reported_by || "").trim()
  }));
}

function buildSkuLookupCatalog() {
  const map = Object.create(null);
  state.itemMasterRows.forEach(m => {
    const code = String(m.exact_item_code || "").trim().toUpperCase();
    if (!code) return;
    map[code] = {
      code,
      grouped: String(m.grouped_model_color || code).trim().toUpperCase(),
      brand: String(m.brand || "SAMSUNG ACCS").trim().toUpperCase(),
      trackType: String(m.track_type || "NON-SERIALIZED").trim().toUpperCase(),
      fromMaster: true
    };
  });

  const allDelivs = [...state.delivRows, ...state.sbDelivRows];
  allDelivs.forEach(r => {
    if (!Array.isArray(r) || !r[0]) return;
    const code = String(r[18] || r[8] || "").trim().toUpperCase();
    if (!code || map[code]) return;
    const grouped = String(r[19] || r[8] || code).trim().toUpperCase();
    const qty = Number(r[7]) || 1;
    map[code] = {
      code,
      grouped,
      brand: String(r[3] || r[2] || "SAMSUNG").trim().toUpperCase(),
      trackType: String(r[12] || (qty <= 1 ? "SERIALIZED" : "NON-SERIALIZED")).trim().toUpperCase(),
      fromMaster: false
    };
  });

  state.skuCatalog = map;
  state.skuLookupList = Object.values(map).sort((a, b) => a.code.localeCompare(b.code));
}

function attachInvSkuDropdown(inputEl, dropdownEl, onPickItem) {
  if (!inputEl || !dropdownEl) return;

  const renderList = () => {
    const q = inputEl.value.trim().toUpperCase();
    const matches = (q
      ? state.skuLookupList.filter(it => it.code.includes(q) || it.grouped.includes(q) || it.brand.includes(q))
      : state.skuLookupList
    ).slice(0, 35);

    if (!matches.length) {
      dropdownEl.innerHTML = `<div class="px-3 py-2 text-[11px] text-slate-400 italic">No matching SKU in Item Master — keep typing custom code.</div>`;
    } else {
      dropdownEl.innerHTML = matches.map(it => {
        const tBadge = it.trackType === "NON-SERIALIZED"
          ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[9px] font-extrabold">NON-SER</span>`
          : `<span class="px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 text-[9px] font-bold">${esc(it.trackType)}</span>`;
        return `<button type="button" data-invsku="${esc(it.code)}" class="inv-sku-opt w-full px-3 py-2 text-left hover:bg-indigo-50 flex items-center justify-between gap-2 cursor-pointer">
          <div class="min-w-0">
            <div class="font-mono font-extrabold text-indigo-700 truncate">${esc(it.code)}</div>
            <div class="text-[10px] text-slate-600 truncate">${esc(it.grouped)} • ${esc(it.brand)}</div>
          </div>
          ${tBadge}
        </button>`;
      }).join("");

      dropdownEl.querySelectorAll(".inv-sku-opt").forEach(btn => {
        btn.addEventListener("mousedown", e => e.preventDefault());
        btn.addEventListener("click", () => {
          const picked = state.skuCatalog[btn.dataset.invsku];
          if (picked) {
            inputEl.value = picked.code;
            onPickItem(picked);
          }
          dropdownEl.classList.add("hidden");
        });
      });
    }
    dropdownEl.classList.remove("hidden");
  };

  inputEl.addEventListener("focus", renderList);
  inputEl.addEventListener("input", renderList);
  inputEl.addEventListener("blur", () => setTimeout(() => dropdownEl.classList.add("hidden"), 150));
}

// =========================================================================
// SYSTEM SOH & FIFO ENGINE (NULL-PROTOTYPE SAFE — ZERO PROTOTYPE COLLISION)
// =========================================================================
function computeSystemSohSnapshot(startDate = "", endDate = "") {
  const branchNames = getBranchNames();
  const skuMap = Object.create(null);
  const imeiToInfo = Object.create(null);

  const makeBranchBucket = () => {
    const byBr = Object.create(null);
    branchNames.forEach(b => {
      byBr[b] = { deliv: 0, transferNet: 0, sold: 0, defective: 0 };
    });
    return byBr;
  };

  const ensureSku = (code, grouped) => {
    const c = String(code || "").trim().toUpperCase();
    if (!c) return null;
    if (!skuMap[c]) {
      skuMap[c] = {
        code: c,
        grouped: grouped || c,
        deliv: 0,
        transferNet: 0,
        sold: 0,
        defective: 0,
        costSum: 0,
        byBranch: makeBranchBucket()
      };
    }
    if (!skuMap[c].byBranch) skuMap[c].byBranch = makeBranchBucket();
    return skuMap[c];
  };

  const ensureBranchCell = (skuObj, branchName) => {
    const b = String(branchName || "").trim().toUpperCase();
    if (!b) return null;
    if (!skuObj.byBranch[b]) {
      skuObj.byBranch[b] = { deliv: 0, transferNet: 0, sold: 0, defective: 0 };
    }
    return skuObj.byBranch[b];
  };

  const imeiCurrBranch = Object.create(null);
  const inTransitImeiMap = Object.create(null);
  const pendingTransferImeiMap = Object.create(null);

  state.transfersRows.forEach(t => {
    if (endDate && t.date > endDate) return;
    if (!t.imeiKey) return;
    if (t.status === "COMPLETED" && t.toBranch) {
      imeiCurrBranch[t.imeiKey] = t.toBranch;
      delete inTransitImeiMap[t.imeiKey];
      delete pendingTransferImeiMap[t.imeiKey];
    } else if (t.status === "IN_TRANSIT") {
      inTransitImeiMap[t.imeiKey] = t;
      delete pendingTransferImeiMap[t.imeiKey];
    } else if (t.status === "PENDING_APPROVAL") {
      pendingTransferImeiMap[t.imeiKey] = t;
    }
  });

  const soldImeiStatus = Object.create(null);
  const reservedImeiSet = new Set();
  state.salesRows.forEach(s => {
    if (endDate && s.date > endDate) return;
    if (!s.isSerialized || !s.imeiKey) return;
    if (s.docType === "RESERVATION SLIP") {
      if (s.status === "ACTIVE") reservedImeiSet.add(s.imeiKey);
    } else {
      const isSold = !(s.docType === "SALES RETURN" || s.qty < 0);
      soldImeiStatus[s.imeiKey] = isSold;
      if (isSold) reservedImeiSet.delete(s.imeiKey);
    }
  });

  const defectiveImeiSet = new Set();
  state.defectiveRows.forEach(d => {
    if (d.status === "RESOLVED") return;
    if (endDate && d.date > endDate) return;
    if (d.imeiKey) defectiveImeiSet.add(d.imeiKey);
  });

  const seenDrImeis = new Set();
  const inStockSerials = [];
  const allDelivRows = [...state.delivRows, ...state.sbDelivRows];

  allDelivRows.forEach(r => {
    if (!Array.isArray(r) || !r[0]) return;
    const drDate = String(r[0] || "").trim();
    if (startDate && drDate < startDate) return;
    if (endDate && drDate > endDate) return;

    const lineCost = Number(r[15]) || 0;
    const isFoc = Boolean(Number(r[13]) === 1);
    if (isFoc) return;

    const origBr = String(r[4] || "").trim().toUpperCase();
    const qty = Number(r[7]) || 0;
    const imei = String(r[11] || "").trim().toUpperCase();
    const imeiKey = normalizeImeiKey(imei);
    const itemType = String(r[12] || (qty <= 1 ? "SERIALIZED" : "NON-SERIALIZED")).toUpperCase();
    const code = String(r[18] || r[8] || "").trim().toUpperCase();
    const grouped = String(r[19] || r[8] || code).trim().toUpperCase();
    const unitCost = Number(r[14]) || (qty > 0 ? round2(lineCost / qty) : 0);
    const currBr = (imeiKey && imeiCurrBranch[imeiKey]) ? imeiCurrBranch[imeiKey] : origBr;

    if (imeiKey && itemType === "SERIALIZED") {
      if (seenDrImeis.has(imeiKey)) return;
      seenDrImeis.add(imeiKey);
      const inTr = inTransitImeiMap[imeiKey];
      const pendTr = pendingTransferImeiMap[imeiKey];
      const unitStatus = inTr
        ? `IN TRANSIT (${inTr.fromBranch} → ${inTr.toBranch})`
        : (pendTr
          ? `PENDING TRANSFER (${pendTr.toBranch})`
          : (reservedImeiSet.has(imeiKey) ? "RESERVED" : "AVAILABLE"));

      imeiToInfo[imeiKey] = { imei, code, grouped, branch: inTr ? inTr.fromBranch : currBr, drDate, unitCost, unitStatus };

      if (!soldImeiStatus[imeiKey] && !defectiveImeiSet.has(imeiKey) && !inTr) {
        const ageDays = computeDaysAgo(drDate);
        inStockSerials.push({
          imei, imeiKey, code, grouped, branch: currBr, drDate,
          ageDays,
          daysUntil6Mo: 180 - ageDays,
          unitCost,
          unitStatus
        });
      }
    }

    const s = ensureSku(code, grouped);
    if (!s) return;
    s.deliv += qty;
    s.costSum = round2(s.costSum + lineCost);
    const cell = ensureBranchCell(s, origBr);
    if (cell) cell.deliv += qty;
  });

  state.transfersRows.forEach(t => {
    if (startDate && t.date < startDate) return;
    if (endDate && t.date > endDate) return;
    if (t.status !== "COMPLETED" && t.status !== "IN_TRANSIT") return;
    const code = (t.imeiKey && imeiToInfo[t.imeiKey]) ? imeiToInfo[t.imeiKey].code : t.code;
    const s = ensureSku(code, t.grouped);
    if (!s || !t.fromBranch || !t.toBranch) return;
    const fromCell = ensureBranchCell(s, t.fromBranch);
    const toCell = ensureBranchCell(s, t.toBranch);
    if (fromCell) fromCell.transferNet -= t.qty;
    if (t.status === "COMPLETED" && toCell) {
      toCell.transferNet += t.qty;
    }
  });

  state.salesRows.forEach(s => {
    if (!s.isPhysical) return;
    if (startDate && s.date < startDate) return;
    if (endDate && s.date > endDate) return;
    const code = (s.imeiKey && imeiToInfo[s.imeiKey]) ? imeiToInfo[s.imeiKey].code : s.model;
    const entry = ensureSku(code, s.grouped);
    if (!entry) return;
    entry.sold += s.qty;
    const cell = ensureBranchCell(entry, s.branch);
    if (cell) cell.sold += s.qty;
  });

  state.defectiveRows.forEach(d => {
    if (d.status === "RESOLVED") return;
    if (startDate && d.date < startDate) return;
    if (endDate && d.date > endDate) return;
    const code = (d.imeiKey && imeiToInfo[d.imeiKey]) ? imeiToInfo[d.imeiKey].code : d.code;
    const entry = ensureSku(code, d.grouped);
    if (!entry) return;
    entry.defective += d.qty;
    const cell = ensureBranchCell(entry, d.branch);
    if (cell) cell.defective += d.qty;
  });

  const skuList = Object.values(skuMap).map(s => {
    const branchSoh = Object.create(null);
    let totalSellable = 0;
    branchNames.forEach(b => {
      const c = s.byBranch[b] || { deliv: 0, transferNet: 0, sold: 0, defective: 0 };
      const bSoh = c.deliv + c.transferNet - c.sold - c.defective;
      branchSoh[b] = bSoh;
      totalSellable += bSoh;
    });
    const avgCost = s.deliv > 0 ? round2(s.costSum / s.deliv) : 0;
    return { ...s, soh: totalSellable, avgCost, sohCost: round2(Math.max(0, totalSellable) * avgCost), branchSoh };
  }).sort((a, b) => b.soh - a.soh);

  inStockSerials.sort((a, b) => b.ageDays - a.ageDays);
  return { skuMap, skuList, inStockSerials, imeiToInfo };
}

async function syncAllInventory(forceRefresh = false) {
  if (state.isSyncing) return;
  state.isSyncing = true;
  $("syncIcon")?.classList.add("spin");
  $("btnSyncLabel").textContent = "Syncing...";
  setPill("syncing", "Syncing Live Inventory...");

  try {
    await Promise.all([loadBranches(), loadLogisticsDeliveries(forceRefresh), loadSupabaseTables()]);
    persistInventoryCache();
    buildSkuLookupCatalog();
    const snap = computeSystemSohSnapshot("", "");
    state.skuMatrixList = snap.skuList;
    state.inStockSerials = snap.inStockSerials;
    state.imeiCatalog = snap.imeiToInfo;

    populateFormSelects();
    refreshNextInvRefs();
    renderHealthKpis();
    generateStockAlerts();
    renderSohTab();
    renderTransfersTab();
    renderPCountsTab();
    renderCompareTab();
    renderAgeTrackerTab();
    renderDefectiveTab();
    calcReorderSuggestions();
    renderReorderSuggestions();

    const hhmm = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    setPill("live", `Live • ${hhmm} (${fmtInt(state.inStockSerials.length)} Serials)`);
    if (forceRefresh) toast("Inventory, Transfers, P.Count & Aging synced!");
  } catch (err) {
    console.error("Inventory sync error:", err);
    setPill("err", "Sync Warning");
    if (forceRefresh) toast("Sync failed: " + (err.message || "Error"));
  } finally {
    state.isSyncing = false;
    $("syncIcon")?.classList.remove("spin");
    $("btnSyncLabel").textContent = "Sync Live";
  }
}

// =========================================================================
// POPULATE FORM DROPDOWNS & HEALTH KPIS
// =========================================================================
function populateFormSelects() {
  const branchNames = getBranchNames();
  const locked = getLockedUserBranch(state.activeUser);
  const optsHtml = branchNames.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
  const allOptsHtml = `<option value="ALL">All ${branchNames.length} Branches</option>` + optsHtml;

  if ($("trFrom")) {
    $("trFrom").innerHTML = optsHtml;
    if (locked) {
      $("trFrom").value = locked;
      $("trFrom").disabled = true;
    } else {
      $("trFrom").disabled = false;
      if (!branchNames.includes($("trFrom").value)) $("trFrom").value = branchNames[0] || "SES MEGA";
    }
  }
  if ($("trTo")) {
    const fromVal = $("trFrom")?.value || "";
    const toChoices = branchNames.filter(b => b !== fromVal);
    $("trTo").innerHTML = (toChoices.length ? toChoices : branchNames).map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
  }

  ["pcBranch", "defBranch"].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.innerHTML = optsHtml;
    if (locked) { el.value = locked; el.disabled = true; }
    else { el.disabled = false; if (!branchNames.includes(el.value)) el.value = branchNames[0] || "SES MEGA"; }
  });

  ["cmpBranch", "fAgeBranch"].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.innerHTML = allOptsHtml;
    if (locked) { el.value = locked; el.disabled = true; }
    else { el.disabled = false; el.value = id === "cmpBranch" ? state.cmpBranch : state.ageBranch; }
  });
}

function renderHealthKpis() {
  const locked = getLockedUserBranch(state.activeUser);
  let sellableSoh = 0, sohCost = 0;

  state.skuMatrixList.forEach(s => {
    if (locked) {
      const bSoh = (s.branchSoh && s.branchSoh[locked]) || 0;
      sellableSoh += bSoh;
      sohCost = round2(sohCost + Math.max(0, bSoh) * s.avgCost);
    } else {
      sellableSoh += s.soh;
      sohCost = round2(sohCost + s.sohCost);
    }
  });

  const scopedSerials = locked
    ? state.inStockSerials.filter(u => u.branch === locked)
    : state.inStockSerials;
  const near6Mo = scopedSerials.filter(u => u.ageDays >= 150 && u.ageDays < 180).length;
  const over6Mo = scopedSerials.filter(u => u.ageDays >= 180).length;

  const activeDefective = state.defectiveRows
    .filter(d => d.status !== "RESOLVED" && (!locked || d.branch === locked))
    .reduce((s, d) => s + d.qty, 0);

  const scopedTransfers = state.transfersRows.filter(t => !locked || t.fromBranch === locked || t.toBranch === locked);
  const pendingTr = scopedTransfers.filter(t => t.status === "PENDING_APPROVAL").length;
  const inTransitTr = scopedTransfers.filter(t => t.status === "IN_TRANSIT").length;

  $("kpiSellableSoh").textContent = fmtInt(sellableSoh);
  $("kpiSohCost").textContent = `Est. Cost: ${fmtCompactPhp(sohCost)}`;
  $("kpiNear6Mo").textContent = fmtInt(near6Mo);
  $("kpiOver6Mo").textContent = fmtInt(over6Mo);
  $("kpiDefective").textContent = fmtInt(activeDefective);
  $("kpiTransfers").textContent = fmtInt(scopedTransfers.length);
  $("kpiTransfersSub").textContent = `${fmtInt(pendingTr)} pending • ${fmtInt(inTransitTr)} in transit`;
}

// =========================================================================
// AUTO REORDER SUGGESTIONS ENGINE (PROTOTYPE-SAFE & PER-BRANCH ACCURATE)
// =========================================================================
function calcReorderSuggestions() {
  const locked = getLockedUserBranch(state.activeUser);
  const leadTime = Math.max(1, Number(state.reorderLeadTime) || 7);
  const safetyDays = Math.max(0, Number(state.reorderSafetyDays) || 3);
  const lookbackDays = Math.max(7, Number(state.reorderLookbackDays) || 30);
  const cutoffDate = shiftDateStr(getManilaTodayStr(), -lookbackDays);

  const velocityMap = Object.create(null);
  state.salesRows.forEach(s => {
    if (!s.isPhysical || !s.date || s.date < cutoffDate) return;
    if (locked && s.branch !== locked) return;
    if (s.qty <= 0) return;
    const code = (s.imeiKey && state.imeiCatalog[s.imeiKey]) ? state.imeiCatalog[s.imeiKey].code : s.model;
    if (!code || !s.branch) return;
    const key = `${s.branch}|${code}`;
    if (!velocityMap[key]) velocityMap[key] = { totalSold: 0 };
    velocityMap[key].totalSold += s.qty;
  });

  const suggestions = [];
  const branches = locked ? [locked] : getBranchNames();

  branches.forEach(branch => {
    state.skuMatrixList.forEach(s => {
      const key = `${branch}|${s.code}`;
      const vel = velocityMap[key];
      if (!vel || vel.totalSold <= 0) return;

      const currentSoh = (s.branchSoh && s.branchSoh[branch]) || 0;
      const dailyVelocity = vel.totalSold / lookbackDays;
      const reorderPoint = round2(dailyVelocity * (leadTime + safetyDays));
      const suggestedQty = Math.max(0, Math.ceil(reorderPoint - currentSoh));

      if (suggestedQty <= 0) return;

      const unitCost = s.avgCost || 0;
      const estCost = round2(suggestedQty * unitCost);

      let urgency = "LOW";
      if (currentSoh <= 0) urgency = "CRITICAL";
      else if (currentSoh <= reorderPoint * 0.25) urgency = "HIGH";
      else if (currentSoh <= reorderPoint * 0.5) urgency = "MEDIUM";

      suggestions.push({
        code: s.code,
        grouped: s.grouped,
        branch,
        currentSoh,
        dailyVelocity: round2(dailyVelocity),
        reorderPoint,
        suggestedQty,
        unitCost,
        estCost,
        urgency
      });
    });
  });

  const urgencyRank = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  suggestions.sort((a, b) => {
    const ur = urgencyRank[a.urgency] - urgencyRank[b.urgency];
    if (ur !== 0) return ur;
    return b.estCost - a.estCost || b.suggestedQty - a.suggestedQty;
  });

  state.reorderSuggestions = suggestions;
  return suggestions;
}

function renderReorderSuggestions() {
  const suggestions = state.reorderSuggestions;
  const container = $("tReorderSuggestions");
  const emptyEl = $("reorderEmpty");
  const createBtn = $("btnCreatePoFromReorder");

  const belowCount = suggestions.length;
  const totalUnits = suggestions.reduce((s, r) => s + r.suggestedQty, 0);
  const estValue = round2(suggestions.reduce((s, r) => s + r.estCost, 0));
  const branchesCovered = new Set(suggestions.map(r => r.branch)).size;

  $("reorderCountBelow").textContent = fmtInt(belowCount);
  $("reorderEstValue").textContent = fmtCompactPhp(estValue);
  $("reorderTotalUnits").textContent = fmtInt(totalUnits);
  $("reorderBranches").textContent = fmtInt(branchesCovered);

  if (createBtn) createBtn.classList.toggle("hidden", belowCount === 0);

  if (!suggestions.length) {
    container.innerHTML = "";
    emptyEl?.classList.remove("hidden");
    return;
  }
  emptyEl?.classList.add("hidden");

  const urgencyBadge = (u) => {
    const map = {
      CRITICAL: "bg-rose-100 text-rose-700 font-bold",
      HIGH: "bg-amber-100 text-amber-700 font-bold",
      MEDIUM: "bg-amber-50 text-amber-600 font-semibold",
      LOW: "bg-slate-100 text-slate-600"
    };
    return `<span class="px-2 py-0.5 rounded-full text-[10px] ${map[u] || map.LOW}">${esc(u)}</span>`;
  };

  container.innerHTML = suggestions.slice(0, 250).map(s => `
    <tr class="hover:bg-slate-50 ${s.urgency === "CRITICAL" ? "bg-rose-50/50" : ""}">
      <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(s.code)}</td>
      <td class="p-2.5 text-slate-700 truncate max-w-[200px]">${esc(s.grouped)}</td>
      <td class="p-2.5 text-center font-semibold text-slate-700">${esc(s.branch)}</td>
      <td class="p-2.5 text-right font-bold ${s.currentSoh <= 0 ? "text-rose-600" : "text-slate-900"}">${fmtInt(s.currentSoh)}</td>
      <td class="p-2.5 text-right text-slate-500">${s.dailyVelocity.toFixed(2)}/d</td>
      <td class="p-2.5 text-right font-semibold text-slate-600">${fmtInt(Math.ceil(s.reorderPoint))}</td>
      <td class="p-2.5 text-right font-bold text-indigo-700">${fmtInt(s.suggestedQty)}</td>
      <td class="p-2.5 text-right text-slate-600">${fmtCompactPhp(s.estCost)}</td>
      <td class="p-2.5 text-center">${urgencyBadge(s.urgency)}</td>
      <td class="p-2.5 text-right">
        <button type="button" data-reorder="${esc(s.code)}|${esc(s.branch)}|${s.suggestedQty}" class="copy-reorder-btn px-2 py-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10px] font-bold cursor-pointer">Copy</button>
      </td>
    </tr>
  `).join("");
}

// =========================================================================
// AUTOMATED STOCK ALERTS ENGINE (CRASH-SAFE)
// =========================================================================
function generateStockAlerts() {
  const locked = getLockedUserBranch(state.activeUser);
  const alerts = [];

  state.skuMatrixList.forEach(s => {
    if (locked) {
      const bSoh = (s.branchSoh && s.branchSoh[locked]) || 0;
      if (bSoh < 0) {
        alerts.push({ type: "NEGATIVE_SOH", severity: "CRITICAL", code: s.code, branch: locked, qty: bSoh });
      } else if (bSoh >= 1 && bSoh <= 2) {
        alerts.push({ type: "LOW_STOCK", severity: "WARNING", code: s.code, branch: locked, qty: bSoh });
      }
    } else {
      if (s.soh < 0) {
        alerts.push({ type: "NEGATIVE_SOH", severity: "CRITICAL", code: s.code, branch: "ALL", qty: s.soh });
      } else if (s.soh >= 1 && s.soh <= 2) {
        alerts.push({ type: "LOW_STOCK", severity: "WARNING", code: s.code, branch: "ALL", qty: s.soh });
      }
    }
  });

  state.inStockSerials.forEach(u => {
    if (locked && u.branch !== locked) return;
    if (u.ageDays >= 180) {
      alerts.push({ type: "FIFO_OVER_6MO", severity: "CRITICAL", code: u.code, imei: u.imei, branch: u.branch, ageDays: u.ageDays });
    } else if (u.ageDays >= 150) {
      alerts.push({ type: "FIFO_NEAR_6MO", severity: "WARNING", code: u.code, imei: u.imei, branch: u.branch, ageDays: u.ageDays });
    }
  });

  state.stockAlerts = alerts;
}

// =========================================================================
// TAB 1: SOH MATRIX (ALL BRANCHES)
// =========================================================================
function renderSohTab() {
  const locked = getLockedUserBranch(state.activeUser);
  const q = state.sohSearch.trim().toLowerCase();
  const stFilter = state.sohStatusFilter;

  $("thSohMatrix").innerHTML = `<tr>
    <th class="p-2.5 sticky left-0 bg-slate-50 z-20 border-r border-slate-200">Exact Item Code / Model</th>
    ${state.branches.map(b => {
      const bName = typeof b === "string" ? b : b.name;
      const bLabel = typeof b === "string" ? b : (b.shortLabel || b.name);
      const isMine = locked && bName === locked;
      return `<th class="p-2.5 text-center ${isMine ? "bg-amber-50 text-amber-900 font-extrabold" : ""}">${esc(bLabel)}${isMine ? " ★" : ""}</th>`;
    }).join("")}
    <th class="p-2.5 text-right bg-teal-50/80 text-teal-900 font-extrabold">Total SOH</th>
    <th class="p-2.5 text-right">Est. Cost (₱)</th>
  </tr>`;

  const filtered = state.skuMatrixList.filter(s => {
    if (stFilter === "IN_STOCK" && s.soh <= 0) return false;
    if (stFilter === "LOW_STOCK" && !(s.soh >= 1 && s.soh <= 2)) return false;
    if (stFilter === "NEG_SOH" && s.soh >= 0) return false;
    if (q && !`${s.code} ${s.grouped}`.toLowerCase().includes(q)) return false;
    return true;
  });

  $("sohCountSub").textContent = `Showing ${Math.min(filtered.length, 250)} of ${fmtInt(filtered.length)} SKUs • Click any row to copy branch availability for Viber`;

  const badge = (qty) => {
    if (qty > 2) return `<span class="inline-block min-w-[26px] px-1.5 py-0.5 rounded-lg bg-emerald-100 text-emerald-800 font-extrabold">${fmtInt(qty)}</span>`;
    if (qty >= 1) return `<span class="inline-block min-w-[26px] px-1.5 py-0.5 rounded-lg bg-amber-100 text-amber-800 font-extrabold">${fmtInt(qty)}</span>`;
    if (qty < 0) return `<span class="inline-block min-w-[26px] px-1.5 py-0.5 rounded-lg bg-rose-100 text-rose-700 font-extrabold">${fmtInt(qty)}</span>`;
    return `<span class="text-slate-300">—</span>`;
  };

  const branchNames = getBranchNames();
  const totalCols = branchNames.length + 3;
  $("tSohMatrix").innerHTML = filtered.length ? filtered.slice(0, 250).map(s => `
    <tr data-sohcode="${esc(s.code)}" class="soh-copy-row hover:bg-teal-50/70 cursor-pointer">
      <td class="p-2.5 sticky left-0 bg-white border-r border-slate-100">
        <div class="font-mono font-bold text-indigo-700">${esc(s.code)}</div>
        <div class="text-[10px] text-slate-500">${esc(s.grouped)}</div>
      </td>
      ${branchNames.map(bName => `<td class="p-2.5 text-center ${locked && bName === locked ? "bg-amber-50/40" : ""}">${badge((s.branchSoh && s.branchSoh[bName]) || 0)}</td>`).join("")}
      <td class="p-2.5 text-right bg-teal-50/50 font-extrabold ${s.soh < 0 ? "text-rose-600" : "text-teal-800"}">${fmtInt(s.soh)}</td>
      <td class="p-2.5 text-right font-semibold text-slate-700">${fmtCompactPhp(s.sohCost)}</td>
    </tr>`).join("") : emptyRow(totalCols, "No SKUs match your active SOH filter.");
}

// =========================================================================
// TAB 2: 3-STEP STOCK TRANSFER (BROADCAST TO ALL AUTHORIZED APPROVERS)
// =========================================================================
function handleTransferImeiInput() {
  const raw = $("trImei").value.trim().toUpperCase();
  const key = normalizeImeiKey(raw);
  const hint = $("trImeiHint");

  if (!key) {
    $("trQty").readOnly = false;
    hint.className = "mt-1 text-[11px] text-slate-500";
    hint.textContent = "Serialized transfers automatically lock the unit while In Transit.";
    return;
  }

  $("trQty").value = 1;
  $("trQty").readOnly = true;

  const activeTr = state.transfersRows.find(t => t.imeiKey === key && (t.status === "PENDING_APPROVAL" || t.status === "IN_TRANSIT"));
  if (activeTr) {
    hint.className = "mt-1 text-[11px] font-bold text-rose-700";
    hint.textContent = `🚫 Already has an active ${activeTr.status} transfer (${activeTr.txnRef}: ${activeTr.fromBranch} → ${activeTr.toBranch})!`;
    return;
  }

  const info = state.imeiCatalog[key];
  if (info) {
    $("trCode").value = info.code;
    $("trGrouped").value = info.grouped;
    if (!getLockedUserBranch(state.activeUser) && info.branch) {
      $("trFrom").value = info.branch;
      const toChoices = getBranchNames().filter(b => b !== info.branch);
      if (toChoices.length && $("trTo").value === info.branch) {
        $("trTo").innerHTML = toChoices.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
      }
    }
    hint.className = "mt-1 text-[11px] font-bold text-emerald-700";
    hint.textContent = `✅ Verified IMEI at ${info.branch} • ${info.code} (${info.grouped})`;
  } else {
    hint.className = "mt-1 text-[11px] font-bold text-amber-700";
    hint.textContent = `⚠️ IMEI not found in ${window.JCT_YEAR || new Date().getFullYear()} Deliveries — verify digits and Exact Item Code.`;
  }
}

async function submitTransferRequest() {
  if (!hasPermission(state.activeUser, "inv_req_transfer")) { toast("You do not have permission to request stock transfers."); return; }
  const date = $("trDate").value;
  const fromBranch = getLockedUserBranch(state.activeUser) || $("trFrom").value;
  const toBranch = $("trTo").value;
  const imei = $("trImei").value.trim().toUpperCase();
  const imeiKey = normalizeImeiKey(imei);
  const code = $("trCode").value.trim().toUpperCase();
  const grouped = $("trGrouped").value.trim().toUpperCase() || code;
  const qty = imeiKey ? 1 : Math.max(1, Math.round(Number($("trQty").value) || 1));
  const notes = $("trNotes").value.trim();

  if (!date) { toast("Select Transfer Date."); return; }
  if (!fromBranch || !toBranch || fromBranch === toBranch) { toast("Source and Destination branches must be different."); return; }
  if (!code) { toast("Enter or select an Exact Item Code."); $("trCode").focus(); return; }

  if (imeiKey) {
    const dup = state.transfersRows.find(t => t.imeiKey === imeiKey && (t.status === "PENDING_APPROVAL" || t.status === "IN_TRANSIT"));
    if (dup) { toast(`IMEI ${imei} already has an active transfer (${dup.txnRef}).`); return; }
  }

  const txnRef = state.nextTrRef || generateUniqueRef("TRF");
  const requester = state.activeUser?.name || "STAFF";
  const btn = $("btnSaveTransfer");
  btn.disabled = true; btn.textContent = "Submitting Request...";

  try {
    await sbInsertRows("stock_transfers", [{
        id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        txn_ref: txnRef,
        transfer_date: date,
        from_branch: fromBranch,
        to_branch: toBranch,
        exact_item_code: code,
        grouped_model: grouped,
        imei,
        imei_key: imeiKey,
        qty,
        status: "PENDING_APPROVAL",
        requested_by: requester,
        approver_name: "ALL AUTHORIZED APPROVERS",
        notes,
        created_by: requester,
        created_at_ms: Date.now()
    }]);

    $("trImei").value = "";
    $("trCode").value = "";
    $("trGrouped").value = "";
    $("trQty").value = 1;
    $("trQty").readOnly = false;
    $("trNotes").value = "";
    handleTransferImeiInput();
    await syncAllInventory(false);
    toast(`✅ Transfer Request ${txnRef} broadcasted to all authorized approvers!`);
  } catch (err) {
    toast("Submit transfer failed: " + (err.message || "SQL Error"));
  } finally {
    btn.disabled = false; btn.textContent = "Submit Stock Transfer Request";
  }
}

async function approveTransfer(trId, btnEl) {
  if (!hasPermission(state.activeUser, "inv_approve_transfer")) { toast("Not authorized to approve transfers."); return; }
  const approver = state.activeUser?.name || "APPROVER";
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = "..."; }
  try {
    await sbWriteRow("stock_transfers", trId, { status: "IN_TRANSIT", approved_by: approver, approved_at_ms: Date.now() });
    await syncAllInventory(false);
    toast("🚚 Transfer Approved! Stock deducted from source branch & marked IN TRANSIT.");
  } catch (err) {
    toast("Approve failed: " + (err.message || "SQL Error"));
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = "Approve"; }
  }
}

function openRejectTransferModal(trId) {
  if (!hasPermission(state.activeUser, "inv_approve_transfer")) { toast("Not authorized to reject transfers."); return; }
  const tr = state.transfersRows.find(t => String(t.id) === String(trId));
  if (!tr) return;
  state.pendingRejectTransferId = tr.id;
  $("rejectTransferDesc").textContent = `${tr.txnRef} • ${tr.qty}x ${tr.code} (${tr.fromBranch} → ${tr.toBranch})`;
  $("inRejectTransferReason").value = "";
  $("rejectTransferModal").classList.remove("hidden");
}

async function confirmRejectTransfer() {
  const trId = state.pendingRejectTransferId;
  if (!trId) return;
  const reason = $("inRejectTransferReason").value.trim() || "Rejected by approver";
  const approver = state.activeUser?.name || "APPROVER";
  const btn = $("btnConfirmRejectTransfer");
  if (btn) btn.disabled = true;
  try {
    await sbWriteRow("stock_transfers", trId, { status: "REJECTED", approved_by: approver, approved_at_ms: Date.now(), reject_reason: reason });
    $("rejectTransferModal").classList.add("hidden");
    state.pendingRejectTransferId = "";
    await syncAllInventory(false);
    toast("❌ Stock transfer request rejected.");
  } catch (err) {
    toast("Reject failed: " + (err.message || "SQL Error"));
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function confirmReceiveTransfer(trId, btnEl) {
  if (!hasPermission(state.activeUser, "inv_receive_transfer")) { toast("Not authorized to confirm receipt."); return; }
  const receiver = state.activeUser?.name || "RECEIVER";
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = "..."; }
  try {
    await sbWriteRow("stock_transfers", trId, { status: "COMPLETED", received_by: receiver, received_at_ms: Date.now() });
    await syncAllInventory(false);
    toast("✅ Transfer physically received! Unit added to branch SOH & marked AVAILABLE.");
  } catch (err) {
    toast("Confirm receipt failed: " + (err.message || "SQL Error"));
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = "📥 Confirm Received"; }
  }
}

async function deleteTransfer(trId, btnEl) {
  if (btnEl) btnEl.disabled = true;
  try {
    await sbDeleteById("stock_transfers", trId);
    state.armedDeleteKey = "";
    await syncAllInventory(false);
    toast("Transfer record deleted.");
  } catch (err) {
    toast("Delete failed: " + (err.message || "SQL Error"));
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

function renderTransfersTab() {
  const locked = getLockedUserBranch(state.activeUser);
  const isAdmin = String(state.activeUser?.role || "").toUpperCase() === "ADMIN";
  const canApprove = hasPermission(state.activeUser, "inv_approve_transfer");
  const canReceive = hasPermission(state.activeUser, "inv_receive_transfer");
  const stFilter = state.transferStatusFilter;
  const q = state.transferSearch.trim().toLowerCase();

  const visible = [...state.transfersRows].reverse().filter(t => {
    if (locked && t.fromBranch !== locked && t.toBranch !== locked) return false;
    if (stFilter !== "ALL" && t.status !== stFilter) return false;
    if (q && !`${t.txnRef} ${t.date} ${t.fromBranch} ${t.toBranch} ${t.code} ${t.grouped} ${t.imei} ${t.requestedBy} ${t.notes}`.toLowerCase().includes(q)) return false;
    return true;
  });

  $("trCountSub").textContent = `${fmtInt(visible.length)} transfer record(s)`;

  const stBadges = {
    PENDING_APPROVAL: `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900 border border-amber-300">⏳ PENDING APPROVAL</span>`,
    IN_TRANSIT:       `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-600 text-white">🚚 IN TRANSIT</span>`,
    COMPLETED:        `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200">✅ RECEIVED / AVAILABLE</span>`,
    REJECTED:         `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-100 text-rose-800 border border-rose-200">❌ REJECTED</span>`
  };

  $("tTransfers").innerHTML = visible.length ? visible.slice(0, 200).map(t => {
    const isDestReceiver = canReceive && (!locked || locked === t.toBranch);

    let actionBtns = "";
    if (t.status === "PENDING_APPROVAL" && (isAdmin || canApprove)) {
      actionBtns += `<button type="button" data-apprid="${esc(t.id)}" class="tr-appr-btn px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-extrabold cursor-pointer">Approve</button> `;
      actionBtns += `<button type="button" data-rejid="${esc(t.id)}" class="tr-rej-btn px-2 py-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[10px] font-bold cursor-pointer">Reject</button> `;
    } else if (t.status === "IN_TRANSIT" && isDestReceiver) {
      actionBtns += `<button type="button" data-rcvid="${esc(t.id)}" class="tr-rcv-btn px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-extrabold cursor-pointer">📥 Confirm Received</button> `;
    }
    if (isAdmin) {
      actionBtns += `<button type="button" data-deltr="${esc(t.id)}" class="tr-del-btn px-1.5 py-1 rounded bg-slate-100 hover:bg-rose-100 text-slate-500 hover:text-rose-700 text-[10px] font-bold cursor-pointer">Del</button>`;
    }

    const trailParts = [`Req: ${t.requestedBy || "STAFF"}`];
    if (t.approvedBy) trailParts.push(`${t.status === "REJECTED" ? "Rej" : "Appr"} by: ${t.approvedBy}`);
    if (t.receivedBy) trailParts.push(`Rcv by: ${t.receivedBy}`);
    if (t.rejectReason) trailParts.push(`Reason: ${t.rejectReason}`);

    return `<tr class="hover:bg-slate-50">
      <td class="p-2.5 font-mono text-[10px] font-extrabold text-teal-800 select-all">${esc(t.txnRef)}</td>
      <td class="p-2.5">${esc(t.date)}</td>
      <td class="p-2.5 font-bold">${esc(t.fromBranch)} &rarr; <span class="text-teal-700">${esc(t.toBranch)}</span></td>
      <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(t.code)}</td>
      <td class="p-2.5 font-mono text-slate-600">${esc(t.imei || "—")}</td>
      <td class="p-2.5 text-right font-extrabold">${fmtInt(t.qty)}</td>
      <td class="p-2.5">${stBadges[t.status] || stBadges.PENDING_APPROVAL}</td>
      <td class="p-2.5 text-[10px] text-slate-600">${esc(trailParts.join(" • "))}</td>
      <td class="p-2.5 text-right space-x-1">${actionBtns || '<span class="text-slate-300">—</span>'}</td>
    </tr>`;
  }).join("") : emptyRow(9, "No stock transfers logged yet.");
}

// =========================================================================
// TAB 3: PHYSICAL COUNT (EXCEL UPLOAD + SECURITY SANITIZER)
// =========================================================================
function sanitizeExcelCell(val) {
  return String(val ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/^[=+\-@]+/, "")
    .trim();
}

function downloadPCountTemplate() {
  if (!window.XLSX) { toast("Excel library is still loading."); return; }
  const ws = XLSX.utils.aoa_to_sheet([
    ["EXACT_ITEM_CODE", "MODEL_DESCRIPTION", "IMEI", "COUNTED_QTY", "REMARKS"],
    ["SM-S948BZKCPHL", "S26 ULTRA 512GB BLACK", "358123456789012", 1, "Display cabinet #1"],
    ["EP-T2510NBEGWW", "25W POWER ADAPTER BLACK", "", 14, "Backroom shelf B"]
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "P_COUNT");
  XLSX.writeFile(wb, `JCT_Physical_Count_Template_${getManilaTodayStr()}.xlsx`);
}

async function handlePCountExcelFile(file) {
  if (!file) return;
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".xlsm") || lower.endsWith(".xlsb")) {
    toast("Macro-enabled workbooks (.xlsm/.xlsb) are blocked for security. Save as .xlsx or .csv.");
    $("pcExcelFile").value = "";
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    toast("Excel file exceeds 5 MB limit.");
    $("pcExcelFile").value = "";
    return;
  }
  if (!window.XLSX) { toast("Excel reader library still loading."); return; }

  try {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array", raw: true });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" });
    if (rows.length < 2) throw new Error("No data rows found in Excel file.");

    let hdrIdx = 0;
    for (let r = 0; r < Math.min(rows.length, 10); r++) {
      const up = (rows[r] || []).map(c => sanitizeExcelCell(c).toUpperCase());
      if (up.some(h => h.includes("CODE") || h.includes("MODEL") || h.includes("SKU")) && up.some(h => h.includes("QTY") || h.includes("COUNT"))) {
        hdrIdx = r; break;
      }
    }
    const hdr = (rows[hdrIdx] || []).map(c => sanitizeExcelCell(c).toUpperCase());
    const findCol = (keys) => hdr.findIndex(h => keys.some(k => h === k || h.includes(k)));
    const cCode = findCol(["EXACT_ITEM_CODE", "ITEM CODE", "MODEL CODE", "SKU", "MODEL"]);
    const cMod  = findCol(["MODEL_DESCRIPTION", "DESCRIPTION", "MODEL"]);
    const cImei = findCol(["IMEI", "SERIAL"]);
    const cQty  = findCol(["COUNTED_QTY", "QTY", "COUNT", "QUANTITY"]);
    const cRem  = findCol(["REMARKS", "NOTES"]);

    if (cCode === -1 || cQty === -1) {
      throw new Error("Missing required columns: EXACT_ITEM_CODE and COUNTED_QTY.");
    }

    const parsed = [];
    for (let r = hdrIdx + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const code = sanitizeExcelCell(row[cCode]).toUpperCase();
      const rawQty = row[cQty];
      if (!code || rawQty === "" || rawQty === null || rawQty === undefined) continue;
      const cleanQtyNum = Number(String(rawQty).replace(/,/g, "").trim());
      const qty = Math.max(0, Math.round(Number.isFinite(cleanQtyNum) ? cleanQtyNum : 0));
      const imei = cImei > -1 ? sanitizeExcelCell(row[cImei]).toUpperCase() : "";
      const model = (cMod > -1 && row[cMod]) ? sanitizeExcelCell(row[cMod]).toUpperCase() : (state.skuCatalog[code]?.grouped || code);
      const rem = cRem > -1 ? sanitizeExcelCell(row[cRem]) : "";
      parsed.push({ code, model, imei, imeiKey: normalizeImeiKey(imei), countedQty: qty, remarks: rem });
    }

    if (!parsed.length) throw new Error("No valid rows with EXACT_ITEM_CODE and COUNTED_QTY found.");
    state.pendingPcRows = parsed;
    state.pendingPcFileName = sanitizeExcelCell(file.name);
    $("pcSelectedFileLabel").textContent = state.pendingPcFileName;
    $("pcPreviewSummary").textContent = `✅ ${fmtInt(parsed.length)} rows parsed (${fmtInt(parsed.reduce((s, r) => s + r.countedQty, 0))} total units)`;
    $("tPcPreview").innerHTML = parsed.slice(0, 50).map(r => `
      <tr>
        <td class="p-1.5 font-mono font-bold text-indigo-700">${esc(r.code)}</td>
        <td class="p-1.5">${esc(r.model)}</td>
        <td class="p-1.5 font-mono text-slate-500">${esc(r.imei || "—")}</td>
        <td class="p-1.5 text-right font-extrabold">${fmtInt(r.countedQty)}</td>
      </tr>`).join("");
    $("pcPreviewCard").classList.remove("hidden");
    $("btnSavePCountBatch").disabled = false;
  } catch (err) {
    toast("Excel parse error: " + (err.message || "Invalid file"));
  } finally {
    $("pcExcelFile").value = "";
  }
}

async function savePCountBatchToSupabase() {
  if (!hasPermission(state.activeUser, "inv_pcount")) { toast("You do not have permission to upload P.Counts."); return; }
  const date = $("pcDate").value;
  const branch = getLockedUserBranch(state.activeUser) || $("pcBranch").value;
  const batchRemarks = $("pcRemarks").value.trim();
  if (!date) { toast("Select Count Date."); return; }
  if (!state.pendingPcRows.length) { toast("Attach a valid Physical Count Excel file first."); return; }

  const txnRef = state.nextPcRef || generateUniqueRef("PC");
  const counter = state.activeUser?.name || "STAFF";
  const baseTs = Date.now();
  const payloads = state.pendingPcRows.map((r, idx) => ({
    id: `pc_${baseTs}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
    txn_ref: txnRef,
    file_name: state.pendingPcFileName,
    count_date: date,
    branch,
    exact_item_code: r.code,
    grouped_model: r.model,
    imei: r.imei,
    imei_key: r.imeiKey,
    counted_qty: r.countedQty,
    counted_by: counter,
    remarks: [batchRemarks, r.remarks].filter(Boolean).join(" • "),
    created_at_ms: baseTs + idx
  }));

  const btn = $("btnSavePCountBatch");
  btn.disabled = true; btn.textContent = "Uploading Batch...";
  try {
    await sbInsertRows("physical_counts", payloads);
    state.pendingPcRows = [];
    state.pendingPcFileName = "";
    $("pcPreviewCard").classList.add("hidden");
    $("pcSelectedFileLabel").textContent = "No file attached yet";
    await syncAllInventory(false);
    toast(`✅ Saved ${fmtInt(payloads.length)} P.Count rows under Batch ${txnRef}!`);
  } catch (err) {
    toast("P.Count save failed: " + (err.message || "SQL Error"));
  } finally {
    btn.disabled = !state.pendingPcRows.length;
    btn.textContent = "Upload & Save Physical Count Batch";
  }
}

async function deletePCountRow(id, btnEl) {
  if (!hasPermission(state.activeUser, "inv_pcount")) { toast("Not authorized to delete P.Count entries."); return; }
  if (btnEl) btnEl.disabled = true;
  try {
    await sbDeleteById("physical_counts", id);
    state.armedDeleteKey = "";
    await syncAllInventory(false);
    toast("Physical count row deleted.");
  } catch (err) {
    toast("Delete failed: " + (err.message || "SQL Error"));
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

function renderPCountsTab() {
  const locked = getLockedUserBranch(state.activeUser);
  const q = state.pcountLogSearch.trim().toLowerCase();
  const visible = state.pcountRows.filter(p => {
    if (locked && p.branch !== locked) return false;
    if (q && !`${p.txnRef} ${p.fileName} ${p.date} ${p.branch} ${p.code} ${p.imei} ${p.countedBy}`.toLowerCase().includes(q)) return false;
    return true;
  });

  $("pcCountSub").textContent = `${fmtInt(visible.length)} physical count row(s)`;
  $("tPCounts").innerHTML = visible.length ? visible.slice(0, 250).map(p => `
    <tr class="hover:bg-slate-50">
      <td class="p-2.5 font-mono text-[10px] font-extrabold text-indigo-700">${esc(p.txnRef)}</td>
      <td class="p-2.5">${esc(p.date)}</td>
      <td class="p-2.5 font-bold">${esc(p.branch)}</td>
      <td class="p-2.5 text-slate-500">${esc(p.fileName || "Manual")}</td>
      <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(p.code)}</td>
      <td class="p-2.5 font-mono text-slate-600">${esc(p.imei || "—")}</td>
      <td class="p-2.5 text-right font-extrabold">${fmtInt(p.countedQty)}</td>
      <td class="p-2.5">${esc(p.countedBy)}</td>
      <td class="p-2.5 text-right">
        <button type="button" data-delpc="${esc(p.id)}" class="pc-del-btn px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] font-bold cursor-pointer">Del</button>
      </td>
    </tr>`).join("") : emptyRow(9, "No physical count entries uploaded yet.");
}

// =========================================================================
// TAB 8: BATCH ITEM MASTER UPLOAD (EXCEL)
// =========================================================================
const ITEM_TRACK_TYPES = ["SERIALIZED", "NON-SERIALIZED", "CARE_PLUS"];
const ITEM_UPLOAD_MAX_ROWS = 500;

function parseItemMoney(val) {
  const txt = String(val ?? "").replace(/[₱,\s]/g, "");
  if (!txt) return 0;
  const num = Number(txt);
  if (!Number.isFinite(num) || num < 0) return NaN;
  return round2(num);
}

function parseItemActive(val) {
  const txt = String(val ?? "").trim().toUpperCase();
  if (!txt) return true;
  if (["FALSE", "NO", "0", "N", "INACTIVE"].includes(txt)) return false;
  if (["TRUE", "YES", "1", "Y", "ACTIVE"].includes(txt)) return true;
  return null;
}

// Pure validator: takes raw cells, returns clean rows + per-line errors.
// Never throws, so it can be unit-tested without a browser.
function normalizeItemUploadRows(rawRows) {
  const byCode = new Map();
  const errors = [];
  let duplicates = 0;

  (Array.isArray(rawRows) ? rawRows : []).forEach((raw, idx) => {
    const line = idx + 2; // the header is line 1
    const code = sanitizeExcelCell(raw && raw.code).toUpperCase();
    if (!code) return; // blank line
    if (code.length > 64) {
      errors.push(`Line ${line}: item code is longer than 64 characters.`);
      return;
    }
    if (/[\u0000-\u001f]/.test(code)) {
      errors.push(`Line ${line}: item code contains control characters.`);
      return;
    }

    const desc = sanitizeExcelCell(raw.desc).toUpperCase() || code;
    const brand = sanitizeExcelCell(raw.brand).toUpperCase() || "SAMSUNG ACCS";
    let track = sanitizeExcelCell(raw.track).toUpperCase().replace(/\s+/g, "-");
    if (!track) track = "NON-SERIALIZED";
    if (track === "NONSERIALIZED" || track === "NON-SERIAL") track = "NON-SERIALIZED";
    if (track === "CARE-PLUS" || track === "CARE+") track = "CARE_PLUS";
    if (!ITEM_TRACK_TYPES.includes(track)) {
      errors.push(`Line ${line}: TRACK_TYPE "${track}" must be SERIALIZED, NON-SERIALIZED or CARE_PLUS.`);
      return;
    }

    const srp = parseItemMoney(raw.srp);
    const cost = parseItemMoney(raw.cost);
    if (!Number.isFinite(srp)) {
      errors.push(`Line ${line}: SRP "${raw.srp}" is not a number.`);
      return;
    }
    if (!Number.isFinite(cost)) {
      errors.push(`Line ${line}: COST "${raw.cost}" is not a number.`);
      return;
    }

    const active = parseItemActive(raw.active);
    if (active === null) {
      errors.push(`Line ${line}: ACTIVE "${raw.active}" must be TRUE or FALSE.`);
      return;
    }

    if (byCode.has(code)) duplicates++;
    byCode.set(code, { code, desc, brand, track, srp, cost, active });
  });

  return { rows: [...byCode.values()], errors, duplicates };
}

function downloadItemMasterTemplate() {
  if (!window.XLSX) { toast("Excel library is still loading."); return; }
  const ws = XLSX.utils.aoa_to_sheet([
    ["EXACT_ITEM_CODE", "MODEL_DESCRIPTION", "BRAND", "TRACK_TYPE", "SRP", "COST", "ACTIVE"],
    ["EP-T4511XBEGWW", "45W POWER ADAPTER W/ CABLE BLACK", "SAMSUNG ACCS", "NON-SERIALIZED", 2190, 1250, "TRUE"],
    ["SC-PLUS-1YR", "SAMSUNG CARE+ 1 YEAR PLAN", "SAMSUNG CARE+", "CARE_PLUS", 3490, 2200, "TRUE"]
  ]);
  ws["!cols"] = [{ wch: 24 }, { wch: 44 }, { wch: 18 }, { wch: 16 }, { wch: 10 }, { wch: 10 }, { wch: 8 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "ITEM_MASTER");
  XLSX.writeFile(wb, `JCT_Item_Master_Template_${getManilaTodayStr()}.xlsx`);
}

function renderItemUploadErrors(list) {
  const box = $("itemUploadErrors");
  if (!box) return;
  if (!list || !list.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML = `<div class="font-extrabold">Fix these before uploading — nothing was saved:</div>` +
    list.slice(0, 12).map(x => `<div>• ${esc(x)}</div>`).join("") +
    (list.length > 12 ? `<div>… and ${fmtInt(list.length - 12)} more.</div>` : "");
}

function renderItemUploadPreview(duplicates = 0) {
  const rows = state.pendingItemRows;
  const errors = state.pendingItemErrors;
  $("itemPreviewCard").classList.remove("hidden");
  $("itemPreviewSummary").textContent =
    `${fmtInt(rows.length)} item(s) ready` +
    (duplicates ? ` • ${fmtInt(duplicates)} duplicate code(s) collapsed (last row wins)` : "") +
    (errors.length ? ` • ${fmtInt(errors.length)} row error(s)` : "");

  const money = v => Number(v).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  $("tItemPreview").innerHTML = rows.slice(0, 80).map(r => `
    <tr class="border-t border-slate-100">
      <td class="p-1.5 font-mono font-bold text-indigo-700">${esc(r.code)}</td>
      <td class="p-1.5">${esc(r.desc)}</td>
      <td class="p-1.5 text-slate-500">${esc(r.brand)}</td>
      <td class="p-1.5 text-slate-500">${esc(r.track)}</td>
      <td class="p-1.5 text-right font-bold">${money(r.srp)}</td>
      <td class="p-1.5 text-right text-slate-600">${money(r.cost)}</td>
    </tr>`).join("") || emptyRow(6, "No valid rows found.");

  renderItemUploadErrors(errors);
  $("btnSaveItemBatch").disabled = !rows.length || errors.length > 0;
}

async function handleItemMasterExcelFile(file) {
  if (!file) return;
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".xlsm") || lower.endsWith(".xlsb")) {
    toast("Macro-enabled workbooks (.xlsm/.xlsb) are blocked for security. Save as .xlsx or .csv.");
    $("itemExcelFile").value = "";
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    toast("Excel file exceeds 5 MB limit.");
    $("itemExcelFile").value = "";
    return;
  }
  if (!window.XLSX) { toast("Excel reader library still loading."); return; }

  try {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array", raw: true });
    const sheetRows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" });
    if (sheetRows.length < 2) throw new Error("No data rows found in the Excel file.");

    let hdrIdx = 0;
    for (let r = 0; r < Math.min(sheetRows.length, 10); r++) {
      const up = (sheetRows[r] || []).map(c => sanitizeExcelCell(c).toUpperCase());
      if (up.some(h => h.includes("CODE"))) { hdrIdx = r; break; }
    }

    const hdr = (sheetRows[hdrIdx] || []).map(c => sanitizeExcelCell(c).toUpperCase());
    const findCol = keys => hdr.findIndex(h => keys.some(k => h === k || h.includes(k)));
    const cCode = findCol(["EXACT_ITEM_CODE", "ITEM CODE", "MODEL CODE", "SKU", "CODE"]);
    if (cCode === -1) throw new Error("Missing required column: EXACT_ITEM_CODE.");
    const cDesc = findCol(["MODEL_DESCRIPTION", "DESCRIPTION", "MODEL"]);
    const cBrand = findCol(["BRAND"]);
    const cTrack = findCol(["TRACK_TYPE", "TRACK"]);
    const cSrp = findCol(["SRP"]);
    const cCost = findCol(["COST"]);
    const cActive = findCol(["ACTIVE"]);

    const raw = [];
    for (let r = hdrIdx + 1; r < sheetRows.length; r++) {
      const row = sheetRows[r] || [];
      raw.push({
        code: row[cCode],
        desc: cDesc > -1 ? row[cDesc] : "",
        brand: cBrand > -1 ? row[cBrand] : "",
        track: cTrack > -1 ? row[cTrack] : "",
        srp: cSrp > -1 ? row[cSrp] : 0,
        cost: cCost > -1 ? row[cCost] : 0,
        active: cActive > -1 ? row[cActive] : ""
      });
    }
    if (!raw.length) throw new Error("No rows found under the header row.");

    const parsed = normalizeItemUploadRows(raw);
    if (parsed.rows.length > ITEM_UPLOAD_MAX_ROWS) {
      throw new Error(`Upload at most ${ITEM_UPLOAD_MAX_ROWS} items per batch. Split the file.`);
    }
    if (!parsed.rows.length && !parsed.errors.length) throw new Error("No valid rows with an EXACT_ITEM_CODE were found.");

    state.pendingItemRows = parsed.rows;
    state.pendingItemErrors = parsed.errors;
    state.pendingItemFileName = sanitizeExcelCell(file.name);
    $("itemFileName").textContent = `${state.pendingItemFileName} • ${fmtInt(parsed.rows.length)} item(s)`;
    renderItemUploadPreview(parsed.duplicates);
  } catch (err) {
    state.pendingItemRows = [];
    state.pendingItemErrors = [];
    state.pendingItemFileName = "";
    $("itemPreviewCard").classList.add("hidden");
    $("btnSaveItemBatch").disabled = true;
    toast("Excel parse error: " + (err.message || "Invalid file"));
  } finally {
    $("itemExcelFile").value = "";
  }
}

async function saveItemMasterBatch() {
  if (!hasPermission(state.activeUser, "inv_item_upload")) {
    toast("You do not have permission to upload items.");
    return;
  }
  if (state.pendingItemErrors.length) { toast("Fix the row errors before uploading."); return; }
  if (!state.pendingItemRows.length) { toast("Attach a valid item Excel file first."); return; }

  const btn = $("btnSaveItemBatch");
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Uploading...";

  try {
    const payload = state.pendingItemRows.map(r => ({
      exact_item_code: r.code,
      grouped_model_color: r.desc,
      brand: r.brand,
      track_type: r.track,
      default_srp: r.srp,
      default_cost: r.cost,
      is_active: r.active
    }));

    const res = await sbTryRpc("app_bulk_upsert_item_master", {
      p_secret: getActivePin(),
      p_rows: payload
    });
    if (!res.supported) {
      toast("Batch item upload is not installed yet. Ask the Owner to run supabase/24_item_master_bulk_upload.sql.");
      return;
    }

    const data = res.data || {};
    if (data.ok === false) {
      const list = Array.isArray(data.errors) && data.errors.length
        ? data.errors.map(e => `Row ${e.row}: ${e.message}`)
        : [data.error || "The server rejected the upload."];
      renderItemUploadErrors(list);
      toast("Upload rejected — nothing was saved.");
      return;
    }

    const inserted = Number(data.inserted) || 0;
    const updated = Number(data.updated) || 0;
    state.pendingItemRows = [];
    state.pendingItemErrors = [];
    state.pendingItemFileName = "";
    $("itemPreviewCard").classList.add("hidden");
    $("itemFileName").textContent = "No file attached yet";
    renderItemUploadErrors([]);
    toast(`✅ Item master saved: ${fmtInt(inserted)} new, ${fmtInt(updated)} updated.`);
    await syncAllInventory(false);
  } catch (err) {
    toast("Item upload failed: " + (err.message || "SQL Error"));
  } finally {
    btn.disabled = state.pendingItemRows.length === 0 || state.pendingItemErrors.length > 0;
    btn.textContent = original;
  }
}

// =========================================================================
// TAB 4: P.COUNT VS. SOH RECONCILIATION (DUAL DATE RANGE)
// =========================================================================
function renderCompareTab() {
  const locked = getLockedUserBranch(state.activeUser);
  const br = locked || $("cmpBranch")?.value || "ALL";
  const pcStart = $("cmpPcStart")?.value || "";
  const pcEnd = $("cmpPcEnd")?.value || "";
  const sohStart = $("cmpSohStart")?.value || "";
  const sohEnd = $("cmpSohEnd")?.value || getManilaTodayStr();
  const varFilter = $("cmpVarianceFilter")?.value || "ALL";

  const sohSnap = computeSystemSohSnapshot(sohStart, sohEnd);
  const pcMap = Object.create(null);
  state.pcountRows.forEach(p => {
    if (br !== "ALL" && p.branch !== br) return;
    if (pcStart && p.date < pcStart) return;
    if (pcEnd && p.date > pcEnd) return;
    if (!pcMap[p.code]) pcMap[p.code] = { qty: 0, counted: true, grouped: p.grouped };
    pcMap[p.code].qty += p.countedQty;
  });

  const allCodes = new Set([...Object.keys(sohSnap.skuMap), ...Object.keys(pcMap)]);
  const rows = [];
  allCodes.forEach(code => {
    const sObj = sohSnap.skuMap[code];
    const sysSoh = sObj
      ? (br === "ALL" ? sObj.soh : ((sObj.branchSoh && sObj.branchSoh[br]) || 0))
      : 0;
    const pcEntry = pcMap[code];
    const hasCount = Boolean(pcEntry && pcEntry.counted);
    const pcQty = hasCount ? pcEntry.qty : 0;
    const variance = pcQty - sysSoh;

    if (!hasCount && sysSoh === 0) return;
    if (varFilter === "VARIANCE_ONLY" && variance === 0) return;
    if (varFilter === "SHORT" && variance >= 0) return;
    if (varFilter === "OVER" && variance <= 0) return;
    if (varFilter === "MATCH" && (!hasCount || variance !== 0)) return;

    rows.push({
      code,
      grouped: sObj?.grouped || pcEntry?.grouped || code,
      hasCount,
      pcQty,
      sysSoh,
      variance
    });
  });

  rows.sort((a, b) => Math.abs(b.variance) - Math.abs(a.variance));

  let totPc = 0, totSoh = 0, totVar = 0, discrep = 0;
  rows.forEach(r => {
    totPc += r.pcQty;
    totSoh += r.sysSoh;
    totVar += r.variance;
    if (r.variance !== 0) discrep++;
  });

  $("cmpKpiPc").textContent = fmtInt(totPc);
  $("cmpKpiSoh").textContent = fmtInt(totSoh);
  $("cmpKpiVar").textContent = (totVar > 0 ? "+" : "") + fmtInt(totVar);
  $("cmpKpiDiscrepancies").textContent = fmtInt(discrep);

  $("tCompare").innerHTML = rows.length ? rows.slice(0, 250).map(r => {
    let badge = "";
    if (!r.hasCount) {
      badge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">⏳ PENDING COUNT</span>`;
    } else if (r.variance === 0) {
      badge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800">✅ EXACT MATCH</span>`;
    } else if (r.variance < 0) {
      badge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-100 text-rose-800">🔻 SHORTAGE (${fmtInt(r.variance)})</span>`;
    } else {
      badge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900">🔺 OVERAGE (+${fmtInt(r.variance)})</span>`;
    }

    return `<tr class="hover:bg-slate-50">
      <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(r.code)}</td>
      <td class="p-2.5">${esc(r.grouped)}</td>
      <td class="p-2.5 text-right font-extrabold text-indigo-800">${r.hasCount ? fmtInt(r.pcQty) : "—"}</td>
      <td class="p-2.5 text-right font-extrabold text-teal-800">${fmtInt(r.sysSoh)}</td>
      <td class="p-2.5 text-right font-black ${r.variance < 0 ? "text-rose-600" : (r.variance > 0 ? "text-amber-700" : "text-emerald-700")}">${r.variance > 0 ? "+" : ""}${fmtInt(r.variance)}</td>
      <td class="p-2.5">${badge}</td>
    </tr>`;
  }).join("") : emptyRow(6, "No items to compare for the selected date range.");
}

// =========================================================================
// TAB 5: AGE TRACKER (FIFO & NEAR 6-MONTH PRIORITY QUEUE)
// =========================================================================
function renderAgeTrackerTab() {
  const locked = getLockedUserBranch(state.activeUser);
  const br = locked || state.ageBranch;
  const tier = state.ageTier;
  const q = state.ageSearch.trim().toLowerCase();

  const fifoRankByCode = Object.create(null);
  const visible = state.inStockSerials.filter(u => {
    if (br !== "ALL" && u.branch !== br) return false;
    if (tier === "SELL_FIRST" && u.ageDays < 150) return false;
    if (tier === "OVER_180" && u.ageDays < 180) return false;
    if (tier === "WATCHLIST" && !(u.ageDays >= 90 && u.ageDays < 150)) return false;
    if (q && !`${u.branch} ${u.imei} ${u.code} ${u.grouped}`.toLowerCase().includes(q)) return false;
    return true;
  });

  $("ageTableCount").textContent = `Showing ${Math.min(visible.length, 250)} of ${fmtInt(visible.length)} serialized units`;

  $("tAgeTracker").innerHTML = visible.length ? visible.slice(0, 250).map(u => {
    fifoRankByCode[u.code] = (fifoRankByCode[u.code] || 0) + 1;
    const rank = fifoRankByCode[u.code];

    let prioBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">FRESH (&lt;90d)</span>`;
    if (u.ageDays >= 180) {
      prioBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-600 text-white">🚨 OVER 6 MONTHS</span>`;
    } else if (u.ageDays >= 150) {
      prioBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-400 text-slate-950">⏳ SELL FIRST (NEAR 6-MO)</span>`;
    } else if (u.ageDays >= 90) {
      prioBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-800">👀 WATCHLIST (90–149d)</span>`;
    }

    const stBadge = u.unitStatus === "RESERVED"
      ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-sky-100 text-sky-800">📌 RESERVED</span>`
      : (u.unitStatus.startsWith("PENDING")
        ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900">⏳ ${esc(u.unitStatus)}</span>`
        : `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800">✅ AVAILABLE</span>`);

    return `<tr class="hover:bg-slate-50">
      <td class="p-2.5 font-extrabold ${rank === 1 ? "text-amber-700" : "text-slate-500"}">#${rank} Oldest</td>
      <td class="p-2.5">${stBadge}</td>
      <td class="p-2.5">${prioBadge}</td>
      <td class="p-2.5 font-bold">${esc(u.branch)}</td>
      <td class="p-2.5 font-mono font-bold text-slate-900 select-all">${esc(u.imei)}</td>
      <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(u.code)}</td>
      <td class="p-2.5">${esc(u.grouped)}</td>
      <td class="p-2.5">${esc(u.drDate)}</td>
      <td class="p-2.5 text-right font-extrabold ${u.ageDays >= 180 ? "text-rose-600" : (u.ageDays >= 150 ? "text-amber-700" : "text-slate-800")}">${fmtInt(u.ageDays)}d</td>
      <td class="p-2.5 text-right font-bold ${u.daysUntil6Mo <= 0 ? "text-rose-600" : "text-slate-600"}">${u.daysUntil6Mo <= 0 ? `${Math.abs(u.daysUntil6Mo)}d past` : `${u.daysUntil6Mo}d left`}</td>
      <td class="p-2.5 text-right font-semibold">${fmtPhp(u.unitCost)}</td>
    </tr>`;
  }).join("") : emptyRow(11, "No serialized units match this aging tier.");
}

function copyFifoPriorityList() {
  const locked = getLockedUserBranch(state.activeUser);
  const priorityUnits = state.inStockSerials.filter(u => u.ageDays >= 150 && (!locked || u.branch === locked));
  if (!priorityUnits.length) { toast("Zero units near or over 6 months right now!"); return; }
  const lines = [
    `⏳ FIFO PRIORITY PUSH LIST (Near / Over 6 Months)`,
    `Scope: ${locked || "All Branches"} | Total Units: ${priorityUnits.length}`,
    `────────────────────`
  ];
  priorityUnits.slice(0, 35).forEach((u, idx) => {
    lines.push(`${idx + 1}. [${u.branch}] ${u.code} (${u.grouped}) — IMEI: ${u.imei} (${u.ageDays}d)`);
  });
  copyTextSafe(lines.join("\n"), "FIFO Priority list copied for Viber!");
}

// =========================================================================
// TAB 6: DEFECTIVE / RMA UNITS
// =========================================================================
async function submitDefectiveUnit() {
  if (!hasPermission(state.activeUser, "inv_defective")) { toast("You do not have permission to report defective units."); return; }
  const date = $("defDate").value;
  const branch = getLockedUserBranch(state.activeUser) || $("defBranch").value;
  const imei = $("defImei").value.trim().toUpperCase();
  const imeiKey = normalizeImeiKey(imei);
  const code = $("defCode").value.trim().toUpperCase();
  const grouped = $("defGrouped").value.trim().toUpperCase() || code;
  const qty = imeiKey ? 1 : Math.max(1, Math.round(Number($("defQty").value) || 1));
  const issue = $("defIssue").value.trim();
  const status = $("defStatus").value;
  const rma = $("defRma").value.trim().toUpperCase();

  if (!date) { toast("Select Date Reported."); return; }
  if (!code) { toast("Enter Exact Item Code."); $("defCode").focus(); return; }
  if (!issue) { toast("Enter Defect / Issue Description."); $("defIssue").focus(); return; }

  const txnRef = state.nextDefRef || generateUniqueRef("DEF");
  const reporter = state.activeUser?.name || "STAFF";
  const btn = $("btnSaveDefective");
  btn.disabled = true; btn.textContent = "Saving...";

  try {
    await sbInsertRows("defective_units", [{
        id: `def_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        txn_ref: txnRef,
        reported_date: date,
        branch,
        exact_item_code: code,
        grouped_model: grouped,
        imei,
        imei_key: imeiKey,
        qty,
        issue_desc: issue,
        status,
        rma_ref: rma,
        reported_by: reporter,
        created_at_ms: Date.now()
    }]);

    $("defImei").value = "";
    $("defCode").value = "";
    $("defGrouped").value = "";
    $("defQty").value = 1;
    $("defIssue").value = "";
    $("defRma").value = "";
    await syncAllInventory(false);
    toast(`🛠️ Defective unit logged (${txnRef}) and deducted from sellable SOH!`);
  } catch (err) {
    toast("Save defective failed: " + (err.message || "SQL Error"));
  } finally {
    btn.disabled = false; btn.textContent = "Save Defective / RMA Entry";
  }
}

async function updateDefectiveStatus(id, newStatus) {
  if (!hasPermission(state.activeUser, "inv_defective")) { toast("Not authorized to update defective units."); return; }
  try {
    await sbWriteRow("defective_units", id, { status: newStatus });
    await syncAllInventory(false);
    toast(`Updated defective status to ${newStatus}!`);
  } catch (err) {
    toast("Status update failed: " + (err.message || "SQL Error"));
  }
}

async function deleteDefectiveRow(id, btnEl) {
  if (!hasPermission(state.activeUser, "inv_defective")) { toast("Not authorized to delete defective units."); return; }
  if (btnEl) btnEl.disabled = true;
  try {
    await sbDeleteById("defective_units", id);
    state.armedDeleteKey = "";
    await syncAllInventory(false);
    toast("Defective record deleted.");
  } catch (err) {
    toast("Delete failed: " + (err.message || "SQL Error"));
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

function renderDefectiveTab() {
  const locked = getLockedUserBranch(state.activeUser);
  const q = state.defSearch.trim().toLowerCase();
  const visible = state.defectiveRows.filter(d => {
    if (locked && d.branch !== locked) return false;
    if (q && !`${d.txnRef} ${d.date} ${d.branch} ${d.code} ${d.grouped} ${d.imei} ${d.issue} ${d.status} ${d.rma}`.toLowerCase().includes(q)) return false;
    return true;
  });

  $("defCountSub").textContent = `${fmtInt(visible.length)} defective / RMA record(s)`;
  $("tDefective").innerHTML = visible.length ? visible.slice(0, 200).map(d => `
    <tr class="hover:bg-slate-50">
      <td class="p-2.5 font-mono text-[10px] font-extrabold text-rose-700">${esc(d.txnRef)}</td>
      <td class="p-2.5">${esc(d.date)}</td>
      <td class="p-2.5 font-bold">${esc(d.branch)}</td>
      <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(d.code)}</td>
      <td class="p-2.5 font-mono text-slate-600">${esc(d.imei || "—")}</td>
      <td class="p-2.5 text-right font-extrabold">${fmtInt(d.qty)}</td>
      <td class="p-2.5">${esc(d.issue)}</td>
      <td class="p-2.5">
        <select data-defst="${esc(d.id)}" class="def-st-sel bg-white border border-slate-200 rounded-lg px-2 py-1 text-[11px] font-bold">
          ${["DEFECTIVE - ON HAND", "SENT TO SERVICE / RMA", "RESOLVED"].map(st => `<option value="${esc(st)}" ${d.status === st ? "selected" : ""}>${esc(st)}</option>`).join("")}
        </select>
      </td>
      <td class="p-2.5 text-right">
        <button type="button" data-deldef="${esc(d.id)}" class="def-del-btn px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] font-bold cursor-pointer">Del</button>
      </td>
    </tr>`).join("") : emptyRow(9, "No defective / RMA entries recorded.");
}

// =========================================================================
// CSV EXPORT & TAB SWITCHER
// =========================================================================
function exportActiveTabCsv() {
  const csvCell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const branchNames = getBranchNames();
  let headers = [], rows = [], name = "JCT_Inventory";

  if (state.activeTab === "transfer") {
    name = "JCT_Stock_Transfers";
    headers = ["REF","DATE","FROM","TO","EXACT_CODE","MODEL","IMEI","QTY","STATUS","REQUESTED_BY","APPROVED_BY","RECEIVED_BY","NOTES"];
    rows = state.transfersRows.map(t => [t.txnRef, t.date, t.fromBranch, t.toBranch, t.code, t.grouped, t.imei, t.qty, t.status, t.requestedBy, t.approvedBy, t.receivedBy, t.notes]);
  } else if (state.activeTab === "pcount") {
    name = "JCT_Physical_Counts";
    headers = ["BATCH_REF","DATE","BRANCH","FILE","EXACT_CODE","MODEL","IMEI","COUNTED_QTY","COUNTED_BY","REMARKS"];
    rows = state.pcountRows.map(p => [p.txnRef, p.date, p.branch, p.fileName, p.code, p.grouped, p.imei, p.countedQty, p.countedBy, p.remarks]);
  } else if (state.activeTab === "age") {
    name = "JCT_FIFO_Aging";
    headers = ["STATUS","BRANCH","IMEI","EXACT_CODE","MODEL","DR_DATE","AGE_DAYS","UNIT_COST"];
    rows = state.inStockSerials.map(u => [u.unitStatus, u.branch, u.imei, u.code, u.grouped, u.drDate, u.ageDays, u.unitCost]);
  } else if (state.activeTab === "defective") {
    name = "JCT_Defective_RMA";
    headers = ["REF","DATE","BRANCH","EXACT_CODE","MODEL","IMEI","QTY","ISSUE","STATUS","RMA"];
    rows = state.defectiveRows.map(d => [d.txnRef, d.date, d.branch, d.code, d.grouped, d.imei, d.qty, d.issue, d.status, d.rma]);
  } else if (state.activeTab === "reorder") {
    name = "JCT_Reorder_Suggestions";
    headers = ["EXACT_CODE","MODEL","BRANCH","BRANCH_SOH","DAILY_VELOCITY","REORDER_POINT","SUGGESTED_QTY","EST_COST","URGENCY"];
    rows = state.reorderSuggestions.map(s => [s.code, s.grouped, s.branch, s.currentSoh, s.dailyVelocity, Math.ceil(s.reorderPoint), s.suggestedQty, s.estCost, s.urgency]);
  } else {
    name = "JCT_Sellable_SOH";
    headers = ["EXACT_CODE","MODEL",...branchNames,"TOTAL_SOH","EST_COST"];
    rows = state.skuMatrixList.map(s => [s.code, s.grouped, ...branchNames.map(b => (s.branchSoh && s.branchSoh[b]) || 0), s.soh, s.sohCost]);
  }

  if (!rows.length) { toast("No rows to export."); return; }
  const lines = [headers.join(","), ...rows.map(r => r.map(csvCell).join(","))];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `${name}_${getManilaTodayStr()}.csv`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`Exported ${fmtInt(rows.length)} rows to CSV!`);
}

function switchTab(tab) {
  if (!isTabAllowed(tab)) {
    toast("You do not have access to this Inventory sub-module.");
    return;
  }
  state.activeTab = tab;
  document.querySelectorAll(".inv-panel").forEach(p => p.classList.add("hidden"));
  $("tab-" + tab)?.classList.remove("hidden");
  document.querySelectorAll(".inv-tab").forEach(b => {
    const on = b.dataset.tab === tab;
    const hiddenCls = isTabAllowed(b.dataset.tab) ? "" : " hidden";
    b.className = "inv-tab flex-1 min-w-[130px] py-2.5 px-3 rounded-xl text-xs sm:text-sm cursor-pointer " + (on ? "font-bold bg-slate-900 text-white" : "font-semibold text-slate-600 hover:bg-slate-100") + hiddenCls;
  });
}

// =========================================================================
// BOOTSTRAP
// =========================================================================
async function initInventoryModule() {
  if (window.__JCT_INVENTORY_INIT__) return;
  window.__JCT_INVENTORY_INIT__ = true;
  if (typeof refreshIcons !== "function" || typeof sbFetch !== "function") {
    const syncEl = document.getElementById("syncText");
    if (syncEl) syncEl.textContent = "Missing jct-shared.js — open via local server inside titanium-portal-2026";
    const guard = document.getElementById("authGuardOverlay");
    if (guard) guard.classList.remove("hidden");
    return;
  }
  refreshIcons();

  const ok = await initInheritedSession();
  if (!ok) return;

  try {
    const navTo = sessionStorage.getItem("JCT_NAV_TO");
    const navTab = sessionStorage.getItem("JCT_NAV_TAB");
    if (navTo === "inventory.html" && navTab) {
      sessionStorage.removeItem("JCT_NAV_TO");
      sessionStorage.removeItem("JCT_NAV_TAB");
      setTimeout(() => switchTab(navTab), 300);
    }
  } catch (_) {}

  const today = getManilaTodayStr();
  $("trDate").value = today;
  $("pcDate").value = today;
  $("defDate").value = today;
  $("cmpPcStart").value = today.slice(0, 8) + "01";
  $("cmpPcEnd").value = today;
  $("cmpSohEnd").value = today;

  window.addEventListener("pagehide", () => stampAccessTimeOut(true));
  window.addEventListener("beforeunload", () => stampAccessTimeOut(true));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && state.accessSessionId) sendAccessHeartbeat(); });

  $("btnSignOut").addEventListener("click", handleSignOutToHome);
  $("btnSyncAll").addEventListener("click", () => syncAllInventory(true));
  $("btnCopyFifo").addEventListener("click", copyFifoPriorityList);
  $("btnExportCsv").addEventListener("click", exportActiveTabCsv);

  // Batch item master upload
  $("btnDownloadItemTemplate").addEventListener("click", downloadItemMasterTemplate);
  $("btnPickItemExcel").addEventListener("click", () => $("itemExcelFile").click());
  $("itemExcelFile").addEventListener("change", e => {
    const f = e.target.files && e.target.files[0];
    handleItemMasterExcelFile(f);
  });
  $("btnSaveItemBatch").addEventListener("click", saveItemMasterBatch);

  document.querySelectorAll(".inv-tab").forEach(btn => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));

  $("tSohMatrix").addEventListener("click", e => {
    const tr = e.target.closest(".soh-copy-row");
    if (!tr) return;
    const sku = state.skuMatrixList.find(x => x.code === tr.dataset.sohcode);
    if (!sku) return;
    const lines = [`📦 SOH Check: ${sku.code} (${sku.grouped})`, `Total Sellable SOH: ${fmtInt(sku.soh)}`];
    getBranchNames().forEach(bName => {
      const qVal = (sku.branchSoh && sku.branchSoh[bName]) || 0;
      if (qVal !== 0) lines.push(`• ${bName}: ${fmtInt(qVal)}`);
    });
    copyTextSafe(lines.join("\n"), `Copied ${sku.code} branch stock for Viber!`);
  });

  $("tReorderSuggestions").addEventListener("click", e => {
    const btn = e.target.closest(".copy-reorder-btn");
    if (!btn) return;
    const [code, branch, qty] = (btn.dataset.reorder || "").split("|");
    if (code) copyTextSafe(`${code} | ${branch} | Order Qty: ${qty}`, `Copied ${code} reorder suggestion!`);
  });

  $("tTransfers").addEventListener("click", e => {
    const apprBtn = e.target.closest(".tr-appr-btn");
    if (apprBtn) { approveTransfer(apprBtn.dataset.apprid, apprBtn); return; }
    const rejBtn = e.target.closest(".tr-rej-btn");
    if (rejBtn) { openRejectTransferModal(rejBtn.dataset.rejid); return; }
    const rcvBtn = e.target.closest(".tr-rcv-btn");
    if (rcvBtn) { confirmReceiveTransfer(rcvBtn.dataset.rcvid, rcvBtn); return; }
    const delBtn = e.target.closest(".tr-del-btn");
    if (delBtn) {
      const key = `tr_${delBtn.dataset.deltr}`;
      if (state.armedDeleteKey !== key) {
        state.armedDeleteKey = key;
        delBtn.textContent = "Confirm?";
        delBtn.className = "tr-del-btn px-1.5 py-1 rounded bg-rose-600 text-white text-[10px] font-bold cursor-pointer";
        setTimeout(() => { if (state.armedDeleteKey === key) { state.armedDeleteKey = ""; renderTransfersTab(); } }, 3500);
        return;
      }
      deleteTransfer(delBtn.dataset.deltr, delBtn);
    }
  });

  $("tPCounts").addEventListener("click", e => {
    const delBtn = e.target.closest(".pc-del-btn");
    if (!delBtn) return;
    const key = `pc_${delBtn.dataset.delpc}`;
    if (state.armedDeleteKey !== key) {
      state.armedDeleteKey = key;
      delBtn.textContent = "Confirm?";
      delBtn.className = "pc-del-btn px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold cursor-pointer";
      setTimeout(() => { if (state.armedDeleteKey === key) { state.armedDeleteKey = ""; renderPCountsTab(); } }, 3500);
      return;
    }
    deletePCountRow(delBtn.dataset.delpc, delBtn);
  });

  $("tDefective").addEventListener("change", e => {
    const sel = e.target.closest(".def-st-sel");
    if (sel) updateDefectiveStatus(sel.dataset.defst, sel.value);
  });
  $("tDefective").addEventListener("click", e => {
    const delBtn = e.target.closest(".def-del-btn");
    if (!delBtn) return;
    const key = `def_${delBtn.dataset.deldef}`;
    if (state.armedDeleteKey !== key) {
      state.armedDeleteKey = key;
      delBtn.textContent = "Confirm?";
      delBtn.className = "def-del-btn px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold cursor-pointer";
      setTimeout(() => { if (state.armedDeleteKey === key) { state.armedDeleteKey = ""; renderDefectiveTab(); } }, 3500);
      return;
    }
    deleteDefectiveRow(delBtn.dataset.deldef, delBtn);
  });

  $("fSohStatus").addEventListener("change", e => { state.sohStatusFilter = e.target.value; renderSohTab(); });
  $("fSohSearch").addEventListener("input", debounce(e => { state.sohSearch = e.target.value; renderSohTab(); }, 180));

  $("trFrom").addEventListener("change", () => {
    const fromVal = $("trFrom").value;
    const toChoices = getBranchNames().filter(b => b !== fromVal);
    $("trTo").innerHTML = toChoices.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
  });
  $("trImei").addEventListener("input", handleTransferImeiInput);
  attachInvSkuDropdown($("trCode"), $("trCodeDropdown"), picked => {
    $("trGrouped").value = picked.grouped;
  });
  $("btnSaveTransfer").addEventListener("click", submitTransferRequest);
  $("fTransferStatus").addEventListener("change", e => { state.transferStatusFilter = e.target.value; renderTransfersTab(); });
  $("fTransferSearch").addEventListener("input", debounce(e => { state.transferSearch = e.target.value; renderTransfersTab(); }, 180));
  $("btnCloseRejectTransfer").addEventListener("click", () => $("rejectTransferModal").classList.add("hidden"));
  $("btnCancelRejectTransfer").addEventListener("click", () => $("rejectTransferModal").classList.add("hidden"));
  $("btnConfirmRejectTransfer").addEventListener("click", confirmRejectTransfer);

  $("btnDownloadPcTemplate").addEventListener("click", downloadPCountTemplate);
  $("btnTriggerPcExcel").addEventListener("click", () => $("pcExcelFile").click());
  $("pcExcelFile").addEventListener("change", e => handlePCountExcelFile(e.target.files?.[0]));
  $("btnClearPcPreview").addEventListener("click", () => {
    state.pendingPcRows = [];
    state.pendingPcFileName = "";
    $("pcPreviewCard").classList.add("hidden");
    $("pcSelectedFileLabel").textContent = "No file attached yet";
    $("btnSavePCountBatch").disabled = true;
  });
  $("btnSavePCountBatch").addEventListener("click", savePCountBatchToSupabase);
  $("fPCountLogSearch").addEventListener("input", debounce(e => { state.pcountLogSearch = e.target.value; renderPCountsTab(); }, 180));

  ["cmpBranch", "cmpPcStart", "cmpPcEnd", "cmpSohStart", "cmpSohEnd", "cmpVarianceFilter"].forEach(id => {
    $(id).addEventListener("change", renderCompareTab);
  });

  $("fAgeBranch").addEventListener("change", e => { if (!getLockedUserBranch(state.activeUser)) { state.ageBranch = e.target.value; renderAgeTrackerTab(); } });
  document.querySelectorAll(".age-tier-btn").forEach(btn => btn.addEventListener("click", () => {
    state.ageTier = btn.dataset.agetier;
    document.querySelectorAll(".age-tier-btn").forEach(b => {
      const on = b.dataset.agetier === state.ageTier;
      b.className = "age-tier-btn px-2.5 py-1 rounded-lg text-xs cursor-pointer " + (on ? "font-extrabold bg-amber-500 text-slate-950" : "font-semibold text-slate-600");
    });
    renderAgeTrackerTab();
  }));
  $("fAgeSearch").addEventListener("input", debounce(e => { state.ageSearch = e.target.value; renderAgeTrackerTab(); }, 180));

  $("defImei").addEventListener("input", () => {
    const key = normalizeImeiKey($("defImei").value);
    if (!key) return;
    $("defQty").value = 1;
    const info = state.imeiCatalog[key];
    if (info) {
      $("defCode").value = info.code;
      $("defGrouped").value = info.grouped;
      if (!getLockedUserBranch(state.activeUser) && info.branch) $("defBranch").value = info.branch;
    }
  });
  attachInvSkuDropdown($("defCode"), $("defCodeDropdown"), picked => {
    $("defGrouped").value = picked.grouped;
  });
  $("btnSaveDefective").addEventListener("click", submitDefectiveUnit);
  $("fDefSearch").addEventListener("input", debounce(e => { state.defSearch = e.target.value; renderDefectiveTab(); }, 180));

  const refreshReorder = () => {
    state.reorderLeadTime = Math.max(1, Math.round(Number($("reorderLeadTime").value) || 7));
    state.reorderSafetyDays = Math.max(0, Math.round(Number($("reorderSafetyDays").value) || 3));
    state.reorderLookbackDays = Math.max(7, Math.round(Number($("reorderLookbackDays").value) || 30));
    calcReorderSuggestions();
    renderReorderSuggestions();
  };
  $("btnCalcReorder").addEventListener("click", refreshReorder);
  $("reorderLeadTime").addEventListener("change", refreshReorder);
  $("reorderSafetyDays").addEventListener("change", refreshReorder);
  $("reorderLookbackDays").addEventListener("change", refreshReorder);
  $("btnCreatePoFromReorder").addEventListener("click", () => {
    const lines = state.reorderSuggestions.map(s => `${s.code} | ${s.branch} | Order Qty: ${s.suggestedQty}`).join("\n");
    const text = `REORDER SUGGESTIONS (${getManilaTodayStr()})\nLead Time: ${state.reorderLeadTime}d | Safety: ${state.reorderSafetyDays}d\n\n${lines}`;
    copyTextSafe(text, "Reorder suggestions copied to clipboard!");
  });

  hydrateFromCache();
  await syncAllInventory(false);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initInventoryModule);
else initInventoryModule();