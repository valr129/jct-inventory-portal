    // =========================================================================
    // CONFIG — MODULE 3: PURCHASE ORDER (FIXED & PROTOTYPE-SAFE)
    // =========================================================================
    const CURRENT_PAGE_NAME = "Purchase Order Module";
    const CACHE_LOGISTICS_KEY = (window.JCT_DEFAULTS && window.JCT_DEFAULTS.CACHE_LOGISTICS_KEY) || "JCT_CACHE_LOGISTICS_2026";
    const CACHE_PO_SNAP_KEY = "JCT_CACHE_PO_SNAP_" + (window.JCT_YEAR || new Date().getFullYear());

    const MONTHS = monthLabels(window.JCT_YEAR || new Date().getFullYear());
    const FALLBACK_BRANCHES = (window.JCT_DEFAULTS && window.JCT_DEFAULTS.BRANCHES) || ["SES MEGA","SES GC","AYALA","SES CALOOCAN","TMEI MEGA","TMEI GC","ONLINE","SPS SAN PEDRO"];

    const state = {
      activeUser: null,
      accessSessionId: "",
      accessTimeInMs: 0,
      heartbeatTimer: null,
      branches: [...FALLBACK_BRANCHES],
      sbPoRows: [],
      poRows: [],
      delivRows: [],
      itemMasterRows: [],
      skuCatalog: Object.create(null),
      skuLookupList: [],
      poDraftLines: [],
      linkedPoObj: null,
      activeTab: "po",
      branch: "ALL",
      month: "ALL",
      supplier: "ALL",
      poStatus: "ALL",
      start: "",
      end: "",
      search: "",
      isSyncing: false
    };

    function getEffectiveBranch() {
      return getLockedUserBranch(state.activeUser) || state.branch;
    }

    function applyPoPermissions() {
      $("btnOpenCreatePo")?.classList.toggle("hidden", !hasPermission(state.activeUser, "po_create"));
      $("btnOpenReceiveDr")?.classList.toggle("hidden", !hasPermission(state.activeUser, "po_receive"));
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

    function sanitizeCellText(val) {
      return String(val ?? "").replace(/<[^>]*>/g, "").replace(/^[=+\-@]+/, "").trim();
    }

    function parseCommaNumber(val) {
      const n = Number(String(val ?? "").replace(/,/g, "").trim());
      return Number.isFinite(n) ? n : 0;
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

      applyPoPermissions();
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
          startPoAccessSession();
          return true;
        }

        const verified = await verifyHomeSessionPin(saved.pin);
        if (verified && verified !== "OFFLINE_TRUST") {
          applyVerifiedUserToUi(verified);
          startPoAccessSession();
          return true;
        }
      }

      $("authGuardOverlay")?.classList.remove("hidden");
      return false;
    }

    function handleSignOutToHome() {
      stampPoTimeOut(false);
      if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
      try {
        localStorage.removeItem(SESSION_STORAGE_KEY);
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
        sessionStorage.removeItem(CACHE_PIN_VERIFY_KEY);
      } catch (_) {}
      window.location.href = "./index.html";
    }

    async function startPoAccessSession() {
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
        if (document.visibilityState === "visible") sendPoHeartbeat();
      }, 45000);
    }

    function sendPoHeartbeat() {
      if (!state.accessSessionId) return;
      const nowIso = new Date().toISOString();
      const mins = round2((Date.now() - state.accessTimeInMs) / 60000);
      sbFetch(`site_access_logs?id=eq.${encodeURIComponent(state.accessSessionId)}`, {
        method: "PATCH",
        headers: { "Prefer": "return=minimal" },
        body: { last_seen: nowIso, duration_mins: mins, status: "ONLINE" }
      }).catch(() => {});
    }

    function stampPoTimeOut(useKeepalive = true) {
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
    // DATA LOADERS & NORMALIZERS
    // =========================================================================
    function mapSheetPoToNormalized(r) {
      const qty = Number(r[11]) || 0;
      const unitCost = Number(r[12]) || 0;
      const servedQty = Number(r[14]) || 0;
      const balQty = Number(r[15]) || 0;
      return {
        source: "SHEET",
        id: "",
        date: String(r[0] || "").trim(),
        month: String(r[1] || "").trim(),
        branch: String(r[2] || "").trim().toUpperCase(),
        poNo: String(r[3] || "").trim().toUpperCase(),
        supplier: "SAMSUNG",
        code: String(r[4] || r[6] || "").trim().toUpperCase(),
        model: String(r[6] || r[4] || "").trim().toUpperCase(),
        color: String(r[7] || "").trim().toUpperCase(),
        srp: Number(r[10]) || 0,
        qty,
        unitCost,
        totalAmt: Number(r[13]) || round2(qty * unitCost),
        servedQty,
        balQty,
        balAmt: Number(r[17]) || round2(balQty * unitCost),
        status: String(r[18] || (balQty <= 0 ? "FULLY SERVED" : "UNSERVED")).trim().toUpperCase()
      };
    }

    function mapSbPoToNormalized(p) {
      const qty = Number(p.qty) || 0;
      const unitCost = Number(p.unit_cost) || 0;
      const servedQty = Number(p.served_qty) || 0;
      const balQty = (p.bal_qty !== null && p.bal_qty !== undefined && p.bal_qty !== "") ? Number(p.bal_qty) : Math.max(0, qty - servedQty);
      return {
        source: "SQL",
        id: p.id,
        date: String(p.po_date || "").trim(),
        month: String(p.month || monthFromYmd(p.po_date)).trim(),
        branch: String(p.branch || "").trim().toUpperCase(),
        poNo: String(p.po_no || "").trim().toUpperCase(),
        supplier: String(p.supplier || "SAMSUNG").trim().toUpperCase(),
        code: String(p.model_code || "").trim().toUpperCase(),
        model: String(p.model || p.model_code || "").trim().toUpperCase(),
        color: String(p.color || "").trim().toUpperCase(),
        srp: Number(p.srp) || 0,
        qty,
        unitCost,
        totalAmt: Number(p.total_amt) || round2(qty * unitCost),
        servedQty,
        balQty,
        balAmt: (p.bal_amt !== null && p.bal_amt !== undefined && p.bal_amt !== "") ? Number(p.bal_amt) : round2(balQty * unitCost),
        status: String(p.status || "UNSERVED").trim().toUpperCase()
      };
    }

    function mapSheetDrToNormalized(r) {
      return {
        source: "SHEET",
        date: String(r[0] || "").trim(),
        month: String(r[1] || "").trim(),
        sourceTab: String(r[2] || "SAMSUNG").trim().toUpperCase(),
        supplier: String(r[3] || r[2] || "SAMSUNG").trim().toUpperCase(),
        branch: String(r[4] || "").trim().toUpperCase(),
        drNo: String(r[5] || "").trim().toUpperCase(),
        poNo: String(r[6] || "").trim().toUpperCase(),
        qty: Number(r[7]) || 0,
        exactCode: String(r[18] || r[8] || "").trim().toUpperCase(),
        grouped: String(r[19] || r[8] || "").trim().toUpperCase(),
        imei: String(r[11] || "").trim().toUpperCase(),
        itemType: String(r[12] || "SERIALIZED").trim().toUpperCase(),
        isFoc: Boolean(Number(r[13]) === 1),
        unitCost: Number(r[14]) || 0,
        lineCost: Number(r[15]) || 0,
        lineSrp: Number(r[16]) || 0
      };
    }

    function mapSbDrToNormalized(d) {
      return {
        source: "SQL",
        date: String(d.delivery_date || "").trim(),
        month: String(d.month || monthFromYmd(d.delivery_date)).trim(),
        sourceTab: String(d.source_tab || "SAMSUNG").trim().toUpperCase(),
        supplier: String(d.supplier || "SAMSUNG").trim().toUpperCase(),
        branch: String(d.branch || "").trim().toUpperCase(),
        drNo: String(d.dr_no || "").trim().toUpperCase(),
        poNo: String(d.po_no || "").trim().toUpperCase(),
        qty: Number(d.qty) || 1,
        exactCode: String(d.exact_item_code || d.model || "").trim().toUpperCase(),
        grouped: String(d.grouped_model_color || d.model || d.exact_item_code || "").trim().toUpperCase(),
        imei: String(d.imei || "").trim().toUpperCase(),
        itemType: String(d.item_type || "SERIALIZED").trim().toUpperCase(),
        isFoc: Boolean(d.is_foc),
        unitCost: Number(d.unit_cost) || 0,
        lineCost: Number(d.line_cost) || 0,
        lineSrp: Number(d.line_srp) || 0
      };
    }

    function buildItemMasterCatalog() {
      const map = Object.create(null);
      state.itemMasterRows.forEach(m => {
        const code = String(m.exact_item_code || "").trim().toUpperCase();
        if (!code) return;
        map[code] = {
          code,
          grouped: String(m.grouped_model_color || code).trim().toUpperCase(),
          brand: String(m.brand || "SAMSUNG ACCS").trim().toUpperCase(),
          trackType: String(m.track_type || "NON-SERIALIZED").trim().toUpperCase(),
          srp: Number(m.default_srp) || 0,
          cost: Number(m.default_cost) || 0,
          fromMaster: true
        };
      });

      state.delivRows.forEach(d => {
        if (!d.exactCode || map[d.exactCode]) return;
        const unitSrp = d.qty > 1 && d.lineSrp > 0 ? round2(d.lineSrp / d.qty) : d.lineSrp;
        map[d.exactCode] = {
          code: d.exactCode,
          grouped: d.grouped || d.exactCode,
          brand: d.supplier || "SAMSUNG",
          trackType: d.itemType || "SERIALIZED",
          srp: unitSrp || 0,
          cost: d.unitCost || 0,
          fromMaster: false
        };
      });

      state.poRows.forEach(p => {
        if (!p.code || map[p.code]) return;
        map[p.code] = {
          code: p.code,
          grouped: p.model || p.code,
          brand: p.supplier || "SAMSUNG",
          trackType: "SERIALIZED",
          srp: p.srp || 0,
          cost: p.unitCost || 0,
          fromMaster: false
        };
      });

      state.skuCatalog = map;
      state.skuLookupList = Object.values(map).sort((a, b) => a.code.localeCompare(b.code));
    }

    function attachSkuTypeahead(inputEl, dropdownEl, onPick) {
      if (!inputEl || !dropdownEl) return;
      const render = () => {
        const q = inputEl.value.trim().toUpperCase();
        const matches = (q
          ? state.skuLookupList.filter(it => it.code.includes(q) || it.grouped.includes(q) || it.brand.includes(q))
          : state.skuLookupList
        ).slice(0, 35);

        if (!matches.length) {
          dropdownEl.innerHTML = `<div class="px-3 py-2 text-[11px] text-slate-400 italic">No matching SKU in Item Master — keep typing custom code.</div>`;
        } else {
          dropdownEl.innerHTML = matches.map(it => {
            const badge = it.trackType === "NON-SERIALIZED"
              ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[9px] font-extrabold">NON-SER</span>`
              : `<span class="px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 text-[9px] font-bold">${esc(it.trackType)}</span>`;
            return `<button type="button" data-sku="${esc(it.code)}" class="sku-dd-opt w-full px-3 py-2 text-left hover:bg-indigo-50 flex items-center justify-between gap-2 cursor-pointer">
              <div class="min-w-0">
                <div class="font-mono font-extrabold text-indigo-700 truncate">${esc(it.code)}</div>
                <div class="text-[10px] text-slate-600 truncate">${esc(it.grouped)} • ${esc(it.brand)}</div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                ${badge}
                ${it.cost > 0 ? `<span class="text-[10px] font-bold text-slate-500">₱${fmtInt(it.cost)}</span>` : ""}
              </div>
            </button>`;
          }).join("");

          dropdownEl.querySelectorAll(".sku-dd-opt").forEach(btn => {
            btn.addEventListener("mousedown", e => e.preventDefault());
            btn.addEventListener("click", () => {
              const picked = state.skuCatalog[btn.dataset.sku];
              if (picked) {
                inputEl.value = picked.code;
                onPick(picked);
              }
              dropdownEl.classList.add("hidden");
            });
          });
        }
        dropdownEl.classList.remove("hidden");
      };

      inputEl.addEventListener("focus", render);
      inputEl.addEventListener("input", render);
      inputEl.addEventListener("blur", () => setTimeout(() => dropdownEl.classList.add("hidden"), 150));
    }

    function hydratePoFromCache() {
      try {
        const snapRaw = sessionStorage.getItem(CACHE_PO_SNAP_KEY);
        if (snapRaw) {
          const snap = JSON.parse(snapRaw);
          if (Array.isArray(snap.branches) && snap.branches.length) state.branches = snap.branches;
          if (Array.isArray(snap.sbPoRows)) state.sbPoRows = snap.sbPoRows;
          if (Array.isArray(snap.poRows)) state.poRows = snap.poRows;
          if (Array.isArray(snap.delivRows)) state.delivRows = snap.delivRows;
          if (Array.isArray(snap.itemMasterRows)) state.itemMasterRows = snap.itemMasterRows;

          const locked = getLockedUserBranch(state.activeUser);
          if (locked) state.branch = locked;

          buildItemMasterCatalog();
          populateDropdowns();
          renderBranchPills();
          renderAllTabs();
          setPill("live", `Cached • ${fmtInt(state.poRows.length)} PO • ${fmtInt(state.delivRows.length)} DR`);
        }
      } catch (_) {}
    }

    function persistPoCache() {
      try {
        sessionStorage.setItem(CACHE_PO_SNAP_KEY, JSON.stringify({
          ts: Date.now(),
          branches: state.branches,
          sbPoRows: state.sbPoRows,
          poRows: state.poRows,
          delivRows: state.delivRows,
          itemMasterRows: state.itemMasterRows
        }));
      } catch (_) {}
    }

    async function syncAllData(forceSheetRefresh = false) {
      if (state.isSyncing) return;
      state.isSyncing = true;
      $("syncIcon")?.classList.add("spin");
      $("btnSyncLabel").textContent = "Syncing...";
      setPill("warn", "Syncing PO & Deliveries...");

      try {
        const sheetUrl = forceSheetRefresh ? `${LOGISTICS_API_URL}?refresh=1` : LOGISTICS_API_URL;
        const [brData, sbPoRaw, sbDrRaw, imRaw, sheetRes] = await Promise.all([
          sbFetch("pos_branches?select=name,sort_order&is_active=eq.true&order=sort_order.asc,name.asc").then(r => r.data).catch(() => null),
          sbFetchAllPages("purchase_orders?select=*&order=po_date.desc,created_at_ms.desc", 20).catch(() => []),
          sbFetchAllPages("deliveries_received?select=*&order=delivery_date.desc,created_at_ms.desc", 20).catch(() => []),
          sbFetchAllPages("pos_item_master?select=*&is_active=eq.true&order=exact_item_code.asc", 10).catch(() => []),
          fetch(sheetUrl, { method: "GET", redirect: "follow" }).then(r => r.ok ? r.json() : {}).catch(() => ({}))
        ]);

        if (Array.isArray(brData) && brData.length) {
          state.branches = brData.map(b => String(b.name || "").trim().toUpperCase()).filter(Boolean);
          const locked = getLockedUserBranch(state.activeUser);
          if (locked) state.branch = locked;
          else if (state.branch !== "ALL" && !state.branches.includes(state.branch)) state.branch = "ALL";
        }

        state.itemMasterRows = Array.isArray(imRaw) ? imRaw : [];
        state.sbPoRows = sbPoRaw.map(mapSbPoToNormalized);
        const rawSheetPo = Array.isArray(sheetRes?.poRows) ? sheetRes.poRows : [];
        const rawSheetDr = Array.isArray(sheetRes?.delivRows) ? sheetRes.delivRows : [];
        const sheetPo = rawSheetPo.map(mapSheetPoToNormalized);
        state.poRows = [...state.sbPoRows, ...sheetPo].sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0));

        const sbDr = sbDrRaw.map(mapSbDrToNormalized);
        const sheetDr = rawSheetDr.map(mapSheetDrToNormalized);
        state.delivRows = [...sbDr, ...sheetDr].sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0));

        try {
          sessionStorage.setItem(CACHE_LOGISTICS_KEY, JSON.stringify({
            ts: Date.now(),
            poRows: rawSheetPo,
            delivRows: rawSheetDr
          }));
        } catch (_) {}
        persistPoCache();

        buildItemMasterCatalog();
        populateDropdowns();
        renderBranchPills();
        renderAllTabs();

        const hhmm = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        setPill("live", `Live • ${fmtInt(state.poRows.length)} PO • ${fmtInt(state.delivRows.length)} DR (${hhmm})`);
        if (forceSheetRefresh) toast("Synced Purchase Orders & Deliveries!");
      } catch (err) {
        setPill("err", "Sync Warning");
        if (forceSheetRefresh) toast("Sync error: " + (err.message || "Network error"));
      } finally {
        state.isSyncing = false;
        $("syncIcon")?.classList.remove("spin");
        $("btnSyncLabel").textContent = "Sync Live";
      }
    }

    // =========================================================================
    // FILTERS & RENDERERS
    // =========================================================================
    function populateDropdowns() {
      $("fMonth").innerHTML = `<option value="ALL">All Months (${window.JCT_YEAR || new Date().getFullYear()})</option>` + MONTHS.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join("");
      $("fMonth").value = state.month;

      const supSet = new Set();
      state.poRows.forEach(p => { if (p.supplier) supSet.add(p.supplier); });
      state.delivRows.forEach(d => { if (d.supplier) supSet.add(d.supplier); if (d.sourceTab) supSet.add(d.sourceTab); });
      const sups = [...supSet].sort();
      $("fSupplier").innerHTML = `<option value="ALL">All Suppliers (${sups.length})</option>` + sups.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
      $("fSupplier").value = state.supplier;
    }

    function renderBranchPills() {
      const locked = getLockedUserBranch(state.activeUser);
      const eff = getEffectiveBranch();
      const all = ["ALL", ...state.branches];
      $("branchPills").innerHTML = all.map(b => {
        const dis = Boolean(locked && b !== locked);
        const on = eff === b;
        return `<button type="button" data-branch="${esc(b)}" ${dis ? "disabled" : ""} class="b-pill shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold transition ${
          on ? "bg-amber-500 text-slate-950 shadow-xs" : (dis ? "bg-slate-100 text-slate-300 cursor-not-allowed line-through" : "bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer")
        }">${esc(b === "ALL" ? `All ${state.branches.length} Branches` : b)}</button>`;
      }).join("");

      $("branchPills").querySelectorAll(".b-pill:not([disabled])").forEach(btn => {
        btn.addEventListener("click", () => {
          state.branch = btn.dataset.branch;
          renderBranchPills();
          renderAllTabs();
        });
      });
    }

    function getFilteredPoRows() {
      const effBr = getEffectiveBranch();
      const q = state.search.trim().toLowerCase();
      return state.poRows.filter(p => {
        if (effBr !== "ALL" && p.branch !== effBr) return false;
        if (state.month !== "ALL" && p.month !== state.month) return false;
        if (state.supplier !== "ALL" && p.supplier !== state.supplier) return false;
        if (state.poStatus === "OPEN_ONLY" && p.balQty <= 0) return false;
        if (state.poStatus !== "ALL" && state.poStatus !== "OPEN_ONLY" && p.status !== state.poStatus) return false;
        if (state.start && p.date < state.start) return false;
        if (state.end && p.date > state.end) return false;
        if (q && !`${p.date} ${p.branch} ${p.poNo} ${p.supplier} ${p.code} ${p.model} ${p.status}`.toLowerCase().includes(q)) return false;
        return true;
      });
    }

    function getFilteredDrRows() {
      const effBr = getEffectiveBranch();
      const q = state.search.trim().toLowerCase();
      return state.delivRows.filter(d => {
        if (effBr !== "ALL" && d.branch !== effBr) return false;
        if (state.month !== "ALL" && d.month !== state.month) return false;
        if (state.supplier !== "ALL" && d.supplier !== state.supplier && d.sourceTab !== state.supplier) return false;
        if (state.start && d.date < state.start) return false;
        if (state.end && d.date > state.end) return false;
        if (q && !`${d.date} ${d.branch} ${d.drNo} ${d.poNo} ${d.supplier} ${d.exactCode} ${d.grouped} ${d.imei}`.toLowerCase().includes(q)) return false;
        return true;
      });
    }

    function renderAllTabs() {
      const poList = getFilteredPoRows();
      const drList = getFilteredDrRows();

      let poQty = 0, poAmt = 0, poSrv = 0, poBal = 0, poBalAmt = 0;
      poList.forEach(p => {
        poQty += p.qty;
        poAmt = round2(poAmt + p.totalAmt);
        poSrv += p.servedQty;
        poBal += p.balQty;
        poBalAmt = round2(poBalAmt + p.balAmt);
      });

      let drPaidUnits = 0, drCost = 0;
      drList.forEach(d => {
        if (!d.isFoc) drPaidUnits += d.qty;
        drCost = round2(drCost + d.lineCost);
      });

      $("kpiPoQty").textContent = fmtInt(poQty);
      $("kpiPoAmt").textContent = `Total Cost: ${fmtCompactPhp(poAmt)}`;
      $("kpiPoServed").textContent = fmtInt(poSrv);
      $("kpiFillRate").textContent = `Fill Rate: ${(poQty > 0 ? (poSrv / poQty) * 100 : 0).toFixed(1)}%`;
      $("kpiPoBal").textContent = fmtInt(poBal);
      $("kpiPoBalAmt").textContent = `Open Value: ${fmtCompactPhp(poBalAmt)}`;
      $("kpiDrUnits").textContent = fmtInt(drPaidUnits);
      $("kpiDrCost").textContent = `DR Cost: ${fmtCompactPhp(drCost)}`;

      // Tab 1: PO Feed
      $("poCountLabel").textContent = `Showing ${Math.min(poList.length, 250)} of ${fmtInt(poList.length)} PO lines`;
      $("tPoFeed").innerHTML = poList.length ? poList.slice(0, 250).map(p => {
        const stCls = p.status === "FULLY SERVED"
          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
          : (p.status === "PARTIALLY SERVED" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-rose-50 text-rose-700 border-rose-200");
        return `<tr class="hover:bg-slate-50">
          <td class="p-2.5">${esc(p.date)}</td>
          <td class="p-2.5 font-bold">${esc(p.branch)}</td>
          <td class="p-2.5 font-mono font-bold">${esc(p.poNo)}</td>
          <td class="p-2.5">${esc(p.supplier)}</td>
          <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(p.code)}</td>
          <td class="p-2.5">${esc(p.model)}</td>
          <td class="p-2.5 text-right font-semibold">${fmtInt(p.qty)}</td>
          <td class="p-2.5 text-right text-emerald-700 font-semibold">${fmtInt(p.servedQty)}</td>
          <td class="p-2.5 text-right text-amber-700 font-extrabold">${fmtInt(p.balQty)}</td>
          <td class="p-2.5 text-right">${fmtPhp(p.unitCost)}</td>
          <td class="p-2.5 text-right font-bold">${fmtPhp(p.balAmt)}</td>
          <td class="p-2.5"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold border ${stCls}">${esc(p.status)}</span></td>
        </tr>`;
      }).join("") : emptyRow(12, "No Purchase Orders match your active filters.");

      // Tab 2: Deliveries Received
      const supMap = Object.create(null);
      drList.forEach(d => {
        const k = `${d.supplier}||${d.sourceTab}`;
        const s = supMap[k] || (supMap[k] = { supplier: d.supplier, tab: d.sourceTab, lines: 0, paid: 0, foc: 0, cost: 0 });
        s.lines++;
        if (d.isFoc) s.foc += d.qty; else s.paid += d.qty;
        s.cost = round2(s.cost + d.lineCost);
      });
      const supRows = Object.values(supMap).sort((a, b) => b.cost - a.cost);
      $("tDelivSuppliers").innerHTML = supRows.length ? supRows.map(s => `
        <tr data-sup="${esc(s.supplier)}" class="dr-sup-row hover:bg-amber-50 cursor-pointer">
          <td class="p-2.5 font-extrabold text-slate-900">${esc(s.supplier)}</td>
          <td class="p-2.5 text-slate-500">${esc(s.tab)}</td>
          <td class="p-2.5 text-right">${fmtInt(s.lines)}</td>
          <td class="p-2.5 text-right font-bold text-teal-700">${fmtInt(s.paid)}</td>
          <td class="p-2.5 text-right font-bold text-sky-700">${fmtInt(s.foc)}</td>
          <td class="p-2.5 text-right font-extrabold">${fmtPhp(s.cost)}</td>
        </tr>`).join("") : emptyRow(6);

      $("delivCountLabel").textContent = `Showing ${Math.min(drList.length, 250)} of ${fmtInt(drList.length)} DR rows`;
      $("tDelivFeed").innerHTML = drList.length ? drList.slice(0, 250).map(d => `
        <tr class="hover:bg-slate-50">
          <td class="p-2.5">${esc(d.date)}</td>
          <td class="p-2.5 font-semibold">${esc(d.supplier)}</td>
          <td class="p-2.5 font-bold">${esc(d.branch)}</td>
          <td class="p-2.5 font-mono font-bold">${esc(d.drNo)}</td>
          <td class="p-2.5 font-mono text-indigo-700">${esc(d.poNo || "—")}</td>
          <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(d.exactCode)}</td>
          <td class="p-2.5">${esc(d.grouped)}</td>
          <td class="p-2.5 font-mono text-slate-500">${esc(d.imei || "—")}</td>
          <td class="p-2.5 text-right font-bold">${fmtInt(d.qty)}</td>
          <td class="p-2.5 text-right font-bold">${fmtPhp(d.lineCost)}</td>
          <td class="p-2.5">${d.isFoc
            ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-800">FOC</span>'
            : '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">PAID</span>'}</td>
        </tr>`).join("") : emptyRow(11);

      // Tab 3: PO vs DR Cross-Check
      const crossMap = Object.create(null);
      poList.forEach(p => {
        if (!p.code) return;
        const c = crossMap[p.code] || (crossMap[p.code] = { code: p.code, model: p.model, ordered: 0, delivered: 0, openBal: 0 });
        c.ordered += p.qty;
        c.openBal += p.balQty;
      });
      drList.forEach(d => {
        if (!d.exactCode || d.isFoc) return;
        const c = crossMap[d.exactCode] || (crossMap[d.exactCode] = { code: d.exactCode, model: d.grouped, ordered: 0, delivered: 0, openBal: 0 });
        c.delivered += d.qty;
      });
      const crossRows = Object.values(crossMap).sort((a, b) => b.openBal - a.openBal || b.ordered - a.ordered);
      $("tCrossCheck").innerHTML = crossRows.length ? crossRows.slice(0, 250).map(c => {
        const rate = c.ordered > 0 ? (c.delivered / c.ordered) * 100 : (c.delivered > 0 ? 100 : 0);
        return `<tr class="hover:bg-slate-50">
          <td class="p-2.5 font-mono font-bold text-indigo-700">${esc(c.code)}</td>
          <td class="p-2.5">${esc(c.model)}</td>
          <td class="p-2.5 text-right font-bold">${fmtInt(c.ordered)}</td>
          <td class="p-2.5 text-right font-extrabold text-emerald-700">${fmtInt(c.delivered)}</td>
          <td class="p-2.5 text-right font-extrabold text-amber-700">${fmtInt(c.openBal)}</td>
          <td class="p-2.5 text-right font-bold">${rate.toFixed(1)}%</td>
        </tr>`;
      }).join("") : emptyRow(6);
    }

    // =========================================================================
    // + NEW PO MODAL (MANUAL + EXCEL & PDF DATA PULL)
    // =========================================================================
    function openCreatePoModal() {
      if (!hasPermission(state.activeUser, "po_create")) { toast("You do not have permission to create POs."); return; }
      const ref = generateUniqueRef("PO");
      $("poRefBadge").textContent = ref;
      $("poRefBadge").dataset.ref = ref;
      $("newPoDate").value = getManilaTodayStr();
      const locked = getLockedUserBranch(state.activeUser);
      $("newPoBranch").innerHTML = state.branches.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
      if (locked) { $("newPoBranch").value = locked; $("newPoBranch").disabled = true; }
      else { $("newPoBranch").disabled = false; $("newPoBranch").value = state.branches[0] || "SES MEGA"; }
      $("newPoNo").value = "";
      $("newPoSupplier").value = "SAMSUNG";
      state.poDraftLines = [];
      renderPoDraftLines();
      $("createPoModal").classList.remove("hidden");
    }

    function renderPoDraftLines() {
      $("poBatchCount").textContent = String(state.poDraftLines.length);
      const total = state.poDraftLines.reduce((s, l) => round2(s + l.qty * l.unitCost), 0);
      $("poBatchTotalText").textContent = `Total: ${fmtPhp(total)}`;

      $("tPoDraftLines").innerHTML = state.poDraftLines.length ? state.poDraftLines.map((l, idx) => `
        <tr>
          <td class="p-2 text-slate-400 font-bold">${idx + 1}</td>
          <td class="p-2 font-mono font-bold text-indigo-700">${esc(l.code)}</td>
          <td class="p-2">${esc(l.model)}</td>
          <td class="p-2 text-right font-extrabold">${fmtInt(l.qty)}</td>
          <td class="p-2 text-right">${fmtPhp(l.unitCost)}</td>
          <td class="p-2 text-right font-bold">${fmtPhp(round2(l.qty * l.unitCost))}</td>
          <td class="p-2 text-right"><button type="button" data-rmidx="${idx}" class="po-rm-line text-rose-600 font-bold cursor-pointer">&times;</button></td>
        </tr>`).join("") : `<tr><td colspan="7" class="p-4 text-center text-slate-400 italic">Import an Excel/PDF file above or add line items manually.</td></tr>`;

      $("tPoDraftLines").querySelectorAll(".po-rm-line").forEach(btn => {
        btn.addEventListener("click", () => {
          state.poDraftLines.splice(Number(btn.dataset.rmidx), 1);
          renderPoDraftLines();
        });
      });
    }

    function addManualPoLine() {
      const code = $("newPoCode").value.trim().toUpperCase();
      const model = $("newPoModel").value.trim().toUpperCase() || code;
      const qty = Math.max(1, Math.round(Number($("newPoQty").value) || 1));
      const unitCost = Math.max(0, round2(Number($("newPoCost").value) || 0));
      const srp = Math.max(0, round2(Number($("newPoSrp").value) || 0));
      const color = $("newPoColor").value.trim().toUpperCase();
      if (!code) { toast("Enter an Exact Item Code."); $("newPoCode").focus(); return; }

      state.poDraftLines.push({ code, model, color, srp, qty, unitCost });
      $("newPoCode").value = "";
      $("newPoModel").value = "";
      $("newPoQty").value = 1;
      $("newPoCost").value = 0;
      $("newPoSrp").value = 0;
      $("newPoColor").value = "";
      renderPoDraftLines();
    }

    async function handlePoImportFile(file) {
      if (!file) return;
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".xlsm") || lower.endsWith(".xlsb")) {
        toast("Macro-enabled workbooks (.xlsm/.xlsb) are blocked for security. Save as .xlsx or .csv.");
        $("poImportFile").value = "";
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        toast("File exceeds 10 MB limit.");
        $("poImportFile").value = "";
        return;
      }
      try {
        if (lower.endsWith(".pdf")) {
          if (!window.pdfjsLib) { toast("PDF reader library still loading — try again in a second."); return; }
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
          const buf = await file.arrayBuffer();
          const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
          let fullText = "";
          for (let p = 1; p <= Math.min(pdf.numPages, 15); p++) {
            const page = await pdf.getPage(p);
            const content = await page.getTextContent();
            fullText += "\n" + content.items.map(it => it.str).join(" ");
          }
          const poMatch = fullText.match(/\b(?:PO[#\s:-]*|PURCHASE ORDER[#\s:-]*)([A-Z0-9\-]{4,20})\b/i);
          if (poMatch && !$("newPoNo").value.trim()) $("newPoNo").value = poMatch[1].toUpperCase();

          const lines = fullText.split(/\r?\n/);
          const extracted = [];
          lines.forEach(line => {
            const codeM = line.match(/\b([A-Z]{1,4}-[A-Z0-9]{3,14})\b/i);
            if (!codeM) return;
            const code = codeM[1].toUpperCase();
            const nums = (line.replace(codeM[0], "").match(/\b\d+(?:,\d{3})*(?:\.\d{1,2})?\b/g) || [])
              .map(n => Number(n.replace(/,/g, "")));
            const qty = nums.find(n => Number.isInteger(n) && n > 0 && n <= 500) || 1;
            const cost = nums.find(n => n > 100 && n !== qty) || (state.skuCatalog[code]?.cost || 0);
            extracted.push({
              code,
              model: state.skuCatalog[code]?.grouped || code,
              color: "",
              srp: state.skuCatalog[code]?.srp || 0,
              qty,
              unitCost: cost
            });
          });
          if (!extracted.length) { toast("Could not detect item codes in PDF. Try Excel/CSV or manual entry."); return; }
          state.poDraftLines.push(...extracted);
          renderPoDraftLines();
          toast(`Pulled ${extracted.length} line item(s) from PDF!`);
        } else {
          if (!window.XLSX) { toast("Excel library still loading."); return; }
          const buf = await file.arrayBuffer();
          const wb = XLSX.read(buf, { type: "array", raw: true });
          const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" });
          if (rows.length < 2) throw new Error("Empty spreadsheet.");

          let hdrIdx = 0;
          for (let r = 0; r < Math.min(rows.length, 10); r++) {
            const up = (rows[r] || []).map(c => sanitizeCellText(c).toUpperCase());
            if (up.some(h => h.includes("CODE") || h.includes("SKU") || h.includes("MODEL")) && up.some(h => h.includes("QTY"))) {
              hdrIdx = r; break;
            }
          }
          const hdr = (rows[hdrIdx] || []).map(c => sanitizeCellText(c).toUpperCase());
          const findC = (keys) => hdr.findIndex(h => keys.some(k => h === k || h.includes(k)));
          const cPo = findC(["PO#", "PO NO", "PO_NO"]);
          const cCode = findC(["MODEL CODE", "EXACT_ITEM_CODE", "ITEM CODE", "SKU", "MODEL"]);
          const cMod = findC(["MODEL", "DESCRIPTION"]);
          const cQty = findC(["QTY", "QUANTITY"]);
          const cCost = findC(["UNIT COST", "COST", "DP"]);
          if (cCode === -1 || cQty === -1) throw new Error("Missing ITEM CODE or QTY columns.");

          let added = 0;
          for (let r = hdrIdx + 1; r < rows.length; r++) {
            const row = rows[r] || [];
            const code = sanitizeCellText(row[cCode]).toUpperCase();
            const qty = Math.round(parseCommaNumber(row[cQty]));
            if (!code || qty <= 0) continue;
            if (cPo > -1 && row[cPo] && !$("newPoNo").value.trim()) $("newPoNo").value = sanitizeCellText(row[cPo]).toUpperCase();
            const unitCost = cCost > -1 ? round2(parseCommaNumber(row[cCost])) : (state.skuCatalog[code]?.cost || 0);
            const model = (cMod > -1 && row[cMod]) ? sanitizeCellText(row[cMod]).toUpperCase() : (state.skuCatalog[code]?.grouped || code);
            state.poDraftLines.push({ code, model, color: "", srp: state.skuCatalog[code]?.srp || 0, qty, unitCost });
            added++;
          }
          renderPoDraftLines();
          toast(`Imported ${added} PO line item(s) from Excel!`);
        }
      } catch (err) {
        toast("Import failed: " + (err.message || "Invalid file"));
      } finally {
        $("poImportFile").value = "";
      }
    }

    async function submitPoBatchToSupabase() {
      if (!hasPermission(state.activeUser, "po_create")) { toast("Not authorized to create POs."); return; }
      const poDate = $("newPoDate").value;
      const branch = getLockedUserBranch(state.activeUser) || $("newPoBranch").value;
      const poNo = $("newPoNo").value.trim().toUpperCase();
      const supplier = $("newPoSupplier").value.trim().toUpperCase() || "SAMSUNG";

      if (!poDate) { toast("Select PO Date."); return; }
      if (!poNo) { toast("Enter PO Number."); $("newPoNo").focus(); return; }
      if (!state.poDraftLines.length) {
        if ($("newPoCode").value.trim()) addManualPoLine();
        else { toast("Add at least 1 line item to the PO."); return; }
      }

      const txnRef = $("poRefBadge").dataset.ref || generateUniqueRef("PO");
      const baseTs = Date.now();
      const payloads = state.poDraftLines.map((l, idx) => {
        const tot = round2(l.qty * l.unitCost);
        return {
          id: `po_${baseTs}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          txn_ref: txnRef,
          po_date: poDate,
          month: monthFromYmd(poDate),
          branch,
          po_no: poNo,
          supplier,
          model_code: l.code,
          model: l.model,
          color: l.color || "",
          srp: l.srp || 0,
          qty: l.qty,
          unit_cost: l.unitCost,
          total_amt: tot,
          served_qty: 0,
          bal_qty: l.qty,
          served_amt: 0,
          bal_amt: tot,
          status: "UNSERVED",
          created_by: state.activeUser?.name || "STAFF",
          created_at_ms: baseTs + idx
        };
      });

      const btn = $("btnSubmitPoBatch");
      btn.disabled = true; btn.textContent = "Saving PO...";
      try {
        await sbFetch("purchase_orders", {
          method: "POST",
          headers: { "Prefer": "return=minimal" },
          body: payloads
        });
        $("createPoModal").classList.add("hidden");
        await syncAllData(false);
        toast(`✅ Saved Purchase Order ${poNo} (${payloads.length} lines)!`);
      } catch (err) {
        toast("PO save failed: " + (err.message || "SQL Error"));
      } finally {
        btn.disabled = false; btn.textContent = "Save Purchase Order to Supabase";
      }
    }

    // =========================================================================
    // + RECEIVE DELIVERY MODAL
    // =========================================================================
    function openReceiveDrModal() {
      if (!hasPermission(state.activeUser, "po_receive")) { toast("You do not have permission to receive deliveries."); return; }
      const ref = generateUniqueRef("DR");
      $("drRefBadge").textContent = ref;
      $("drRefBadge").dataset.ref = ref;
      $("drDate").value = getManilaTodayStr();

      const locked = getLockedUserBranch(state.activeUser);
      $("drBranch").innerHTML = state.branches.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
      if (locked) { $("drBranch").value = locked; $("drBranch").disabled = true; }
      else { $("drBranch").disabled = false; $("drBranch").value = state.branches[0] || "SES MEGA"; }

      const openSqlPos = state.sbPoRows.filter(p => p.balQty > 0 && (!locked || p.branch === locked));
      $("selOpenPoPull").innerHTML = `<option value="">-- Standalone Delivery (No Linked PO) --</option>` +
        openSqlPos.map(p => `<option value="${esc(p.id)}">${esc(p.poNo)} • ${esc(p.branch)} • ${esc(p.code)} (Open Bal: ${p.balQty})</option>`).join("");

      state.linkedPoObj = null;
      $("drNo").value = "";
      $("drPoNo").value = "";
      $("drSupplier").value = "SAMSUNG";
      $("drCode").value = "";
      $("drGrouped").value = "";
      $("drTrackType").value = "SERIALIZED";
      $("drQty").value = 1;
      $("drQty").readOnly = true;
      $("drUnitCost").value = 0;
      $("drIsFoc").checked = false;
      $("drImeis").value = "";
      $("drImeiSection").classList.remove("hidden");
      $("receiveDrModal").classList.remove("hidden");
    }

    async function submitReceiveDrToSupabase() {
      if (!hasPermission(state.activeUser, "po_receive")) { toast("Not authorized to receive deliveries."); return; }
      const drDate = $("drDate").value;
      const branch = getLockedUserBranch(state.activeUser) || $("drBranch").value;
      const drNo = $("drNo").value.trim().toUpperCase();
      const poNo = $("drPoNo").value.trim().toUpperCase();
      const supplier = $("drSupplier").value.trim().toUpperCase() || "SAMSUNG";
      const code = $("drCode").value.trim().toUpperCase();
      const grouped = $("drGrouped").value.trim().toUpperCase() || code;
      const trackType = $("drTrackType").value;
      const isFoc = $("drIsFoc").checked;
      const unitCost = isFoc ? 0 : Math.max(0, round2(Number($("drUnitCost").value) || 0));

      if (!drDate) { toast("Select Delivery Date."); return; }
      if (!drNo) { toast("Enter DR Number."); $("drNo").focus(); return; }
      if (!code) { toast("Enter Exact Item Code."); $("drCode").focus(); return; }

      const txnRef = $("drRefBadge").dataset.ref || generateUniqueRef("DR");
      const baseTs = Date.now();
      let payloads = [];
      let totalReceivedQty = 0;

      if (trackType === "SERIALIZED") {
        const imeiLines = $("drImeis").value.split(/\r?\n/).map(s => s.trim().toUpperCase()).filter(Boolean);
        if (!imeiLines.length) { toast("Scan or paste at least 1 IMEI / Serial for Serialized delivery."); $("drImeis").focus(); return; }
        totalReceivedQty = imeiLines.length;
        payloads = imeiLines.map((imei, idx) => ({
          id: `dr_${baseTs}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          txn_ref: txnRef,
          delivery_date: drDate,
          month: monthFromYmd(drDate),
          source_tab: supplier === "SAMSUNG" ? "SAMSUNG" : "MB REPORT",
          supplier,
          branch,
          dr_no: drNo,
          po_no: poNo,
          qty: 1,
          model: code,
          imei,
          imei_key: normalizeImeiKey(imei),
          item_type: "SERIALIZED",
          is_foc: isFoc,
          unit_cost: unitCost,
          line_cost: unitCost,
          exact_item_code: code,
          grouped_model_color: grouped,
          received_by: state.activeUser?.name || "STAFF",
          created_at_ms: baseTs + idx
        }));
      } else {
        const qty = Math.max(1, Math.round(Number($("drQty").value) || 1));
        totalReceivedQty = qty;
        payloads = [{
          id: `dr_${baseTs}_0_${Math.random().toString(36).slice(2, 6)}`,
          txn_ref: txnRef,
          delivery_date: drDate,
          month: monthFromYmd(drDate),
          source_tab: supplier === "SAMSUNG" ? "SAMSUNG" : "MB REPORT",
          supplier,
          branch,
          dr_no: drNo,
          po_no: poNo,
          qty,
          model: code,
          imei: "",
          imei_key: "",
          item_type: "NON-SERIALIZED",
          is_foc: isFoc,
          unit_cost: unitCost,
          line_cost: round2(unitCost * qty),
          exact_item_code: code,
          grouped_model_color: grouped,
          received_by: state.activeUser?.name || "STAFF",
          created_at_ms: baseTs
        }];
      }

      const btn = $("btnSubmitReceiveDr");
      btn.disabled = true; btn.textContent = "Saving Delivery...";
      try {
        await sbFetch("deliveries_received", {
          method: "POST",
          headers: { "Prefer": "return=minimal" },
          body: payloads
        });

        if (state.linkedPoObj && state.linkedPoObj.id) {
          const po = state.linkedPoObj;
          const newServed = po.servedQty + totalReceivedQty;
          const newBal = Math.max(0, po.qty - newServed);
          const newStatus = newBal <= 0 ? "FULLY SERVED" : "PARTIALLY SERVED";
          await sbFetch(`purchase_orders?id=eq.${encodeURIComponent(po.id)}`, {
            method: "PATCH",
            headers: { "Prefer": "return=minimal" },
            body: {
              served_qty: newServed,
              bal_qty: newBal,
              served_amt: round2(newServed * po.unitCost),
              bal_amt: round2(newBal * po.unitCost),
              status: newStatus
            }
          });
        }

        $("receiveDrModal").classList.add("hidden");
        await syncAllData(false);
        toast(`✅ Received ${fmtInt(totalReceivedQty)} unit(s) on DR# ${drNo}!`);
      } catch (err) {
        toast("Receive DR failed: " + (err.message || "SQL Error"));
      } finally {
        btn.disabled = false; btn.textContent = "Save Delivery to Supabase";
      }
    }

    function copySummary() {
      const poList = getFilteredPoRows();
      const drList = getFilteredDrRows();
      const poQty = poList.reduce((s, p) => s + p.qty, 0);
      const poBal = poList.reduce((s, p) => s + p.balQty, 0);
      const drUnits = drList.filter(d => !d.isFoc).reduce((s, d) => s + d.qty, 0);
      const lines = [
        `🚚 JCT PO & Delivery Update (${getEffectiveBranch()})`,
        `• PO Ordered: ${fmtInt(poQty)} | Open PO Bal: ${fmtInt(poBal)}`,
        `• Paid Deliveries Received: ${fmtInt(drUnits)} units`
      ];
      copyTextSafe(lines.join("\n"), "PO & Delivery summary copied!");
    }

    function exportCsv() {
      const csvCell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
      let headers = [], rows = [], name = "JCT_PO";
      if (state.activeTab === "deliveries") {
        name = "JCT_Deliveries";
        headers = ["DATE","SUPPLIER","BRANCH","DR_NO","PO_NO","EXACT_CODE","MODEL","IMEI","QTY","LINE_COST","FOC"];
        rows = getFilteredDrRows().map(d => [d.date, d.supplier, d.branch, d.drNo, d.poNo, d.exactCode, d.grouped, d.imei, d.qty, d.lineCost, d.isFoc ? "FOC" : "PAID"]);
      } else {
        headers = ["DATE","BRANCH","PO_NO","SUPPLIER","EXACT_CODE","MODEL","QTY","SERVED","BAL_QTY","UNIT_COST","BAL_AMT","STATUS"];
        rows = getFilteredPoRows().map(p => [p.date, p.branch, p.poNo, p.supplier, p.code, p.model, p.qty, p.servedQty, p.balQty, p.unitCost, p.balAmt, p.status]);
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
      document.querySelectorAll(".po-panel").forEach(p => p.classList.add("hidden"));
      $("tab-" + tab)?.classList.remove("hidden");
      document.querySelectorAll(".po-tab").forEach(b => {
        const on = b.dataset.tab === tab;
        b.className = "po-tab flex-1 min-w-[145px] py-2.5 px-3 rounded-xl text-xs sm:text-sm cursor-pointer " + (on ? "font-bold bg-slate-900 text-white" : "font-semibold text-slate-600 hover:bg-slate-100");
      });
    }

    async function initPoModule() {
      if (window.__JCT_PO_INIT__) return;
      window.__JCT_PO_INIT__ = true;
      if (typeof refreshIcons !== "function" || typeof sbFetch !== "function") {
        const syncEl = document.getElementById("syncText");
        if (syncEl) syncEl.textContent = "Missing jct-shared.js — open via local server inside titanium-portal-2026";
        return;
      }
      refreshIcons();

      const ok = await initInheritedSession();
      if (!ok) return;

      window.addEventListener("pagehide", () => stampPoTimeOut(true));
      window.addEventListener("beforeunload", () => stampPoTimeOut(true));
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && state.accessSessionId) sendPoHeartbeat(); });

      $("btnSignOut").addEventListener("click", handleSignOutToHome);
      $("btnSyncAll").addEventListener("click", () => syncAllData(true));
      $("btnCopySummary").addEventListener("click", copySummary);
      $("btnExportCsv").addEventListener("click", exportCsv);

      document.querySelectorAll(".po-tab").forEach(b => b.addEventListener("click", () => switchTab(b.dataset.tab)));

      $("fMonth").addEventListener("change", e => { state.month = e.target.value; renderAllTabs(); });
      $("fSupplier").addEventListener("change", e => { state.supplier = e.target.value; renderAllTabs(); });
      $("fPoStatus").addEventListener("change", e => { state.poStatus = e.target.value; renderAllTabs(); });
      $("fStart").addEventListener("change", e => { state.start = e.target.value; renderAllTabs(); });
      $("fEnd").addEventListener("change", e => { state.end = e.target.value; renderAllTabs(); });
      $("fSearch").addEventListener("input", debounce(e => { state.search = e.target.value; renderAllTabs(); }, 180));
      $("btnReset").addEventListener("click", () => {
        state.branch = getLockedUserBranch(state.activeUser) || "ALL";
        state.month = state.supplier = state.poStatus = "ALL";
        state.start = state.end = state.search = "";
        $("fMonth").value = $("fSupplier").value = $("fPoStatus").value = "ALL";
        $("fStart").value = $("fEnd").value = $("fSearch").value = "";
        renderBranchPills();
        renderAllTabs();
      });

      $("tDelivSuppliers").addEventListener("click", e => {
        const tr = e.target.closest(".dr-sup-row");
        if (!tr) return;
        state.supplier = tr.dataset.sup;
        $("fSupplier").value = tr.dataset.sup;
        renderAllTabs();
      });

      // Create PO Modal
      $("btnOpenCreatePo").addEventListener("click", openCreatePoModal);
      $("btnCloseCreatePo").addEventListener("click", () => $("createPoModal").classList.add("hidden"));
      $("btnCancelCreatePo").addEventListener("click", () => $("createPoModal").classList.add("hidden"));
      $("btnTriggerPoImport").addEventListener("click", () => $("poImportFile").click());
      $("poImportFile").addEventListener("change", e => handlePoImportFile(e.target.files?.[0]));
      attachSkuTypeahead($("newPoCode"), $("poCodeDropdown"), picked => {
        $("newPoModel").value = picked.grouped;
        if (picked.cost > 0) $("newPoCost").value = picked.cost;
        if (picked.srp > 0) $("newPoSrp").value = picked.srp;
      });
      $("btnAddPoLine").addEventListener("click", addManualPoLine);
      $("btnSubmitPoBatch").addEventListener("click", submitPoBatchToSupabase);

      // Receive DR Modal
      $("btnOpenReceiveDr").addEventListener("click", openReceiveDrModal);
      $("btnCloseReceiveDr").addEventListener("click", () => $("receiveDrModal").classList.add("hidden"));
      $("btnCancelReceiveDr").addEventListener("click", () => $("receiveDrModal").classList.add("hidden"));
      $("selOpenPoPull").addEventListener("change", e => {
        const po = state.sbPoRows.find(p => String(p.id) === e.target.value);
        state.linkedPoObj = po || null;
        if (!po) return;
        if (!getLockedUserBranch(state.activeUser)) $("drBranch").value = po.branch;
        $("drPoNo").value = po.poNo;
        $("drSupplier").value = po.supplier;
        $("drCode").value = po.code;
        $("drGrouped").value = po.model;
        $("drUnitCost").value = po.unitCost;
        $("drQty").value = po.balQty;
      });
      attachSkuTypeahead($("drCode"), $("drCodeDropdown"), picked => {
        $("drGrouped").value = picked.grouped;
        if (picked.cost > 0) $("drUnitCost").value = picked.cost;
        if (picked.trackType === "NON-SERIALIZED") {
          $("drTrackType").value = "NON-SERIALIZED";
          $("drImeiSection").classList.add("hidden");
          $("drQty").readOnly = false;
        }
      });
      $("drTrackType").addEventListener("change", e => {
        const isNonSer = e.target.value === "NON-SERIALIZED";
        $("drImeiSection").classList.toggle("hidden", isNonSer);
        $("drQty").readOnly = !isNonSer;
      });
      $("drImeis").addEventListener("input", () => {
        if ($("drTrackType").value !== "SERIALIZED") return;
        const lines = $("drImeis").value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        $("drQty").value = Math.max(1, lines.length);
      });
      $("btnSubmitReceiveDr").addEventListener("click", submitReceiveDrToSupabase);

      hydratePoFromCache();
      await syncAllData(false);
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initPoModule);
    else initPoModule();
