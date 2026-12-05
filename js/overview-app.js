    // =========================================================================
    // CONFIG — MODULE 1: OVERVIEW (FIXED & PROTOTYPE-SAFE)
    // =========================================================================
    const CURRENT_PAGE_NAME = "Overview Module";
    const CACHE_LOGISTICS_KEY = (window.JCT_DEFAULTS && window.JCT_DEFAULTS.CACHE_LOGISTICS_KEY) || "JCT_CACHE_LOGISTICS_2026";
    const CACHE_OV_SNAP_KEY = "JCT_CACHE_OV_SNAP_" + (window.JCT_YEAR || new Date().getFullYear());

    let MONTHS = monthLabels(window.JCT_YEAR || new Date().getFullYear());
    const FALLBACK_BRANCHES = (window.JCT_DEFAULTS && window.JCT_DEFAULTS.BRANCHES) || ["SES MEGA","SES GC","AYALA","SES CALOOCAN","TMEI MEGA","TMEI GC","ONLINE","SPS SAN PEDRO"];
    const COLORS = ["#4f46e5","#10b981","#f59e0b","#0ea5e9","#ec4899","#8b5cf6","#14b8a6","#f97316","#64748b"];
    const CARE_PLUS_RE = /(^|[\s\-\/(])(SAMSUNG\s*CARE\s*(\+|PLUS)?|CARE\+|SC\+|S-?CARE\s*(\+|PLUS)?)($|[\s\-\/)])/i;
    const PRESETS = [
      { id: "ALL", label: "All Year" },
      { id: "TODAY", label: "Today" },
      { id: "YESTERDAY", label: "Yesterday" },
      { id: "LAST7", label: "Last 7 Days" },
      { id: "MTD", label: "This Month" },
      { id: "LAST_MONTH", label: "Last Month" }
    ];

    const state = {
      activeUser: null,
      accessSessionId: "",
      accessTimeInMs: 0,
      heartbeatTimer: null,
      branches: [...FALLBACK_BRANCHES],
      salesRows: [],
      filteredSales: [],
      poRows: [],
      delivRows: [],
      transfersRows: [],
      defectiveRows: [],
      eodRows: [],
      unitLifecycleList: [],
      branchSohSummary: Object.create(null),
      activeTab: "dashboard",
      basis: "net",
      branch: "ALL",
      year: window.JCT_YEAR || new Date().getFullYear(),
      month: "ALL",
      docType: "ALL",
      brand: "ALL",
      fl: "ALL",
      start: "",
      end: "",
      datePreset: "ALL",
      search: "",
      modelSearch: "",
      trackerStatus: "ALL",
      trackerSearch: "",
      eodSearch: "",
      commBaseRate: 2,
      commTier1: 50000,
      commTier2: 100000,
      sort: {
        branches: { key: "net", dir: "desc" },
        models:   { key: "net", dir: "desc" },
        fl:       { key: "net", dir: "desc" }
      },
      charts: {},
      isSyncing: false
    };

    const fmtAxisPhp = (v) => {
      const a = Math.abs(v);
      if (a >= 1e6) return "₱" + (v / 1e6).toFixed(1) + "M";
      if (a >= 1e3) return "₱" + Math.round(v / 1e3) + "K";
      return "₱" + Math.round(v);
    };

    function parseNumInput(el, fallbackVal, minVal = 0, maxVal = Infinity) {
      const raw = el ? String(el.value).trim() : "";
      if (raw === "") return fallbackVal;
      const num = Number(raw);
      if (!Number.isFinite(num)) return fallbackVal;
      return Math.max(minVal, Math.min(maxVal, num));
    }

    function getEffectiveBranch() {
      return getLockedUserBranch(state.activeUser) || state.branch;
    }

    function setPill(mode, text) {
      const pill = $("syncPill"), dot = $("syncDot"), lbl = $("syncText");
      if (!pill || !dot || !lbl) return;
      lbl.textContent = text;
      const map = {
        live: ["bg-emerald-50 text-emerald-700 border-emerald-200", "bg-emerald-500"],
        warn: ["bg-amber-50 text-amber-700 border-amber-200", "bg-amber-500 animate-pulse"],
        err:  ["bg-rose-50 text-rose-700 border-rose-200", "bg-rose-500"]
      };
      const [pCls, dCls] = map[mode] || map.warn;
      pill.className = "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold border " + pCls;
      dot.className = "w-1.5 h-1.5 rounded-full " + dCls;
    }

    // =========================================================================
    // SESSION GUARD & PRESENCE TRACKING
    // =========================================================================
    async function verifyHomeSessionPin(pin) {
      const clean = String(pin || "").trim();
      if (!clean) return null;
      try {
        const { data } = await sbFetch("rpc/verify_staff_pin", { method: "POST", body: { p_pin: clean } });
        if (Array.isArray(data) && data.length > 0) {
          const u = data[0];
          const userObj = {
            id: u.id,
            name: String(u.name || "").toUpperCase(),
            role: String(u.role || "STAFF").toUpperCase(),
            branch: String(u.branch || "ALL").toUpperCase(),
            allowed_modules: parseAllowedModules(u.allowed_modules),
            pin: clean,
            source: "RPC"
          };
          writeCachedPinUser(clean, userObj);
          return userObj;
        }
        return null;
      } catch (_) {
        try {
          const { data } = await sbFetch(`pos_users?select=id,name,pin,role,branch,allowed_modules,is_active&pin=eq.${encodeURIComponent(clean)}&is_active=eq.true&limit=1`);
          if (Array.isArray(data) && data.length > 0) {
            const u = data[0];
            const userObj = {
              id: u.id,
              name: String(u.name || "").toUpperCase(),
              role: String(u.role || "STAFF").toUpperCase(),
              branch: String(u.branch || "ALL").toUpperCase(),
              allowed_modules: parseAllowedModules(u.allowed_modules),
              pin: clean,
              source: "SQL"
            };
            writeCachedPinUser(clean, userObj);
            return userObj;
          }
          return null;
        } catch (err) {
          if (err.status === 404) {
            const fb = FALLBACK_STARTER_USERS.find(u => u.pin === clean);
            return fb ? { ...fb, source: "FALLBACK" } : null;
          }
          return "OFFLINE_TRUST";
        }
      }
    }

    function applyVerifiedUserToUi(user) {
      user.allowed_modules = parseAllowedModules(user.allowed_modules);
      state.activeUser = user;
      const locked = getLockedUserBranch(state.activeUser);
      $("userUidLabel").textContent = locked ? `${user.name} • ${locked}` : `${user.name} • ${user.role}`;
      $("btnSignOut")?.classList.remove("hidden");

      if (locked) {
        state.branch = locked;
        if ($("storeLockNotice") && $("storeLockNoticeText")) {
          $("storeLockNoticeText").textContent = `Store Locked: ${locked} (${user.role})`;
          $("storeLockNotice").classList.remove("hidden");
        }
      }

      const canDash = hasPermission(state.activeUser, "ov_dashboard");
      const canTracker = hasPermission(state.activeUser, "ov_tracker");
      document.querySelector('.ov-tab[data-tab="dashboard"]')?.classList.toggle("hidden", !canDash);
      document.querySelector('.ov-tab[data-tab="tracker"]')?.classList.toggle("hidden", !canTracker);
      if (!canDash && canTracker) switchTab("tracker");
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
            if (verified && verified !== "OFFLINE_TRUST") applyVerifiedUserToUi(verified);
            else if (verified === null) handleSignOutToHome();
          }).catch(() => {});
          startOverviewAccessSession();
          return true;
        }

        const verified = await verifyHomeSessionPin(saved.pin);
        if (verified && verified !== "OFFLINE_TRUST") {
          applyVerifiedUserToUi(verified);
          startOverviewAccessSession();
          return true;
        }
      }

      $("authGuardOverlay")?.classList.remove("hidden");
      return false;
    }

    function handleSignOutToHome() {
      stampOverviewTimeOut(false);
      if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
      try {
        localStorage.removeItem(SESSION_STORAGE_KEY);
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
        sessionStorage.removeItem(CACHE_PIN_VERIFY_KEY);
      } catch (_) {}
      window.location.href = "./index.html";
    }

    async function startOverviewAccessSession() {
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
        if (document.visibilityState === "visible") sendOverviewHeartbeat();
      }, 45000);
    }

    function sendOverviewHeartbeat() {
      if (!state.accessSessionId) return;
      const nowIso = new Date().toISOString();
      const mins = round2((Date.now() - state.accessTimeInMs) / 60000);
      sbFetch(`site_access_logs?id=eq.${encodeURIComponent(state.accessSessionId)}`, {
        method: "PATCH",
        headers: { "Prefer": "return=minimal" },
        body: { last_seen: nowIso, duration_mins: mins, status: "ONLINE" }
      }).catch(() => {});
    }

    function stampOverviewTimeOut(useKeepalive = true) {
      if (!state.accessSessionId) return;
      const nowIso = new Date().toISOString();
      const mins = round2((Date.now() - state.accessTimeInMs) / 60000);
      const headers = { "apikey": SUPABASE_KEY, "Content-Type": "application/json", "Prefer": "return=minimal" };
      if (SUPABASE_KEY.startsWith("eyJ")) headers["Authorization"] = "Bearer " + SUPABASE_KEY;
      try {
        fetch(`${SUPABASE_URL}/rest/v1/site_access_logs?id=eq.${encodeURIComponent(state.accessSessionId)}`, {
          method: "PATCH", keepalive: useKeepalive, headers,
          body: JSON.stringify({ last_seen: nowIso, time_out: nowIso, duration_mins: mins, status: "OFFLINE" })
        }).catch(() => {});
      } catch (_) {}
    }

    // =========================================================================
    // DATA LOADERS, PROTOTYPE-SAFE SOH ENGINE & UNIT LIFECYCLE TRACKER
    // =========================================================================
    function hydrateOverviewFromCache() {
      try {
        const logRaw = sessionStorage.getItem(CACHE_LOGISTICS_KEY);
        if (logRaw) {
          const logCache = JSON.parse(logRaw);
          if (Array.isArray(logCache.poRows)) state.poRows = logCache.poRows;
          if (Array.isArray(logCache.delivRows)) state.delivRows = logCache.delivRows;
        }

        const ovRaw = sessionStorage.getItem(CACHE_OV_SNAP_KEY);
        if (ovRaw) {
          const snap = JSON.parse(ovRaw);
          if (Array.isArray(snap.branches) && snap.branches.length) state.branches = snap.branches;
          if (Array.isArray(snap.salesRows)) state.salesRows = snap.salesRows;
          if (Array.isArray(snap.transfersRows)) state.transfersRows = snap.transfersRows;
          if (Array.isArray(snap.defectiveRows)) state.defectiveRows = snap.defectiveRows;
          if (Array.isArray(snap.eodRows)) state.eodRows = snap.eodRows;

          const locked = getLockedUserBranch(state.activeUser);
          if (locked) state.branch = locked;

          buildUnitLifecycleAndSoh();
          populateDropdowns();
          renderBranchPills();
          renderDatePresetPills();
          applyFiltersAndRender();
          $("stockCatalogText").textContent = `${fmtInt(state.poRows.length)} PO • ${fmtInt(state.delivRows.length)} DR`;
          setPill("live", `Cached • ${fmtInt(state.salesRows.length)} POS rows`);
        }
      } catch (_) {}
    }

    function persistOverviewCache() {
      try {
        sessionStorage.setItem(CACHE_OV_SNAP_KEY, JSON.stringify({
          ts: Date.now(),
          branches: state.branches,
          salesRows: state.salesRows,
          transfersRows: state.transfersRows,
          defectiveRows: state.defectiveRows,
          eodRows: state.eodRows
        }));
      } catch (_) {}
    }

    async function loadStandaloneLogistics(forceSheetRefresh = false) {
      let sheetPo = [], sheetDeliv = [];
      try {
        const apiUrl = forceSheetRefresh ? `${LOGISTICS_API_URL}?refresh=1` : LOGISTICS_API_URL;
        const res = await fetch(apiUrl, { method: "GET", redirect: "follow" });
        if (res.ok) {
          const json = await res.json();
          sheetPo = Array.isArray(json?.poRows) ? json.poRows : [];
          sheetDeliv = Array.isArray(json?.delivRows) ? json.delivRows : [];
          try {
            sessionStorage.setItem(CACHE_LOGISTICS_KEY, JSON.stringify({
              ts: Date.now(),
              poRows: sheetPo,
              delivRows: sheetDeliv
            }));
          } catch (_) {}
        }
      } catch (_) {}

      let sbPo = [], sbDr = [];
      try {
        const [poData, drData] = await Promise.all([
          sbFetchAllPages("purchase_orders?select=*&order=po_date.desc", 10).catch(() => []),
          sbFetchAllPages("deliveries_received?select=*&order=delivery_date.desc", 10).catch(() => [])
        ]);
        sbPo = poData.map(p => [
          p.po_date, p.month, p.branch, p.po_no, p.model_code, "", p.model || p.model_code, p.color || "",
          p.category || "", p.line_type || "", p.srp || 0, p.qty || 0, p.unit_cost || 0, p.total_amt || 0,
          p.served_qty || 0, p.bal_qty || 0
        ]);
        sbDr = drData.map(d => [
          d.delivery_date, d.month, d.source_tab || "SAMSUNG", d.supplier || "SAMSUNG", d.branch,
          d.dr_no, d.po_no || "", d.qty || 1, d.model || d.exact_item_code, d.variant || "", d.color || "",
          d.imei || "", d.item_type || "SERIALIZED", d.is_foc ? 1 : 0, d.unit_cost || 0, d.line_cost || 0,
          d.line_srp || 0, d.remarks || "", d.exact_item_code, d.grouped_model_color || d.model || d.exact_item_code
        ]);
      } catch (_) {}

      state.poRows = [...sbPo, ...sheetPo];
      state.delivRows = [...sbDr, ...sheetDeliv];
    }

    function normalizeSalesRow(r) {
      const date = String(r.sale_date || "").trim();
      const qty = r.qty !== null && r.qty !== undefined && r.qty !== "" ? Number(r.qty) : 1;
      const track = String(r.track_mode || "").toUpperCase();
      const docType = String(r.doc_type || "SALES INVOICE").toUpperCase();
      const status = String(r.status || "ACTIVE").toUpperCase();
      const isSplit = track === "SPLIT_PAYMENT" || qty === 0;
      const brand = String(r.brand || "").toUpperCase();
      const model = String(r.model || "").toUpperCase();
      const imei = String(r.imei || "").trim().toUpperCase();
      const imeiKey = r.imei_key || normalizeImeiKey(imei);
      const net = Number(r.tender_amount) || 0;
      const gross = Number(r.total) || (isSplit ? 0 : net);
      const cost = Number(r.cost) || 0;
      const disc = round2(
        (Number(r.discount) || 0) + (Number(r.bank_discount) || 0) + (Number(r.external_dscnt) || 0) +
        (Number(r.titu_value) || 0) + (Number(r.titu_token) || 0) + (Number(r.compasia_token) || 0)
      );
      return {
        id: r.id,
        txnRef: String(r.txn_ref || r.si || "").trim().toUpperCase(),
        date,
        month: String(r.month || "").trim(),
        year: rowYear(r),
        branch: String(r.branch || "").trim().toUpperCase(),
        si: String(r.si || "").trim().toUpperCase(),
        docType,
        status,
        brand,
        model,
        grouped: String(r.grouped_model || model).trim().toUpperCase(),
        imei,
        imeiKey,
        qty: Number.isFinite(qty) ? qty : 0,
        net,
        gross,
        cost,
        disc,
        mop: String(r.mop || "CASH").trim().toUpperCase(),
        customer: String(r.customer || "").trim(),
        fl: String(r.fl || "UNASSIGNED").trim().toUpperCase(),
        isSplit,
        isPhysical: Boolean(!isSplit && docType !== "COLLECTION / AR" && status !== "CONVERTED" && qty !== 0 && !CARE_PLUS_RE.test(brand + " " + model)),
        createdAtMs: Number(r.created_at_ms) || 0
      };
    }

    function buildUnitLifecycleAndSoh() {
      const branchNames = state.branches;
      const byBr = Object.create(null);
      branchNames.forEach(b => { byBr[b] = { soh: 0, inTransit: 0, defective: 0 }; });

      const skuMap = Object.create(null);
      const ensureSku = (code, grouped) => {
        if (!skuMap[code]) {
          const byBranch = Object.create(null);
          branchNames.forEach(b => { byBranch[b] = { deliv: 0, trNet: 0, sold: 0, def: 0 }; });
          skuMap[code] = { code, grouped: grouped || code, byBranch };
        }
        return skuMap[code];
      };

      const unitMap = Object.create(null);
      const seenDrImeis = new Set();

      state.delivRows.forEach(r => {
        if (!Array.isArray(r) || !r[0]) return;
        const isFoc = Boolean(Number(r[13]) === 1);
        if (isFoc) return;
        const origBr = String(r[4] || "").trim().toUpperCase();
        const qty = Number(r[7]) || 0;
        const imei = String(r[11] || "").trim().toUpperCase();
        const imeiKey = normalizeImeiKey(imei);
        const itemType = String(r[12] || (qty <= 1 ? "SERIALIZED" : "NON-SERIALIZED")).toUpperCase();
        const code = String(r[18] || r[8] || "").trim().toUpperCase();
        const grouped = String(r[19] || r[8] || code).trim().toUpperCase();
        const drDate = String(r[0] || "").trim();
        const drNo = String(r[5] || "").trim();

        if (imeiKey && itemType === "SERIALIZED") {
          if (seenDrImeis.has(imeiKey)) return;
          seenDrImeis.add(imeiKey);
          unitMap[imeiKey] = {
            imei, imeiKey, code, grouped,
            currentBranch: origBr,
            drOrigin: `${origBr} • DR#${drNo || "—"} (${drDate})`,
            ageDays: computeDaysAgo(drDate),
            status: "AVAILABLE",
            trail: [`Delivered to ${origBr} (${drDate})`]
          };
        }

        if (!code) return;
        const s = ensureSku(code, grouped);
        if (!s.byBranch[origBr]) s.byBranch[origBr] = { deliv: 0, trNet: 0, sold: 0, def: 0 };
        s.byBranch[origBr].deliv += qty;
      });

      const ascTransfers = [...state.transfersRows].sort((a, b) => (Number(a.created_at_ms) || 0) - (Number(b.created_at_ms) || 0));
      ascTransfers.forEach(t => {
        const st = String(t.status || "").toUpperCase();
        const fromB = String(t.from_branch || "").trim().toUpperCase();
        const toB = String(t.to_branch || "").trim().toUpperCase();
        const k = t.imei_key || normalizeImeiKey(t.imei);
        const qty = Number(t.qty) || 1;
        const code = (k && unitMap[k]) ? unitMap[k].code : String(t.exact_item_code || "").trim().toUpperCase();

        if (st === "COMPLETED" || st === "IN_TRANSIT") {
          if (code && fromB && toB) {
            const s = ensureSku(code, t.grouped_model || code);
            if (!s.byBranch[fromB]) s.byBranch[fromB] = { deliv: 0, trNet: 0, sold: 0, def: 0 };
            if (!s.byBranch[toB]) s.byBranch[toB] = { deliv: 0, trNet: 0, sold: 0, def: 0 };
            s.byBranch[fromB].trNet -= qty;
            if (st === "COMPLETED") {
              s.byBranch[toB].trNet += qty;
            } else {
              if (!byBr[toB]) byBr[toB] = { soh: 0, inTransit: 0, defective: 0 };
              byBr[toB].inTransit += qty;
            }
          }
        }

        if (k && unitMap[k]) {
          if (st === "PENDING_APPROVAL") {
            unitMap[k].status = "PENDING_TRANSFER";
            unitMap[k].trail.push(`Pending transfer ${fromB} → ${toB} (${t.transfer_date})`);
          } else if (st === "IN_TRANSIT") {
            unitMap[k].status = "IN_TRANSIT";
            unitMap[k].currentBranch = `${fromB} → ${toB}`;
            unitMap[k].trail.push(`Approved In Transit ${fromB} → ${toB}`);
          } else if (st === "COMPLETED") {
            unitMap[k].status = "AVAILABLE";
            unitMap[k].currentBranch = toB;
            unitMap[k].trail.push(`Received at ${toB} (${t.transfer_date})`);
          }
        }
      });

      const ascSales = [...state.salesRows].sort((a, b) => a.createdAtMs - b.createdAtMs);
      ascSales.forEach(s => {
        if (s.isPhysical && s.model) {
          const code = (s.imeiKey && unitMap[s.imeiKey]) ? unitMap[s.imeiKey].code : s.model;
          const entry = ensureSku(code, s.grouped);
          if (!entry.byBranch[s.branch]) entry.byBranch[s.branch] = { deliv: 0, trNet: 0, sold: 0, def: 0 };
          entry.byBranch[s.branch].sold += s.qty;
        }
        if (s.imeiKey && unitMap[s.imeiKey]) {
          if (s.docType === "RESERVATION SLIP" && s.status === "ACTIVE") {
            unitMap[s.imeiKey].status = "RESERVED";
            unitMap[s.imeiKey].trail.push(`Reserved (${s.txnRef}) for ${s.customer || "Customer"}`);
          } else if (s.docType === "SALES RETURN" || s.qty < 0) {
            unitMap[s.imeiKey].status = "AVAILABLE";
            unitMap[s.imeiKey].currentBranch = s.branch;
            unitMap[s.imeiKey].trail.push(`Returned (${s.txnRef}) at ${s.branch}`);
          } else if (s.docType === "SALES INVOICE") {
            unitMap[s.imeiKey].status = "SOLD";
            unitMap[s.imeiKey].currentBranch = s.branch;
            unitMap[s.imeiKey].trail.push(`Sold (${s.txnRef} / SI#${s.si}) to ${s.customer || "Walk-in"}`);
          }
        }
      });

      state.defectiveRows.forEach(d => {
        if (String(d.status || "").toUpperCase() === "RESOLVED") return;
        const br = String(d.branch || "").trim().toUpperCase();
        const qty = Number(d.qty) || 1;
        const k = d.imei_key || normalizeImeiKey(d.imei);
        const code = (k && unitMap[k]) ? unitMap[k].code : String(d.exact_item_code || "").trim().toUpperCase();
        if (code && br) {
          const entry = ensureSku(code, d.grouped_model || code);
          if (!entry.byBranch[br]) entry.byBranch[br] = { deliv: 0, trNet: 0, sold: 0, def: 0 };
          entry.byBranch[br].def += qty;
          if (!byBr[br]) byBr[br] = { soh: 0, inTransit: 0, defective: 0 };
          byBr[br].defective += qty;
        }
        if (k && unitMap[k]) {
          unitMap[k].status = "DEFECTIVE";
          unitMap[k].trail.push(`Marked Defective (${d.txn_ref || d.id}): ${d.issue_desc || ""}`);
        }
      });

      Object.values(skuMap).forEach(s => {
        Object.entries(s.byBranch).forEach(([b, c]) => {
          if (!byBr[b]) byBr[b] = { soh: 0, inTransit: 0, defective: 0 };
          byBr[b].soh += (c.deliv + c.trNet - c.sold - c.def);
        });
      });

      state.branchSohSummary = byBr;
      state.unitLifecycleList = Object.values(unitMap).sort((a, b) => b.ageDays - a.ageDays);
    }

    async function syncLive(showToastMsg = false) {
      if (state.isSyncing) return;
      state.isSyncing = true;
      $("syncIcon")?.classList.add("spin");
      $("btnSyncLabel").textContent = "Syncing...";
      setPill("warn", "Syncing Live Data...");

      try {
        await window.jctYearReady;
        const DSR_TABLE = window.JCT_DSR_TABLE || window.JCT_DSR_FALLBACK || "dsr";
        const [brData, salesRaw, trRaw, defRaw, eodRaw] = await Promise.all([
          sbFetch("pos_branches?select=name,sort_order&is_active=eq.true&order=sort_order.asc,name.asc").then(r => r.data).catch(() => null),
          sbFetchAllPages(DSR_TABLE + "?select=*&status=neq.VOIDED&order=sale_date.desc,created_at_ms.desc", 50).catch(() => []),
          sbFetchAllPages("stock_transfers?select=*&order=transfer_date.desc,created_at_ms.desc", 20).catch(() => []),
          sbFetchAllPages("defective_units?select=*&order=reported_date.desc,created_at_ms.desc", 10).catch(() => []),
          sbFetchAllPages("eod_reports?select=*&order=eod_date.desc,created_at_ms.desc", 10).catch(() => []),
          loadStandaloneLogistics(showToastMsg)
        ]);

        if (Array.isArray(brData) && brData.length) {
          state.branches = brData.map(b => String(b.name || "").trim().toUpperCase()).filter(Boolean);
          const locked = getLockedUserBranch(state.activeUser);
          if (locked) state.branch = locked;
          else if (state.branch !== "ALL" && !state.branches.includes(state.branch)) state.branch = "ALL";
        }

        state.salesRows = salesRaw.map(normalizeSalesRow);
        state.transfersRows = trRaw;
        state.defectiveRows = defRaw;
        state.eodRows = eodRaw;
        persistOverviewCache();

        buildUnitLifecycleAndSoh();
        populateDropdowns();
        renderBranchPills();
        renderDatePresetPills();
        applyFiltersAndRender();

        const hhmm = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        $("stockCatalogText").textContent = `${fmtInt(state.poRows.length)} PO • ${fmtInt(state.delivRows.length)} DR`;
        setPill("live", `Live • ${hhmm} (${fmtInt(state.salesRows.length)} POS rows)`);
        if (showToastMsg) toast("Overview synced live!");
      } catch (err) {
        setPill("err", "Sync Warning");
        if (showToastMsg) toast("Sync error: " + (err.message || "Network error"));
      } finally {
        state.isSyncing = false;
        $("syncIcon")?.classList.remove("spin");
        $("btnSyncLabel").textContent = "Sync Live";
      }
    }

    // =========================================================================
    // FILTERS & RENDERERS
    // =========================================================================
    function renderYearSelect() {
      const sel = $("fYear");
      if (!sel) return;
      const years = availableYears(state.salesRows);
      const cur = Number(state.year) || (window.JCT_YEAR || new Date().getFullYear());
      if (!years.includes(cur)) years.unshift(cur);
      sel.innerHTML = years.map(y => `<option value="${y}">${esc(y)}</option>`).join("");
      sel.value = String(cur);
    }

    function renderMonthSelect() {
      const sel = $("fMonth");
      if (!sel) return;
      state.year = Number(state.year) || (window.JCT_YEAR || new Date().getFullYear());
      MONTHS = monthLabels(state.year);
      sel.innerHTML = `<option value="ALL">All Months (${esc(state.year)})</option>` + MONTHS.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join("");
      sel.value = state.month;
    }

    function populateDropdowns() {
      renderYearSelect();
      renderMonthSelect();

      const brands = [...new Set(state.salesRows.map(r => r.brand).filter(Boolean))].sort();
      $("fBrand").innerHTML = `<option value="ALL">All Brands (${brands.length})</option>` + brands.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
      $("fBrand").value = state.brand;

      const fls = [...new Set(state.salesRows.map(r => r.fl).filter(f => f && f !== "UNASSIGNED"))].sort();
      $("fFl").innerHTML = `<option value="ALL">All Frontliners (${fls.length})</option>` + fls.map(f => `<option value="${esc(f)}">${esc(f)}</option>`).join("");
      $("fFl").value = state.fl;
    }

    function renderBranchPills() {
      const locked = getLockedUserBranch(state.activeUser);
      const eff = getEffectiveBranch();
      const all = ["ALL", ...state.branches];
      $("branchPills").innerHTML = all.map(b => {
        const dis = Boolean(locked && b !== locked);
        const on = eff === b;
        return `<button type="button" data-branch="${esc(b)}" ${dis ? "disabled" : ""} class="b-pill shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold transition ${
          on ? "bg-indigo-600 text-white shadow-xs" : (dis ? "bg-slate-100 text-slate-300 cursor-not-allowed line-through" : "bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer")
        }">${esc(b === "ALL" ? `All ${state.branches.length} Branches` : b)}</button>`;
      }).join("");

      $("branchPills").querySelectorAll(".b-pill:not([disabled])").forEach(btn => {
        btn.addEventListener("click", () => {
          state.branch = btn.dataset.branch;
          renderBranchPills();
          applyFiltersAndRender();
        });
      });
    }

    function renderDatePresetPills() {
      $("datePresetPills").innerHTML = PRESETS.map(p => `
        <button type="button" data-preset="${p.id}" class="dp-pill shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
          state.datePreset === p.id ? "bg-slate-900 text-white" : "bg-slate-100 hover:bg-slate-200 text-slate-600"
        }">${p.label}</button>`).join("");

      $("datePresetPills").querySelectorAll(".dp-pill").forEach(btn => {
        btn.addEventListener("click", () => {
          const today = getManilaTodayStr();
          const mIdx = Math.max(0, Math.min(11, parseInt(today.slice(5, 7), 10) - 1));
          state.datePreset = btn.dataset.preset;
          if (state.datePreset === "ALL") { state.month = "ALL"; state.start = ""; state.end = ""; }
          else if (state.datePreset === "TODAY") { state.month = "ALL"; state.start = today; state.end = today; }
          else if (state.datePreset === "YESTERDAY") { const y = shiftDateStr(today, -1); state.month = "ALL"; state.start = y; state.end = y; }
          else if (state.datePreset === "LAST7") { state.month = "ALL"; state.start = shiftDateStr(today, -6); state.end = today; }
          else if (state.datePreset === "MTD") { state.month = MONTHS[mIdx]; state.start = today.slice(0, 8) + "01"; state.end = today; }
          else if (state.datePreset === "LAST_MONTH") { state.month = MONTHS[mIdx > 0 ? mIdx - 1 : 0]; state.start = ""; state.end = ""; }
          $("fMonth").value = state.month; $("fStart").value = state.start; $("fEnd").value = state.end;
          renderDatePresetPills();
          applyFiltersAndRender();
        });
      });
    }

    function applyFiltersAndRender() {
      const effBr = getEffectiveBranch();
      const q = state.search.trim().toLowerCase();
      state.filteredSales = state.salesRows.filter(r => {
        if (effBr !== "ALL" && r.branch !== effBr) return false;
        if (state.year && rowYear(r) !== Number(state.year)) return false;
        if (state.month !== "ALL" && r.month !== state.month) return false;
        if (state.docType !== "ALL" && r.docType !== state.docType) return false;
        if (state.brand !== "ALL" && r.brand !== state.brand) return false;
        if (state.fl !== "ALL" && r.fl !== state.fl) return false;
        if (state.start && r.date < state.start) return false;
        if (state.end && r.date > state.end) return false;
        if (q && !`${r.txnRef} ${r.si} ${r.branch} ${r.model} ${r.grouped} ${r.imei} ${r.customer} ${r.fl} ${r.mop}`.toLowerCase().includes(q)) return false;
        return true;
      });

      const isFiltered = effBr !== "ALL" || state.month !== "ALL" || state.docType !== "ALL" || state.brand !== "ALL" || state.fl !== "ALL" || state.start || state.end || q;
      if (isFiltered) {
        $("sliceInfo").textContent = `${fmtInt(state.filteredSales.length)} matching POS rows`;
        $("sliceInfo").classList.remove("hidden");
      } else {
        $("sliceInfo").classList.add("hidden");
      }

      renderDashboardTab();
      renderTrackerTab();
      renderEodTab();
    }

    function upsertChart(id, cfg) {
      if (typeof window.Chart === "undefined") return;
      const canvas = $(id);
      if (!canvas) return;
      try {
        if (state.charts[id]) {
          state.charts[id].data = cfg.data;
          state.charts[id].options = cfg.options;
          state.charts[id].update();
        } else {
          state.charts[id] = new Chart(canvas, cfg);
        }
      } catch (_) {}
    }

    function sortList(arr, cfg) {
      const mult = cfg.dir === "asc" ? 1 : -1;
      return [...arr].sort((a, b) => {
        const va = a[cfg.key], vb = b[cfg.key];
        if (typeof va === "string" || typeof vb === "string") return String(va ?? "").localeCompare(String(vb ?? "")) * mult;
        return ((Number(va) || 0) - (Number(vb) || 0)) * mult;
      });
    }

    function renderDashboardTab() {
      const rows = state.filteredSales;
      const isGross = state.basis === "gross";
      const effBr = getEffectiveBranch();

      let net = 0, gross = 0, units = 0, disc = 0, cRev = 0, cCost = 0, careUnits = 0, phoneUnits = 0;
      const receiptSet = new Set();
      const byMonth = Object.create(null);
      MONTHS.forEach(m => { byMonth[m] = { rev: 0, units: 0 }; });
      const byDate = Object.create(null);
      const byBranch = Object.create(null);
      state.branches.forEach(b => { byBranch[b] = { name: b, net: 0, gross: 0, units: 0, cRev: 0, cCost: 0, sis: new Set() }; });
      const byModel = Object.create(null);
      const byFl = Object.create(null);
      const byBrand = Object.create(null);
      const byMop = Object.create(null);

      rows.forEach(r => {
        const excludeFromGrossUnits = r.docType === "COLLECTION / AR" || r.status === "CONVERTED";
        const rowGross = excludeFromGrossUnits ? 0 : r.gross;
        const rowUnits = excludeFromGrossUnits ? 0 : r.qty;
        const v = isGross ? rowGross : r.net;

        net = round2(net + r.net);
        gross = round2(gross + rowGross);
        units += rowUnits;
        disc = round2(disc + r.disc);
        if (r.cost > 0 && r.net > 0 && !excludeFromGrossUnits) { cRev = round2(cRev + r.net); cCost = round2(cCost + r.cost); }
        if (r.txnRef || r.si) receiptSet.add(`${r.branch}||${r.txnRef || r.si}`);

        if (!excludeFromGrossUnits) {
          if (r.brand === "SAMSUNG CARE+") careUnits += r.qty;
          else if (/CLPHONES|CELLPHONE|PHONE/i.test(r.brand)) phoneUnits += r.qty;
        }

        if (byMonth[r.month]) { byMonth[r.month].rev = round2(byMonth[r.month].rev + v); byMonth[r.month].units += rowUnits; }
        if (!byDate[r.date]) byDate[r.date] = { rev: 0, units: 0 };
        byDate[r.date].rev = round2(byDate[r.date].rev + v);
        byDate[r.date].units += rowUnits;

        const brObj = byBranch[r.branch] || (byBranch[r.branch] = { name: r.branch, net: 0, gross: 0, units: 0, cRev: 0, cCost: 0, sis: new Set() });
        brObj.net = round2(brObj.net + r.net);
        brObj.gross = round2(brObj.gross + rowGross);
        brObj.units += rowUnits;
        if (r.txnRef || r.si) brObj.sis.add(r.txnRef || r.si);
        if (r.cost > 0 && r.net > 0 && !excludeFromGrossUnits) { brObj.cRev = round2(brObj.cRev + r.net); brObj.cCost = round2(brObj.cCost + r.cost); }

        if (!excludeFromGrossUnits && r.model) {
          const mObj = byModel[r.model] || (byModel[r.model] = { model: r.model, brand: r.brand, units: 0, net: 0, cRev: 0, cCost: 0 });
          mObj.units += r.qty;
          mObj.net = round2(mObj.net + r.net);
          if (r.cost > 0 && r.net > 0) { mObj.cRev = round2(mObj.cRev + r.net); mObj.cCost = round2(mObj.cCost + r.cost); }
        }

        if (r.fl && r.fl !== "UNASSIGNED") {
          const fObj = byFl[r.fl] || (byFl[r.fl] = { name: r.fl, units: 0, net: 0, branches: Object.create(null) });
          fObj.units += rowUnits;
          fObj.net = round2(fObj.net + r.net);
          fObj.branches[r.branch] = (fObj.branches[r.branch] || 0) + 1;
        }

        if (!excludeFromGrossUnits && r.brand) {
          byBrand[r.brand] = round2((byBrand[r.brand] || 0) + v);
        }
        if (r.net !== 0) {
          byMop[r.mop] = round2((byMop[r.mop] || 0) + r.net);
        }
      });

      const selRev = isGross ? gross : net;
      const tickets = receiptSet.size;
      const gmPct = cRev > 0 ? ((cRev - cCost) / cRev) * 100 : 0;

      let sohTotal = 0, transitTotal = 0, defTotal = 0;
      Object.entries(state.branchSohSummary).forEach(([b, obj]) => {
        if (effBr !== "ALL" && b !== effBr) return;
        sohTotal += obj.soh;
        transitTotal += obj.inTransit;
        defTotal += obj.defective;
      });

      $("kpiRevLabel").textContent = isGross ? "Total Gross Sales" : "Total Net Tender";
      $("kpiRev").textContent = fmtPhp(selRev);
      $("kpiRevSub").textContent = isGross ? `Net Tender: ${fmtCompactPhp(net)}` : `Gross Sales: ${fmtCompactPhp(gross)}`;
      $("kpiUnits").textContent = fmtInt(units);
      $("kpiTxns").textContent = `${fmtInt(rows.length)} active rows`;
      $("kpiAvgTicket").textContent = fmtPhp(tickets > 0 ? selRev / tickets : 0);
      $("kpiTicketSub").textContent = `${fmtInt(tickets)} unique receipts`;
      $("kpiMargin").textContent = `${gmPct.toFixed(1)}%`;
      $("kpiMarginSub").textContent = cRev > 0 ? `Costed: ${fmtCompactPhp(cRev)}` : "Costed items";
      $("kpiArpu").textContent = fmtPhp(units > 0 ? selRev / units : 0);
      $("kpiDisc").textContent = fmtPhp(disc);
      $("kpiDiscPct").textContent = `${(gross > 0 ? (disc / gross) * 100 : 0).toFixed(1)}% of Gross`;
      $("kpiCareRate").textContent = `${(phoneUnits > 0 ? (careUnits / phoneUnits) * 100 : 0).toFixed(1)}%`;
      $("kpiCareSub").textContent = `${fmtInt(careUnits)} Care+ / ${fmtInt(phoneUnits)} Phones`;
      $("kpiSellableSoh").textContent = fmtInt(sohTotal);
      $("kpiSohSub").textContent = `${fmtInt(transitTotal)} In Transit • ${fmtInt(defTotal)} Defective`;

      const isDaily = state.month !== "ALL" || (state.start && state.end);
      const labels = isDaily ? Object.keys(byDate).sort() : MONTHS;
      $("trendTitle").textContent = isDaily ? `Daily Performance (${state.month !== "ALL" ? state.month : `${state.start} to ${state.end}`})` : `Monthly Sales & Units Trend (${window.JCT_YEAR || new Date().getFullYear()})`;
      $("btnBackMonthly").classList.toggle("hidden", !isDaily);

      upsertChart("cTrend", {
        type: "bar",
        data: {
          labels,
          datasets: [
            { label: isGross ? "Gross Sales (₱)" : "Net Tender (₱)", data: labels.map(l => (isDaily ? byDate[l]?.rev : byMonth[l]?.rev) || 0), backgroundColor: "#4f46e5", borderRadius: 5, yAxisID: "y" },
            { label: "Units", data: labels.map(l => (isDaily ? byDate[l]?.units : byMonth[l]?.units) || 0), type: "line", borderColor: "#10b981", backgroundColor: "#10b981", tension: 0.3, yAxisID: "y1" }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          onClick: (_, els, chart) => {
            if (isDaily || !els.length) return;
            const m = chart.data.labels[els[0].index];
            if (m) { state.month = m; $("fMonth").value = m; applyFiltersAndRender(); }
          },
          scales: { y: { beginAtZero: true, ticks: { callback: fmtAxisPhp } }, y1: { beginAtZero: true, position: "right", grid: { drawOnChartArea: false } } }
        }
      });

      const branchRows = Object.values(byBranch)
        .filter(b => effBr === "ALL" || b.name === effBr)
        .map(b => {
          const rev = isGross ? b.gross : b.net;
          const sohInfo = state.branchSohSummary[b.name] || { soh: 0, inTransit: 0 };
          return {
            ...b,
            rev,
            share: selRev > 0 ? (rev / selRev) * 100 : 0,
            avgTicket: b.sis.size > 0 ? rev / b.sis.size : 0,
            gm: b.cRev > 0 ? ((b.cRev - b.cCost) / b.cRev) * 100 : 0,
            soh: sohInfo.soh,
            inTransit: sohInfo.inTransit
          };
        });

      const chartBranches = [...branchRows].sort((a, b) => b.rev - a.rev);
      upsertChart("cBranch", {
        type: "bar",
        data: { labels: chartBranches.map(b => b.name), datasets: [{ label: "Revenue", data: chartBranches.map(b => b.rev), backgroundColor: "#0d9488", borderRadius: 5 }] },
        options: {
          indexAxis: "y", responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          onClick: (_, els, chart) => {
            if (!els.length || getLockedUserBranch(state.activeUser)) return;
            const pickedBr = chart.data.labels[els[0].index];
            if (pickedBr) {
              state.branch = state.branch === pickedBr ? "ALL" : pickedBr;
              renderBranchPills();
              applyFiltersAndRender();
            }
          },
          scales: { x: { ticks: { callback: fmtAxisPhp } } }
        }
      });

      const sortedBr = sortList(branchRows, state.sort.branches);
      $("tBranches").innerHTML = sortedBr.length ? sortedBr.map(b => `
        <tr class="hover:bg-slate-50">
          <td class="p-2.5 font-extrabold text-slate-900">${esc(b.name)}</td>
          <td class="p-2.5 text-right font-bold">${fmtPhp(b.net)}</td>
          <td class="p-2.5 text-right text-slate-600">${fmtPhp(b.gross)}</td>
          <td class="p-2.5 text-right font-semibold text-indigo-700">${b.share.toFixed(1)}%</td>
          <td class="p-2.5 text-right font-semibold">${fmtInt(b.units)}</td>
          <td class="p-2.5 text-right">${fmtPhp(b.avgTicket)}</td>
          <td class="p-2.5 text-right font-semibold text-emerald-700">${b.gm.toFixed(1)}%</td>
          <td class="p-2.5 text-right font-extrabold text-teal-700">${fmtInt(b.soh)}</td>
          <td class="p-2.5 text-right font-bold text-indigo-600">${b.inTransit > 0 ? fmtInt(b.inTransit) : "—"}</td>
        </tr>`).join("") : emptyRow(9);

      const mq = state.modelSearch.trim().toLowerCase();
      const modArr = Object.values(byModel)
        .filter(m => !mq || m.model.toLowerCase().includes(mq) || m.brand.toLowerCase().includes(mq))
        .map(m => ({ ...m, gm: m.cRev > 0 ? ((m.cRev - m.cCost) / m.cRev) * 100 : 0 }));
      const topMods = sortList(modArr, state.sort.models).slice(0, 25);
      $("tModels").innerHTML = topMods.length ? topMods.map((m, i) => `
        <tr data-mod="${esc(m.model)}" class="ov-mod-row hover:bg-indigo-50 cursor-pointer">
          <td class="p-2.5 text-slate-400 font-bold">${i + 1}</td>
          <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(m.model)}</td>
          <td class="p-2.5 text-slate-500">${esc(m.brand)}</td>
          <td class="p-2.5 text-right font-semibold">${fmtInt(m.units)}</td>
          <td class="p-2.5 text-right font-extrabold">${fmtPhp(m.net)}</td>
          <td class="p-2.5 text-right text-emerald-700 font-semibold">${m.gm.toFixed(1)}%</td>
        </tr>`).join("") : emptyRow(6);

      const flArr = Object.values(byFl).map(f => ({
        ...f,
        primary: Object.entries(f.branches).sort((a, b) => b[1] - a[1])[0]?.[0] || "—"
      }));
      const topFls = sortList(flArr, state.sort.fl).slice(0, 20);
      const baseRate = parseNumInput($("commBaseRate"), 2, 0, 100) / 100;
      const tier1Threshold = parseNumInput($("commTier1"), 50000, 0);
      const tier2Threshold = parseNumInput($("commTier2"), 100000, 0);

      $("tFl").innerHTML = topFls.length ? topFls.map((f, i) => {
        let commRate = baseRate;
        if (tier2Threshold > 0 && f.net >= tier2Threshold) commRate += 0.02;
        else if (tier1Threshold > 0 && f.net >= tier1Threshold) commRate += 0.01;
        const commAmount = round2(Math.max(0, f.net) * commRate);
        return `
        <tr data-fl="${esc(f.name)}" class="ov-fl-row hover:bg-indigo-50 cursor-pointer">
          <td class="p-2.5 text-slate-400 font-bold">${i + 1}</td>
          <td class="p-2.5 font-bold text-slate-900">${esc(f.name)}</td>
          <td class="p-2.5 text-slate-500">${esc(f.primary)}</td>
          <td class="p-2.5 text-right font-semibold">${fmtInt(f.units)}</td>
          <td class="p-2.5 text-right font-extrabold">${fmtPhp(f.net)}</td>
          <td class="p-2.5 text-right text-slate-600">${(commRate * 100).toFixed(1)}%</td>
          <td class="p-2.5 text-right font-bold text-emerald-700">${fmtPhp(commAmount)}</td>
        </tr>`;
      }).join("") : emptyRow(7);

      const brandEntries = Object.entries(byBrand).sort((a, b) => b[1] - a[1]).slice(0, 7);
      upsertChart("cBrand", {
        type: "doughnut",
        data: { labels: brandEntries.map(x => x[0]), datasets: [{ data: brandEntries.map(x => x[1]), backgroundColor: COLORS }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "right", labels: { boxWidth: 10, font: { size: 10 } } } } }
      });

      const mopEntries = Object.entries(byMop).sort((a, b) => b[1] - a[1]).slice(0, 7);
      upsertChart("cMop", {
        type: "doughnut",
        data: { labels: mopEntries.map(x => x[0]), datasets: [{ data: mopEntries.map(x => x[1]), backgroundColor: COLORS }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "right", labels: { boxWidth: 10, font: { size: 10 } } } } }
      });

      $("tFeed").innerHTML = rows.length ? rows.slice(0, 100).map(r => `
        <tr class="hover:bg-slate-50">
          <td class="p-2.5">${esc(r.date)}</td>
          <td class="p-2.5 font-mono text-[10px] font-bold text-teal-800">${esc(r.txnRef)}</td>
          <td class="p-2.5 text-[10px] font-extrabold">${esc(r.docType)}</td>
          <td class="p-2.5 font-bold">${esc(r.branch)}</td>
          <td class="p-2.5 font-mono">${esc(r.si)}</td>
          <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(r.model)}</td>
          <td class="p-2.5 font-mono text-slate-500">${esc(r.imei || "—")}</td>
          <td class="p-2.5 text-right font-semibold">${fmtInt(r.qty)}</td>
          <td class="p-2.5 text-right font-extrabold">${fmtPhp(r.net)}</td>
          <td class="p-2.5">${esc(r.mop)}</td>
          <td class="p-2.5">${esc(r.customer || "—")} <span class="text-[10px] text-slate-400">(${esc(r.fl)})</span></td>
        </tr>`).join("") : emptyRow(11);
    }

    // =========================================================================
    // TAB 2: UNIT & IMEI LIFECYCLE TRACKER
    // =========================================================================
    function renderTrackerTab() {
      const locked = getLockedUserBranch(state.activeUser);
      const stFilter = state.trackerStatus;
      const q = state.trackerSearch.trim().toLowerCase();

      const visible = state.unitLifecycleList.filter(u => {
        if (locked && !u.currentBranch.includes(locked)) return false;
        if (stFilter !== "ALL" && u.status !== stFilter) return false;
        if (q && !`${u.imei} ${u.code} ${u.grouped} ${u.currentBranch} ${u.trail.join(" ")}`.toLowerCase().includes(q)) return false;
        return true;
      });

      $("trackerCountSub").textContent = `Showing ${Math.min(visible.length, 250)} of ${fmtInt(visible.length)} serialized units`;

      const statusPills = {
        AVAILABLE:        `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800">✅ AVAILABLE</span>`,
        IN_TRANSIT:       `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-600 text-white">🚚 IN TRANSIT</span>`,
        PENDING_TRANSFER: `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900">⏳ PENDING TRANSFER</span>`,
        RESERVED:         `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-sky-100 text-sky-800">📌 RESERVED</span>`,
        SOLD:             `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-slate-200 text-slate-800">🧾 SOLD</span>`,
        DEFECTIVE:        `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-100 text-rose-800">🛠️ DEFECTIVE</span>`
      };

      $("tUnitTracker").innerHTML = visible.length ? visible.slice(0, 250).map(u => `
        <tr class="hover:bg-slate-50">
          <td class="p-2.5">${statusPills[u.status] || statusPills.AVAILABLE}</td>
          <td class="p-2.5 font-extrabold text-slate-900">${esc(u.currentBranch)}</td>
          <td class="p-2.5 font-mono font-bold text-slate-900 select-all">${esc(u.imei)}</td>
          <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(u.code)}</td>
          <td class="p-2.5">${esc(u.grouped)}</td>
          <td class="p-2.5 text-slate-500">${esc(u.drOrigin)}</td>
          <td class="p-2.5 text-right font-bold">${fmtInt(u.ageDays)}d</td>
          <td class="p-2.5 text-[11px] text-slate-600">${esc(u.trail.join(" → "))}</td>
        </tr>`).join("") : emptyRow(8, "No serialized units match your filter.");
    }

    // =========================================================================
    // TAB 3: EOD SHIFT CLOSE REPORTS
    // =========================================================================
    function renderEodTab() {
      const locked = getLockedUserBranch(state.activeUser);
      const q = state.eodSearch.trim().toLowerCase();
      const visible = state.eodRows.filter(e => {
        const br = String(e.branch || "").toUpperCase();
        if (locked && br !== locked) return false;
        if (q && !`${e.txn_ref} ${e.eod_date} ${br} ${e.closed_by} ${e.notes}`.toLowerCase().includes(q)) return false;
        return true;
      });

      $("eodCountSub").textContent = `${fmtInt(visible.length)} EOD shift report(s)`;
      $("tEodReports").innerHTML = visible.length ? visible.slice(0, 200).map(e => {
        const v = Number(e.cash_variance) || 0;
        const vCls = Math.abs(v) <= 0.01 ? "text-emerald-700" : (v > 0 ? "text-sky-700" : "text-rose-600");
        return `<tr class="hover:bg-slate-50">
          <td class="p-2.5 font-mono text-[10px] font-extrabold text-amber-800">${esc(e.txn_ref || e.id)}</td>
          <td class="p-2.5">${esc(e.eod_date)}</td>
          <td class="p-2.5 font-bold">${esc(e.branch)}</td>
          <td class="p-2.5 font-semibold">${esc(e.closed_by)}</td>
          <td class="p-2.5 text-right font-mono">${e.si_count || 0} / ${e.rsv_count || 0} / ${e.ar_count || 0} / ${e.ret_count || 0}</td>
          <td class="p-2.5 text-right font-bold">${fmtInt(e.units_sold)}</td>
          <td class="p-2.5 text-right font-extrabold text-emerald-700">${fmtPhp(e.net_sales)}</td>
          <td class="p-2.5 text-right font-bold text-indigo-700">${fmtPhp(e.ar_collected)}</td>
          <td class="p-2.5 text-right">${fmtPhp(e.expected_cash)}</td>
          <td class="p-2.5 text-right font-bold">${fmtPhp(e.actual_cash)}</td>
          <td class="p-2.5 text-right font-black ${vCls}">${v > 0 ? "+" : ""}${fmtPhp(v)}</td>
          <td class="p-2.5 text-slate-500">${esc(e.notes || "—")}</td>
        </tr>`;
      }).join("") : emptyRow(12, "No EOD shift close reports submitted yet.");
    }

    function copySummary() {
      const effBr = getEffectiveBranch();
      let net = 0, units = 0;
      state.filteredSales.forEach(r => {
        net = round2(net + r.net);
        if (r.docType !== "COLLECTION / AR" && r.status !== "CONVERTED") units += r.qty;
      });
      const lines = [
        `📊 JCT Overview Summary (${effBr === "ALL" ? "All Branches" : effBr})`,
        `• Net Tender: ${fmtPhp(net)}`,
        `• Net Units: ${fmtInt(units)}`,
        `• Sellable SOH: ${$("kpiSellableSoh").textContent}`
      ];
      copyTextSafe(lines.join("\n"), "Overview summary copied for Viber!");
    }

    function exportCsv() {
      const csvCell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
      let headers = [], rows = [], name = "JCT_Overview";
      if (state.activeTab === "tracker") {
        name = "JCT_Unit_Lifecycle";
        headers = ["STATUS","LOCATION","IMEI","EXACT_CODE","MODEL","DR_ORIGIN","AGE_DAYS","TRAIL"];
        rows = state.unitLifecycleList.map(u => [u.status, u.currentBranch, u.imei, u.code, u.grouped, u.drOrigin, u.ageDays, u.trail.join(" -> ")]);
      } else if (state.activeTab === "eod") {
        name = "JCT_EOD_Reports";
        headers = ["REF","DATE","BRANCH","CLOSED_BY","UNITS","NET_SALES","AR","EXPECTED_CASH","ACTUAL_CASH","VARIANCE"];
        rows = state.eodRows.map(e => [e.txn_ref, e.eod_date, e.branch, e.closed_by, e.units_sold, e.net_sales, e.ar_collected, e.expected_cash, e.actual_cash, e.cash_variance]);
      } else {
        name = "JCT_Sales_Feed";
        headers = ["DATE","REF","DOC_TYPE","BRANCH","SI","BRAND","MODEL","IMEI","QTY","NET_TENDER","GROSS","MOP","CUSTOMER","FL"];
        rows = state.filteredSales.map(r => [r.date, r.txnRef, r.docType, r.branch, r.si, r.brand, r.model, r.imei, r.qty, r.net, r.gross, r.mop, r.customer, r.fl]);
      }
      if (!rows.length) { toast("No rows to export."); return; }
      const blob = new Blob([[headers.join(","), ...rows.map(r => r.map(csvCell).join(","))].join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `${name}_${getManilaTodayStr()}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(`Exported ${fmtInt(rows.length)} rows!`);
    }

    function switchTab(tab) {
      state.activeTab = tab;
      document.querySelectorAll(".ov-panel").forEach(p => p.classList.add("hidden"));
      $("tab-" + tab)?.classList.remove("hidden");
      document.querySelectorAll(".ov-tab").forEach(b => {
        const on = b.dataset.tab === tab;
        b.className = "ov-tab flex-1 min-w-[150px] py-2.5 px-3 rounded-xl text-xs sm:text-sm cursor-pointer " + (on ? "font-bold bg-slate-900 text-white" : "font-semibold text-slate-600 hover:bg-slate-100");
      });
    }

    async function initOverviewModule() {
      if (window.__JCT_OVERVIEW_INIT__) return;
      window.__JCT_OVERVIEW_INIT__ = true;
      if (typeof refreshIcons !== "function" || typeof sbFetch !== "function") {
        const syncEl = document.getElementById("syncText");
        if (syncEl) syncEl.textContent = "Missing jct-shared.js — open via local server inside titanium-portal-2026";
        return;
      }
      refreshIcons();

      // Render the year/month pickers immediately (data fills them later).
      try { renderYearSelect(); renderMonthSelect(); } catch (_) {}

      const ok = await initInheritedSession();
      if (!ok) return;

      window.addEventListener("pagehide", () => stampOverviewTimeOut(true));
      window.addEventListener("beforeunload", () => stampOverviewTimeOut(true));
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && state.accessSessionId) sendOverviewHeartbeat(); });

      $("btnSignOut").addEventListener("click", handleSignOutToHome);
      $("btnSyncLive").addEventListener("click", () => syncLive(true));
      $("btnCopySummary").addEventListener("click", copySummary);
      $("btnExportCsv").addEventListener("click", exportCsv);

      document.querySelectorAll(".ov-tab").forEach(b => b.addEventListener("click", () => switchTab(b.dataset.tab)));

      $("btnNet").addEventListener("click", () => {
        state.basis = "net";
        $("btnNet").className = "px-2.5 py-1 text-xs font-bold rounded-lg bg-indigo-600 text-white cursor-pointer";
        $("btnGross").className = "px-2.5 py-1 text-xs font-bold rounded-lg text-slate-600 cursor-pointer";
        renderDashboardTab();
      });
      $("btnGross").addEventListener("click", () => {
        state.basis = "gross";
        $("btnGross").className = "px-2.5 py-1 text-xs font-bold rounded-lg bg-indigo-600 text-white cursor-pointer";
        $("btnNet").className = "px-2.5 py-1 text-xs font-bold rounded-lg text-slate-600 cursor-pointer";
        renderDashboardTab();
      });

      $("btnBackMonthly").addEventListener("click", () => {
        state.month = "ALL"; state.start = ""; state.end = ""; state.datePreset = "ALL";
        $("fMonth").value = "ALL"; $("fStart").value = ""; $("fEnd").value = "";
        renderDatePresetPills();
        applyFiltersAndRender();
      });

      $("fMonth").addEventListener("change", e => { state.month = e.target.value; applyFiltersAndRender(); });
      $("fYear").addEventListener("change", e => {
        state.year = Number(e.target.value) || (window.JCT_YEAR || new Date().getFullYear());
        state.month = "ALL"; state.start = ""; state.end = "";
        state.datePreset = "ALL";
        renderMonthSelect();
        $("fStart").value = ""; $("fEnd").value = "";
        renderDatePresetPills();
        applyFiltersAndRender();
      });
      $("fDocType").addEventListener("change", e => { state.docType = e.target.value; applyFiltersAndRender(); });
      $("fBrand").addEventListener("change", e => { state.brand = e.target.value; applyFiltersAndRender(); });
      $("fFl").addEventListener("change", e => { state.fl = e.target.value; applyFiltersAndRender(); });
      $("fStart").addEventListener("change", e => { state.start = e.target.value; applyFiltersAndRender(); });
      $("fEnd").addEventListener("change", e => { state.end = e.target.value; applyFiltersAndRender(); });
      $("fSearch").addEventListener("input", debounce(e => { state.search = e.target.value; applyFiltersAndRender(); }, 180));
      $("fModelSearch").addEventListener("input", debounce(e => { state.modelSearch = e.target.value; renderDashboardTab(); }, 180));

      $("tModels").addEventListener("click", e => {
        const tr = e.target.closest(".ov-mod-row");
        if (!tr) return;
        state.search = tr.dataset.mod;
        $("fSearch").value = tr.dataset.mod;
        applyFiltersAndRender();
      });
      $("tFl").addEventListener("click", e => {
        const tr = e.target.closest(".ov-fl-row");
        if (!tr) return;
        state.fl = tr.dataset.fl;
        $("fFl").value = tr.dataset.fl;
        applyFiltersAndRender();
      });

      document.querySelectorAll("th.sortable").forEach(th => {
        th.addEventListener("click", () => {
          const tbl = th.dataset.table, key = th.dataset.sort;
          const cur = state.sort[tbl];
          if (!cur) return;
          if (cur.key === key) cur.dir = cur.dir === "desc" ? "asc" : "desc";
          else { cur.key = key; cur.dir = (key === "name" || key === "model" || key === "brand" || key === "primary") ? "asc" : "desc"; }
          renderDashboardTab();
        });
      });

      $("fTrackerStatus").addEventListener("change", e => { state.trackerStatus = e.target.value; renderTrackerTab(); });
      $("fTrackerSearch").addEventListener("input", debounce(e => { state.trackerSearch = e.target.value; renderTrackerTab(); }, 180));
      $("fEodSearch").addEventListener("input", debounce(e => { state.eodSearch = e.target.value; renderEodTab(); }, 180));

      $("btnReset").addEventListener("click", () => {
        state.branch = getLockedUserBranch(state.activeUser) || "ALL";
        state.month = state.docType = state.brand = state.fl = "ALL";
        state.start = state.end = state.search = "";
        state.datePreset = "ALL";
        state.year = window.JCT_YEAR || new Date().getFullYear();
        renderYearSelect();
        renderMonthSelect();
        $("fMonth").value = $("fDocType").value = $("fBrand").value = $("fFl").value = "ALL";
        $("fStart").value = $("fEnd").value = $("fSearch").value = "";
        renderBranchPills();
        renderDatePresetPills();
        applyFiltersAndRender();
      });

      // Commission settings (supports 0% cleanly)
      const updateComm = () => {
        state.commBaseRate = parseNumInput($("commBaseRate"), 2, 0, 100);
        state.commTier1 = parseNumInput($("commTier1"), 50000, 0);
        state.commTier2 = parseNumInput($("commTier2"), 100000, 0);
        renderDashboardTab();
      };
      $("btnCalcComm").addEventListener("click", updateComm);
      $("commBaseRate").addEventListener("change", updateComm);
      $("commTier1").addEventListener("change", updateComm);
      $("commTier2").addEventListener("change", updateComm);

      hydrateOverviewFromCache();
      await syncLive(false);
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initOverviewModule);
    else initOverviewModule();
