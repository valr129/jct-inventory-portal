    // =========================================================================
    // CONFIG — HOME COMMAND HUB (FIXED & PROTOTYPE-SAFE)
    // =========================================================================
    const CURRENT_PAGE_NAME = "Home Command Hub";
    const CACHE_LOGISTICS_KEY = (window.JCT_DEFAULTS && window.JCT_DEFAULTS.CACHE_LOGISTICS_KEY) || "JCT_CACHE_LOGISTICS_2026";
    const CACHE_HOME_SNAP_KEY = "JCT_CACHE_HOME_SNAP_" + (window.JCT_YEAR || new Date().getFullYear());
    const LOCAL_LINKS_FALLBACK_KEY = "JCT_PORTAL_LINKS_5MOD_" + (window.JCT_YEAR || new Date().getFullYear());

    const BUILTIN_MODULE_URLS = {
      app_overview: "./overview.html",
      app_inventory: "./inventory.html",
      app_po: "./po.html",
      app_pos: "./pos.html",
      app_sys_control: "./system-control.html"
    };

    const DEFAULT_FIVE_MODULES = [
      { slug: "app_overview", category: "APP", title: "1. Overview", subtitle: "Executive dashboard, sales trends, Top Frontliners & live Unit/IMEI Tracker", url: "./overview.html", icon: "layout-dashboard", min_role: "STAFF", sort_order: 10 },
      { slug: "app_inventory", category: "APP", title: "2. Inventory", subtitle: "Stock Transfer, SOH, Excel P.Count, P.Count vs SOH (date range), FIFO 6-Mo Aging & Defective", url: "./inventory.html", icon: "boxes", min_role: "STAFF", sort_order: 20 },
      { slug: "app_po", category: "APP", title: "3. Purchase Order", subtitle: "Create PO, Receive Delivery, open PO balances, supplier deliveries & fill rates", url: "./po.html", icon: "truck", min_role: "STAFF", sort_order: 30 },
      { slug: "app_pos", category: "APP", title: "4. POS", subtitle: "Reservation Slip (auto-pull Ref#), Collection / AR, Sales Invoice & Sales Return", url: "./pos.html", icon: "shopping-cart", min_role: "STAFF", sort_order: 40 },
      { slug: "app_sys_control", category: "APP", title: "5. System Control", subtitle: "Editable Supabase tables for Transactions, Users, Branches, MOPs & Lookup Lists", url: "./system-control.html", icon: "sliders-horizontal", min_role: "ADMIN", sort_order: 50 }
    ];

    const DEFAULT_SOP_LINKS = [
      { slug: "sop_pricelist", category: "SOP", title: "Official 2026 Price List & Promos", subtitle: "Latest SRP, trade-in tokens & freebie mechanics", url: "", icon: "file-spreadsheet", min_role: "STAFF", sort_order: 10 },
      { slug: "sop_careplus", category: "SOP", title: "Samsung Care+ Enrollment Guide", subtitle: "Step-by-step attach rules & claim SOPs", url: "", icon: "shield-check", min_role: "STAFF", sort_order: 20 },
      { slug: "sop_banks", category: "SOP", title: "Installment Bank & Term Matrix", subtitle: "0% installment terminals, terms & Home Credit / Salmon guide", url: "", icon: "credit-card", min_role: "STAFF", sort_order: 30 },
      { slug: "sop_support", category: "SOP", title: "IT & Admin Support Desk", subtitle: "Report IMEI discrepancies, void requests & PIN resets", url: "", icon: "headphones", min_role: "STAFF", sort_order: 40 }
    ];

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
      monitorPollTimer: null,
      branches: [...FALLBACK_BRANCHES],
      salesRows: [],
      poRows: [],
      delivRows: [],
      allTransfers: [],
      transfersRows: [],
      defectiveRows: [],
      notificationsList: [],
      notifTabFilter: "ALL",
      activeInspectTransferId: "",
      todayReceiptsCount: 0,
      nearSixMonthCount: 0,
      overSixMonthCount: 0,
      announcements: [],
      editingNoticeId: null,
      existingNoticeAttachment: null,
      removeExistingAttachment: false,
      selectedNoticeFile: null,
      portalLinks: [],
      hasLinksTable: false,
      hasNoticesTable: false,
      accessLogs: [],
      logFilterDate: "",
      logFilterPage: "ALL",
      logFilterSearch: "",
      quickStockQuery: "",
      deductSalesInStockCheck: true,
      stockIndexBuilt: false,
      skuStockList: [],
      inStockImeis: [],
      isRefreshing: false,
      pendingReturnTo: "",
      pinResetFormVisible: false
    };

    const MODULE_TREE_PREFIXES = {
      app_overview:    ["ov_"],
      app_inventory:   ["inv_"],
      app_po:          ["po_"],
      app_pos:         ["pos_"],
      app_sys_control: ["sys_"]
    };

    function isPinResetAnnouncement(a) {
      return String(a?.title || "").trim().toUpperCase() === "PIN RESET REQUEST";
    }

    function getManilaGreeting() {
      try {
        const hr = parseInt(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Manila", hour: "2-digit", hour12: false }).format(new Date()), 10);
        if (hr < 12) return "Good morning";
        if (hr < 18) return "Good afternoon";
        return "Good evening";
      } catch (_) { return "Welcome"; }
    }

    function updateManilaClock() {
      try {
        const nowStr = new Intl.DateTimeFormat("en-PH", {
          timeZone: "Asia/Manila", weekday: "short", month: "short", day: "numeric", year: "numeric",
          hour: "2-digit", minute: "2-digit", hour12: true
        }).format(new Date());
        if ($("manilaClockSub")) $("manilaClockSub").textContent = `${nowStr} (Manila) • Multi-Branch Live Operations`;
      } catch (_) {}
    }

    function formatManilaDate(iso) {
      if (!iso) return "—";
      try {
        return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
      } catch (_) { return String(iso).slice(0, 10); }
    }

    function formatManilaTime(iso) {
      if (!iso) return "—";
      try {
        return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date(iso));
      } catch (_) { return String(iso).slice(11, 16); }
    }

    function formatDurationMins(mins) {
      const m = Math.max(0, Math.round(Number(mins) || 0));
      if (m < 1) return "< 1m";
      if (m < 60) return `${m}m`;
      const h = Math.floor(m / 60), rem = m % 60;
      return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
    }

    // =========================================================================
    // MASTER STAFF PIN AUTH + FAST SESSION CACHE
    // =========================================================================
    async function uploadBulletinAttachmentToStorage(file) {
      if (!file) return null;
      const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
      const isImg = file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg)$/i.test(file.name);
      if (!isPdf && !isImg) throw new Error("Only PDF or Image files (PNG, JPG, WEBP, GIF, SVG) are allowed.");
      if (file.size > 10 * 1024 * 1024) throw new Error("Attachment exceeds 10 MB limit.");

      const safeFileName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const objectPath = `bulletins/${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${safeFileName}`;
      const uploadUrl = `${SUPABASE_URL}/storage/v1/object/portal-attachments/${objectPath}`;

      const headers = {
        "apikey": SUPABASE_KEY,
        "Content-Type": file.type || (isPdf ? "application/pdf" : "image/png"),
        "x-upsert": "true"
      };
      if (SUPABASE_KEY.startsWith("eyJ")) headers["Authorization"] = "Bearer " + SUPABASE_KEY;

      const res = await fetch(uploadUrl, { method: "POST", headers, body: file });
      if (!res.ok) {
        const errTxt = await res.text();
        throw new Error(`Storage upload failed (${res.status}): Run Query 08 first. ${errTxt.slice(0, 120)}`);
      }

      const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/portal-attachments/${objectPath}`;
      return { url: publicUrl, name: file.name, type: isPdf ? "PDF" : "IMAGE" };
    }

    function showPinError(msg) {
      const el = $("pinGateError");
      if (!el) return;
      if (!msg) { el.classList.add("hidden"); el.textContent = ""; return; }
      el.textContent = msg;
      el.classList.remove("hidden");
    }

    function populateResetBranchDropdown() {
      const sel = $("inResetBranch");
      if (!sel) return;
      const names = state.branches.map(b => typeof b === "string" ? b : b.name);
      sel.innerHTML = `<option value="ALL">All Branches</option>` +
        names.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
    }

    function resetPinResetFormUi() {
      const btn = $("btnSubmitResetRequest");
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Submit Request";
      }
      $("pinResetStatus")?.classList.add("hidden");
      if ($("inResetName")) $("inResetName").value = "";
      if ($("inResetBranch")) $("inResetBranch").value = "ALL";
      if ($("inResetNote")) $("inResetNote").value = "";
    }

    async function submitPinResetRequest() {
      if (window.JCTPinReset) {
        await window.JCTPinReset.submitStaffRequest();
      }
    }

    async function applySignedInUser(user, remember, isFallback = false, silentRestore = false) {
      user.allowed_modules = parseAllowedModules(user.allowed_modules);
      state.activeUser = user;
      const locked = getLockedUserBranch(state.activeUser);

      $("userLabel").textContent = locked ? `${user.name} • ${locked}` : `${user.name} • ${user.role}`;
      $("btnSignOut").classList.remove("hidden");
      $("pinGateModal").classList.add("hidden");
      showPinError("");

      $("heroGreeting").textContent = `${getManilaGreeting()}, ${user.name}!`;
      $("scopePillText").textContent = locked
        ? `🔒 Active Store: ${locked} (${user.role})`
        : `🌐 Full Multi-Branch Access (${user.role})`;

      const sessionPayload = JSON.stringify({
        id: user.id,
        name: user.name,
        role: user.role,
        branch: user.branch,
        allowed_modules: user.allowed_modules,
        pin: user.pin,
        verifiedAt: Date.now()
      });
      try {
        if (remember) {
          localStorage.setItem(SESSION_STORAGE_KEY, sessionPayload);
          sessionStorage.removeItem(SESSION_STORAGE_KEY);
        } else {
          sessionStorage.setItem(SESSION_STORAGE_KEY, sessionPayload);
          localStorage.removeItem(SESSION_STORAGE_KEY);
        }
      } catch (_) {}

      if (state.pendingReturnTo && /^[a-z0-9_\-]+\.html$/i.test(state.pendingReturnTo)) {
        const dest = "./" + state.pendingReturnTo;
        state.pendingReturnTo = "";
        window.location.href = dest;
        return;
      }

      $("btnOpenMonitor").classList.toggle("hidden", !isAdminOrBoss(state.activeUser));
      $("branchCheckinSection").classList.toggle("hidden", !isAdminOrBoss(state.activeUser));
      $("btnOpenPostNotice").classList.toggle("hidden", !isAdminOrBoss(state.activeUser));
      $("btnManageLinks").classList.toggle("hidden", !isAdminOnly(state.activeUser));

      renderAppLaunchers();
      renderAnnouncements();
      renderHeroPulseKpis();
      renderNotificationCenter();

      if (!isFallback && !state.accessSessionId) {
        startHomeAccessSession();
      }

      if (isAdminOrBoss(state.activeUser)) {
        startAdminMonitorPolling();
        loadMonitorAndCheckinBoard(true);
      } else if (state.monitorPollTimer) {
        clearInterval(state.monitorPollTimer);
        state.monitorPollTimer = null;
      }

	if (isAdminOnly(state.activeUser) && window.JCTPinReset) {
        window.JCTPinReset.loadPendingForAdmin(state.activeUser).then(() => renderNotificationCenter());
      }


      if (!silentRestore) toast(`Welcome, ${user.name}!`);
    }

    async function handlePinSubmit() {
      const pin = $("inStaffPin").value.trim();
      const btn = $("btnPinSubmit");
      btn.disabled = true;
      btn.textContent = "Verifying PIN...";
      showPinError("");
      try {
        const res = await verifyPin(pin);
        if (!res || !res.ok) {
          showPinError(res?.error || "Invalid or inactive PIN.");
          $("inStaffPin").select();
          return;
        }
        await applySignedInUser(res.user, $("chkRememberPin").checked, res.source === "FALLBACK", false);
      } finally {
        btn.disabled = false;
        btn.textContent = "Sign In & Open Portal";
      }
    }

    async function tryAutoRestoreSession() {
      let saved = null;
      let fromLocal = true;
      try {
        const rawLocal = localStorage.getItem(SESSION_STORAGE_KEY);
        const rawSess = sessionStorage.getItem(SESSION_STORAGE_KEY);
        if (rawLocal) {
          saved = JSON.parse(rawLocal);
          fromLocal = true;
        } else if (rawSess) {
          saved = JSON.parse(rawSess);
          fromLocal = false;
        }
      } catch (_) {}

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
          await applySignedInUser(cachedUser, fromLocal, false, true);
          verifyPin(saved.pin).then(res => {
            if (res && res.ok) {
              applySignedInUser(res.user, fromLocal, res.source === "FALLBACK", true);
            } else if (res && res.ok === false) {
              handleSignOut();
            }
          }).catch(() => {});
          return;
        }

        const res = await verifyPin(saved.pin);
        if (res && res.ok) {
          await applySignedInUser(res.user, fromLocal, res.source === "FALLBACK", true);
          return;
        }
        try {
          localStorage.removeItem(SESSION_STORAGE_KEY);
          sessionStorage.removeItem(SESSION_STORAGE_KEY);
        } catch (_) {}
      }

      $("pinGateModal").classList.remove("hidden");
      setTimeout(() => $("inStaffPin")?.focus(), 100);
    }

    async function startHomeAccessSession() {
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
            branch: state.activeUser.branch || "ALL",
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
        if (document.visibilityState === "visible") sendHeartbeat();
      }, 45000);
    }

    function sendHeartbeat() {
      if (!state.accessSessionId) return;
      const nowIso = new Date().toISOString();
      const mins = round2((Date.now() - state.accessTimeInMs) / 60000);
      sbFetch(`site_access_logs?id=eq.${encodeURIComponent(state.accessSessionId)}`, {
        method: "PATCH",
        headers: { "Prefer": "return=minimal" },
        body: { last_seen: nowIso, duration_mins: mins, status: "ONLINE" }
      }).catch(() => {});
    }

    function stampTimeOut(useKeepalive = true) {
      if (!state.accessSessionId) return;
      const nowIso = new Date().toISOString();
      const mins = round2((Date.now() - state.accessTimeInMs) / 60000);
      const headers = { "apikey": SUPABASE_KEY, "Content-Type": "application/json", "Prefer": "return=minimal" };
      if (SUPABASE_KEY.startsWith("eyJ")) headers["Authorization"] = "Bearer " + SUPABASE_KEY;
      try {
        fetch(`${SUPABASE_URL}/rest/v1/site_access_logs?id=eq.${encodeURIComponent(state.accessSessionId)}`, {
          method: "PATCH",
          keepalive: useKeepalive,
          headers,
          body: JSON.stringify({ last_seen: nowIso, time_out: nowIso, duration_mins: mins, status: "OFFLINE" })
        }).catch(() => {});
      } catch (_) {}
    }

    function handleSignOut() {
      stampTimeOut(false);
      if (state.heartbeatTimer) { clearInterval(state.heartbeatTimer); state.heartbeatTimer = null; }
      if (state.monitorPollTimer) { clearInterval(state.monitorPollTimer); state.monitorPollTimer = null; }
      state.accessSessionId = "";
      state.activeUser = null;
      try {
        localStorage.removeItem(SESSION_STORAGE_KEY);
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
        sessionStorage.removeItem(CACHE_PIN_VERIFY_KEY);
      } catch (_) {}

      $("btnOpenMonitor").classList.add("hidden");
      $("branchCheckinSection").classList.add("hidden");
      $("btnOpenPostNotice").classList.add("hidden");
      $("btnManageLinks").classList.add("hidden");
      $("btnSignOut").classList.add("hidden");
      $("userLabel").textContent = "Sign In...";
      $("inStaffPin").value = "";
      showPinError("");
      $("monitorModal").classList.add("hidden");
      $("pinGateModal").classList.remove("hidden");
      setTimeout(() => $("inStaffPin")?.focus(), 100);
      toast("Signed out & Time-Out stamped.");
    }

    // =========================================================================
    // FAST STALE-WHILE-REVALIDATE CACHE & DATA FETCHERS
    // =========================================================================
    function hydrateFromSessionCache() {
      try {
        const snapRaw = sessionStorage.getItem(CACHE_HOME_SNAP_KEY);
        if (snapRaw) {
          const snap = JSON.parse(snapRaw);
          if (Array.isArray(snap.branches) && snap.branches.length) state.branches = snap.branches;
          if (Array.isArray(snap.salesRows)) state.salesRows = snap.salesRows;
          if (Array.isArray(snap.allTransfers)) {
            state.allTransfers = snap.allTransfers;
            state.transfersRows = snap.allTransfers.filter(t => String(t.status || "").toUpperCase() === "COMPLETED");
          }
          if (Array.isArray(snap.defectiveRows)) state.defectiveRows = snap.defectiveRows;
          if (Array.isArray(snap.announcements) && snap.announcements.length) {
            state.hasNoticesTable = true;
            state.announcements = snap.announcements;
          }
          if (Array.isArray(snap.portalLinks) && snap.portalLinks.length) {
            state.portalLinks = snap.portalLinks;
          }
        }

        const logRaw = sessionStorage.getItem(CACHE_LOGISTICS_KEY);
        if (logRaw) {
          const logCache = JSON.parse(logRaw);
          if (Array.isArray(logCache.poRows) || Array.isArray(logCache.delivRows)) {
            state.poRows = logCache.poRows || [];
            state.delivRows = logCache.delivRows || [];
            rebuildStockIndex();
            $("stockSyncText").textContent = `${fmtInt(state.inStockImeis.length)} Serials • ${fmtInt(state.skuStockList.length)} SKUs`;
          }
        }

        renderHeroPulseKpis();
        renderAnnouncements();
        renderAppLaunchers();
        renderSopLinks();
        renderNotificationCenter();
      } catch (_) {}
    }

    function persistHomeSessionCache() {
      try {
        sessionStorage.setItem(CACHE_HOME_SNAP_KEY, JSON.stringify({
          ts: Date.now(),
          branches: state.branches,
          salesRows: state.salesRows,
          allTransfers: state.allTransfers,
          defectiveRows: state.defectiveRows,
          announcements: state.announcements,
          portalLinks: state.portalLinks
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

    async function loadSalesAndInventoryAdjustments() {
      try {
        await window.jctYearReady;
        const DSR_TABLE = window.JCT_DSR_TABLE || window.JCT_DSR_FALLBACK || "dsr";
        const rows = await sbFetchAllPages(DSR_TABLE + "?select=sale_date,month,branch,brand,model,grouped_model,qty,tender_amount,imei,imei_key,si,fl,track_mode,doc_type,status&status=neq.VOIDED&order=sale_date.asc,created_at_ms.asc", 50);
        state.salesRows = rows.map(r => {
          const qty = r.qty !== null && r.qty !== undefined && r.qty !== "" ? Number(r.qty) : 1;
          const track = String(r.track_mode || "").toUpperCase();
          const docType = String(r.doc_type || "SALES INVOICE").toUpperCase();
          const status = String(r.status || "ACTIVE").toUpperCase();
          const isSplit = track === "SPLIT_PAYMENT" || qty === 0;
          const brand = String(r.brand || "").toUpperCase();
          const model = String(r.model || "").toUpperCase();
          const imeiKey = r.imei_key || normalizeImeiKey(r.imei);
          const isReturn = docType === "SALES RETURN" || qty < 0;
          return {
            date: String(r.sale_date || "").trim(),
            month: String(r.month || "").trim(),
            branch: String(r.branch || "").trim().toUpperCase(),
            brand,
            model,
            groupedModel: String(r.grouped_model || model).trim().toUpperCase(),
            qty: Number.isFinite(qty) ? qty : 0,
            net: Number(r.tender_amount) || 0,
            si: String(r.si || "").trim().toUpperCase(),
            fl: String(r.fl || "UNASSIGNED").trim().toUpperCase(),
            docType,
            status,
            imeiKey,
            isReturn,
            isSerialized: Boolean(!isSplit && imeiKey && Math.abs(qty) === 1),
            isPhysical: Boolean(!isSplit && docType !== "COLLECTION / AR" && status !== "CONVERTED" && qty !== 0 && !CARE_PLUS_RE.test(brand + " " + model))
          };
        });
      } catch (_) {}

      try {
        state.allTransfers = await sbFetchAllPages("stock_transfers?select=*&order=transfer_date.asc,created_at_ms.asc", 20);
        state.transfersRows = state.allTransfers.filter(t => String(t.status || "").toUpperCase() === "COMPLETED");
      } catch (_) {
        state.allTransfers = [];
        state.transfersRows = [];
      }

      try {
        state.defectiveRows = await sbFetchAllPages("defective_units?select=*&status=neq.RESOLVED&order=reported_date.desc", 10);
      } catch (_) {
        state.defectiveRows = [];
      }

      renderNotificationCenter();
    }

    async function loadAnnouncements() {
      try {
        const { data } = await sbFetch("pos_announcements?select=*&is_active=eq.true&order=created_at.desc&limit=30");
        if (Array.isArray(data)) {
          state.hasNoticesTable = true;
          state.announcements = data;
          return;
        }
      } catch (_) {
        state.hasNoticesTable = false;
      }
      if (!state.announcements.length) {
        state.announcements = [{
          id: 0,
          title: "JCT Inventory & Sales Control — 5-Module Portal Ready",
          message: "All 5 core modules are live: Overview, Inventory, Purchase Order, POS (Reservation-first workflow), and System Control.",
          priority: "INFO",
          target_branch: "ALL",
          posted_by: "SYSTEM",
          attachment_url: "",
          attachment_name: "",
          attachment_type: "",
          created_at: new Date().toISOString()
        }];
      }
    }

    async function loadPortalLinks() {
      let savedMap = Object.create(null);
      try { const raw = localStorage.getItem(LOCAL_LINKS_FALLBACK_KEY); if (raw) savedMap = Object.assign(Object.create(null), JSON.parse(raw) || {}); } catch (_) {}

      let dbRows = [];
      try {
        const { data } = await sbFetch("pos_portal_links?select=*&is_active=eq.true&order=sort_order.asc,id.asc");
        if (Array.isArray(data)) {
          state.hasLinksTable = true;
          dbRows = data;
        }
      } catch (_) {
        state.hasLinksTable = false;
      }

      const dbAppMap = new Map(dbRows.filter(r => r.category === "APP").map(r => [r.slug, r]));
      const fiveModules = DEFAULT_FIVE_MODULES.map(def => {
        const fromDb = dbAppMap.get(def.slug);
        if (fromDb) {
          const dbUrl = String(fromDb.url || "").trim();
          return { ...fromDb, url: dbUrl || BUILTIN_MODULE_URLS[def.slug] || def.url };
        }
        return { ...def, url: savedMap[def.slug] || def.url };
      });

      const sopRows = dbRows.filter(r => r.category === "SOP");
      const sops = sopRows.length
        ? sopRows
        : DEFAULT_SOP_LINKS.map(s => ({ ...s, url: savedMap[s.slug] !== undefined ? savedMap[s.slug] : s.url }));

      state.portalLinks = [...fiveModules, ...sops];
    }

    async function loadStandaloneLogistics(forceSheetRefresh = false) {
      if (!state.stockIndexBuilt) $("stockSyncText").textContent = "Syncing PO & DR Stock...";
      let sheetPo = [], sheetDeliv = [], itemMasterRows = [];
      try {
        const apiUrl = forceSheetRefresh ? `${LOGISTICS_API_URL}?refresh=1` : LOGISTICS_API_URL;
        const res = await fetch(apiUrl, { method: "GET", redirect: "follow" });
        if (res.ok) {
          const json = await res.json();
          sheetPo = Array.isArray(json?.poRows) ? json.poRows : [];
          sheetDeliv = Array.isArray(json?.delivRows) ? json.delivRows : [];
          itemMasterRows = Array.isArray(json?.itemMasterRows) ? json.itemMasterRows : [];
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

      try {
        sessionStorage.setItem(CACHE_LOGISTICS_KEY, JSON.stringify({
          ts: Date.now(),
          poRows: state.poRows,
          delivRows: state.delivRows,
          itemMasterRows
        }));
      } catch (_) {}

      rebuildStockIndex();
      $("stockSyncText").textContent = `${fmtInt(state.inStockImeis.length)} Serials • ${fmtInt(state.skuStockList.length)} SKUs Ready`;
    }

    function rebuildStockIndex() {
      const branchNames = state.branches.map(b => b.name);
      const deductSales = state.deductSalesInStockCheck;
      const imeiToDr = Object.create(null);
      const soldImeis = new Set();
      const defectiveImeis = new Set();

      if (deductSales) {
        state.salesRows.forEach(s => {
          if (!s.isSerialized || !s.imeiKey) return;
          if (s.isReturn) soldImeis.delete(s.imeiKey);
          else soldImeis.add(s.imeiKey);
        });
      }
      state.defectiveRows.forEach(d => {
        const k = d.imei_key || normalizeImeiKey(d.imei);
        if (k) defectiveImeis.add(k);
      });

      const imeiCurrentBranch = Object.create(null);
      const inTransitImeis = new Set();
      state.allTransfers.forEach(t => {
        const k = t.imei_key || normalizeImeiKey(t.imei);
        const st = String(t.status || "").toUpperCase();
        if (!k) return;
        if (st === "COMPLETED" && t.to_branch) {
          imeiCurrentBranch[k] = String(t.to_branch).trim().toUpperCase();
          inTransitImeis.delete(k);
        } else if (st === "IN_TRANSIT") {
          inTransitImeis.add(k);
        }
      });

      const skuMap = Object.create(null);
      const ensureSku = (code, grouped, supplier) => {
        if (!skuMap[code]) {
          const byBranch = Object.create(null);
          branchNames.forEach(b => { byBranch[b] = { deliv: 0, sold: 0, poBal: 0 }; });
          skuMap[code] = {
            code, grouped: grouped || code, supplier: supplier || "SAMSUNG",
            deliv: 0, sold: 0, poBal: 0,
            byBranch
          };
        }
        return skuMap[code];
      };

      state.poRows.forEach(r => {
        if (!Array.isArray(r) || !r[0]) return;
        const br = String(r[2] || "").trim().toUpperCase();
        const code = String(r[4] || r[6] || "").trim().toUpperCase();
        const grouped = String(r[6] || code).trim().toUpperCase();
        const bal = Number(r[15]) || 0;
        if (!code || bal <= 0) return;
        const s = ensureSku(code, grouped, "SAMSUNG");
        s.poBal += bal;
        if (!s.byBranch[br]) s.byBranch[br] = { deliv: 0, sold: 0, poBal: 0 };
        s.byBranch[br].poBal += bal;
      });

      const seenDrImeis = new Set();
      const inStockImeis = [];
      let nearSixMo = 0;
      let overSixMo = 0;
      const lockedBranch = getLockedUserBranch(state.activeUser);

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
        const supplier = String(r[3] || r[2] || "SAMSUNG").trim().toUpperCase();
        const drDate = String(r[0] || "");
        const br = (imeiKey && imeiCurrentBranch[imeiKey]) ? imeiCurrentBranch[imeiKey] : origBr;

        if (imeiKey && itemType === "SERIALIZED") {
          if (seenDrImeis.has(imeiKey)) return;
          seenDrImeis.add(imeiKey);
          imeiToDr[imeiKey] = { code, grouped, supplier };
          if (!soldImeis.has(imeiKey) && !defectiveImeis.has(imeiKey) && !inTransitImeis.has(imeiKey)) {
            const ageDays = computeDaysAgo(drDate);
            inStockImeis.push({ branch: br, imei, imeiKey, code, grouped, supplier, drDate, drNo: String(r[5] || ""), ageDays });
            if (!lockedBranch || br === lockedBranch) {
              if (ageDays >= 180) overSixMo++;
              else if (ageDays >= 150) nearSixMo++;
            }
          }
        }

        if (!code) return;
        const s = ensureSku(code, grouped, supplier);
        s.deliv += qty;
        if (!s.byBranch[origBr]) s.byBranch[origBr] = { deliv: 0, sold: 0, poBal: 0 };
        s.byBranch[origBr].deliv += qty;
      });

      state.allTransfers.forEach(t => {
        const st = String(t.status || "").toUpperCase();
        if (st !== "COMPLETED" && st !== "IN_TRANSIT") return;
        const k = t.imei_key || normalizeImeiKey(t.imei);
        const code = (k && imeiToDr[k]) ? imeiToDr[k].code : String(t.exact_item_code || "").trim().toUpperCase();
        const fromB = String(t.from_branch || "").trim().toUpperCase();
        const toB = String(t.to_branch || "").trim().toUpperCase();
        const qty = Number(t.qty) || 1;
        if (!code || !fromB || !toB || qty <= 0) return;
        const s = ensureSku(code, t.grouped_model || code, "TRANSFER");
        if (!s.byBranch[fromB]) s.byBranch[fromB] = { deliv: 0, sold: 0, poBal: 0 };
        if (!s.byBranch[toB]) s.byBranch[toB] = { deliv: 0, sold: 0, poBal: 0 };
        s.byBranch[fromB].deliv -= qty;
        if (st === "COMPLETED") s.byBranch[toB].deliv += qty;
      });

      if (deductSales) {
        state.salesRows.forEach(s => {
          if (!s.isPhysical) return;
          let code = s.model, grouped = s.groupedModel || s.model, supplier = s.brand;
          if (s.imeiKey && imeiToDr[s.imeiKey]) {
            code = imeiToDr[s.imeiKey].code;
            grouped = imeiToDr[s.imeiKey].grouped;
            supplier = imeiToDr[s.imeiKey].supplier;
          }
          if (!code) return;
          const entry = ensureSku(code, grouped, supplier);
          entry.sold += s.qty;
          if (!entry.byBranch[s.branch]) entry.byBranch[s.branch] = { deliv: 0, sold: 0, poBal: 0 };
          entry.byBranch[s.branch].sold += s.qty;
        });
      }

      state.defectiveRows.forEach(d => {
        const k = d.imei_key || normalizeImeiKey(d.imei);
        const code = (k && imeiToDr[k]) ? imeiToDr[k].code : String(d.exact_item_code || "").trim().toUpperCase();
        const br = String(d.branch || "").trim().toUpperCase();
        const qty = Number(d.qty) || 1;
        if (!code || !br) return;
        const entry = ensureSku(code, d.grouped_model || code, "DEFECTIVE");
        entry.sold += qty;
        if (!entry.byBranch[br]) entry.byBranch[br] = { deliv: 0, sold: 0, poBal: 0 };
        entry.byBranch[br].sold += qty;
      });

      state.nearSixMonthCount = nearSixMo;
      state.overSixMonthCount = overSixMo;
      const fifoPill = $("fifoAlertPill");
      if (fifoPill) {
        const totalAgingAlert = nearSixMo + overSixMo;
        if (totalAgingAlert > 0) {
          $("fifoAlertText").textContent = `${fmtInt(totalAgingAlert)} FIFO Priority (${fmtInt(nearSixMo)} Near 6-Mo • ${fmtInt(overSixMo)} >6-Mo)`;
          fifoPill.classList.remove("hidden");
        } else {
          fifoPill.classList.add("hidden");
        }
      }

      state.skuStockList = Object.values(skuMap).map(s => {
        const branchSoh = Object.create(null);
        let totalSellable = 0;
        branchNames.forEach(b => {
          const c = s.byBranch[b] || { deliv: 0, sold: 0, poBal: 0 };
          const bSoh = c.deliv - c.sold;
          branchSoh[b] = bSoh;
          totalSellable += bSoh;
        });
        return { ...s, soh: totalSellable, branchSoh, blob: `${s.code} ${s.grouped} ${s.supplier}`.toLowerCase() };
      }).sort((a, b) => b.soh - a.soh);

      state.inStockImeis = inStockImeis;
      state.stockIndexBuilt = true;
      renderHeroPulseKpis();
      renderAppLaunchers();
      renderQuickStockResults();
    }

    async function refreshEverything(forceRefresh = false) {
      if (state.isRefreshing) return;
      state.isRefreshing = true;
      $("refreshSpinIcon")?.classList.add("spin");
      if ($("liveSyncLabel")) $("liveSyncLabel").textContent = "Syncing...";
      try {
        await Promise.all([
          loadBranches(),
          loadSalesAndInventoryAdjustments(),
          loadAnnouncements(),
          loadPortalLinks(),
          loadStandaloneLogistics(forceRefresh),
	  window.JCTPinReset ? window.JCTPinReset.loadPendingForAdmin(state.activeUser) : Promise.resolve()
        ]);
        if (isAdminOrBoss(state.activeUser)) await loadMonitorAndCheckinBoard(true);

        persistHomeSessionCache();
        renderHeroPulseKpis();
        renderAnnouncements();
        renderAppLaunchers();
        renderSopLinks();
        renderQuickStockResults();
        renderNotificationCenter();

        const hhmm = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        if ($("liveSyncLabel")) $("liveSyncLabel").textContent = `Live • ${hhmm}`;
        if (forceRefresh) toast("Command Center synced live!");
      } catch (err) {
        if ($("liveSyncLabel")) $("liveSyncLabel").textContent = "Sync Warning";
        if (forceRefresh) toast("Refresh error: " + (err?.message || "Network error"));
      } finally {
        state.isRefreshing = false;
        $("refreshSpinIcon")?.classList.remove("spin");
      }
    }

    // =========================================================================
    // PERMANENT NOTIFICATION CENTER & POP-UP TRANSFER INSPECTION MODAL
    // =========================================================================
    function buildUserNotifications() {
      if (!state.activeUser) return [];
      const myName = String(state.activeUser.name || "").trim().toUpperCase();
      const locked = getLockedUserBranch(state.activeUser);
      const isAdmin = isAdminOnly(state.activeUser);
      const canApprove = hasTreePermission(state.activeUser, "inv_approve_transfer");
      const canReceive = hasTreePermission(state.activeUser, "inv_receive_transfer");
      const list = [];

      [...state.allTransfers].reverse().forEach(t => {
        const st = String(t.status || "").toUpperCase();
        const ref = String(t.txn_ref || t.id || "").toUpperCase();
        const fromB = String(t.from_branch || "").toUpperCase();
        const toB = String(t.to_branch || "").toUpperCase();
        const reqBy = String(t.requested_by || t.created_by || "STAFF").toUpperCase();
        const code = String(t.exact_item_code || "").toUpperCase();
        const qty = Number(t.qty) || 1;

        if (st === "PENDING_APPROVAL") {
          if (isAdmin || canApprove) {
            list.push({
              nid: `tr_appr_${t.id}`,
              category: "APPROVAL",
              transferId: t.id,
              badge: "⏳ APPROVAL NEEDED",
              badgeCls: "bg-amber-500 text-slate-950",
              cardCls: "bg-amber-50/90 border-amber-300 hover:border-amber-500",
              title: `${ref} • ${qty}x ${code} (${fromB} → ${toB})`,
              sub: `Requested by ${reqBy} on ${t.transfer_date || "—"} • Click to inspect & Approve/Reject`
            });
          }
        } else if (st === "IN_TRANSIT") {
          const isDestReceiver = canReceive && (!locked || locked === toB);
          if (isDestReceiver) {
            list.push({
              nid: `tr_rcv_${t.id}`,
              category: "IN_TRANSIT",
              transferId: t.id,
              badge: "🚚 IN TRANSIT",
              badgeCls: "bg-indigo-600 text-white",
              cardCls: "bg-indigo-50/80 border-indigo-300 hover:border-indigo-500",
              title: `Incoming to ${toB}: ${qty}x ${code} (from ${fromB})`,
              sub: `Ref: ${ref} • Approved by ${t.approved_by || "APPROVER"} • Click to Confirm Receipt`
            });
          }
        } else if (st === "REJECTED" && (isAdmin || reqBy === myName || (locked && locked === fromB))) {
          list.push({
            nid: `tr_rej_${t.id}`,
            category: "UPDATES",
            transferId: t.id,
            badge: "❌ REJECTED",
            badgeCls: "bg-rose-600 text-white",
            cardCls: "bg-rose-50/80 border-rose-200 hover:border-rose-400",
            title: `${ref} • ${qty}x ${code} (${fromB} → ${toB})`,
            sub: `Rejected by ${t.approved_by || "APPROVER"}: ${t.reject_reason || "See details"}`
          });
        }
      });
	
	// PIN Reset Request notifications — Admin ONLY (from pin_reset_requests RPC)
      if (isAdmin && window.JCTPinReset) {
        list.push(...window.JCTPinReset.buildNotificationCards(state.activeUser));
      }

      state.notificationsList = list;
      return list;

          }

    function renderNotificationCenter() {
      const notifs = buildUserNotifications();
      const apprCount = notifs.filter(n => n.category === "APPROVAL").length;
      const transitCount = notifs.filter(n => n.category === "IN_TRANSIT").length;
      const updCount = notifs.filter(n => n.category === "UPDATES").length;
      const pinResetCount = notifs.filter(n => n.category === "PIN_RESET").length;

      const headerBadge = $("notifBadgeCount");
      if (headerBadge) {
        if (notifs.length > 0) {
          headerBadge.textContent = String(notifs.length);
          headerBadge.classList.remove("hidden");
        } else {
          headerBadge.classList.add("hidden");
        }
      }

      if ($("notifPanelBadge")) {
        $("notifPanelBadge").textContent = `${notifs.length} active`;
        $("notifPanelBadge").className = notifs.length > 0
          ? "px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-rose-600 text-white"
          : "px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600";
      }

      if ($("nCountAll")) $("nCountAll").textContent = String(notifs.length);
      if ($("nCountApproval")) $("nCountApproval").textContent = String(apprCount);
      if ($("nCountTransit")) $("nCountTransit").textContent = String(transitCount);
      if ($("nCountUpdates")) $("nCountUpdates").textContent = String(updCount);
      if ($("nCountPinReset")) $("nCountPinReset").textContent = String(pinResetCount);

      const isAdmin = isAdminOnly(state.activeUser);
      const pinResetTab = $("notifFilterTabs")?.querySelector(".pin-reset-tab");
      if (pinResetTab) {
        pinResetTab.classList.toggle("hidden", !isAdmin || pinResetCount === 0);
      }

      if (state.notifTabFilter === "PIN_RESET" && (!isAdmin || pinResetCount === 0)) {
        state.notifTabFilter = "ALL";
      }

      document.querySelectorAll(".notif-tab-btn").forEach(btn => {
        const on = btn.dataset.nfilter === state.notifTabFilter;
        const isHidden = btn.classList.contains("hidden");
        btn.className = "notif-tab-btn px-2.5 py-1 rounded-lg cursor-pointer " + (on
          ? "bg-slate-900 text-white font-extrabold"
          : "text-slate-600 hover:bg-white font-bold") + (btn.dataset.nfilter === "PIN_RESET" ? " pin-reset-tab" : "") + (isHidden ? " hidden" : "");
      });

      const visible = state.notifTabFilter === "ALL"
        ? notifs
        : notifs.filter(n => n.category === state.notifTabFilter);

      const grid = $("notifListGrid");
      if (!grid) return;

      if (!visible.length) {
        grid.innerHTML = `<div class="col-span-full rounded-xl bg-slate-50 border border-dashed border-slate-300 p-4 text-center text-xs text-slate-400 italic">
          ✅ All caught up! No pending notifications in this view.
        </div>`;
        return;
      }
grid.innerHTML = visible.map(n => `
        <button type="button" data-trid="${esc(n.transferId || "")}" data-pinreqid="${esc(n.pinRequestId || "")}" data-category="${esc(n.category)}" class="notif-card text-left rounded-xl border p-3.5 transition shadow-2xs flex flex-col justify-between gap-2 cursor-pointer ${n.cardCls}">
          <div class="space-y-1">
            <div class="flex items-center justify-between gap-1.5">
              <span class="px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase ${n.badgeCls}">${esc(n.badge)}</span>
              <span class="text-[10px] font-extrabold text-slate-600">Inspect &rarr;</span>
            </div>
            <div class="text-xs font-extrabold text-slate-900 truncate">${esc(n.title)}</div>
            <div class="text-[11px] text-slate-600 line-clamp-2">${esc(n.sub)}</div>
          </div>
        </button>`).join("");

      grid.querySelectorAll(".notif-card").forEach(btn => {
        btn.addEventListener("click", () => {
          const cat = btn.dataset.category;
          if (cat === "PIN_RESET") {
            window.JCTPinReset?.openInspectModal(btn.dataset.pinreqid, state.activeUser);
            return;
          }
          openTransferInspectModal(btn.dataset.trid);
        });
      });
       }

    function openTransferInspectModal(trId) {
      const t = state.allTransfers.find(x => String(x.id) === String(trId));
      if (!t) { toast("Transfer record not found."); return; }
      state.activeInspectTransferId = t.id;

      const st = String(t.status || "").toUpperCase();
      const ref = String(t.txn_ref || t.id).toUpperCase();
      const fromB = String(t.from_branch || "").toUpperCase();
      const toB = String(t.to_branch || "").toUpperCase();
      const locked = getLockedUserBranch(state.activeUser);
      const isAdmin = isAdminOnly(state.activeUser);
      const canApprove = hasTreePermission(state.activeUser, "inv_approve_transfer");
      const canReceive = hasTreePermission(state.activeUser, "inv_receive_transfer");

      $("inspTrRefBadge").textContent = ref;
      $("inspRoute").textContent = `${fromB} → ${toB}`;
      $("inspDate").textContent = t.transfer_date || "—";
      $("inspRequester").textContent = t.requested_by || t.created_by || "STAFF";
      $("inspApprover").textContent = t.approver_name || "All Authorized Approvers";
      $("inspQty").textContent = `${fmtInt(t.qty || 1)} unit(s)`;
      $("inspCode").textContent = String(t.exact_item_code || "").toUpperCase();
      $("inspGrouped").textContent = String(t.grouped_model || t.exact_item_code || "").toUpperCase();
      $("inspImei").textContent = t.imei ? `IMEI / Serial: ${String(t.imei).toUpperCase()}` : "Track Type: Non-Serialized Bulk";

      if (t.notes) {
        $("inspNotes").textContent = t.notes;
        $("inspNotesBox").classList.remove("hidden");
      } else {
        $("inspNotesBox").classList.add("hidden");
      }

      const statusBadgeMap = {
        PENDING_APPROVAL: `<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900 border border-amber-300">⏳ PENDING APPROVAL</span>`,
        IN_TRANSIT:       `<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-indigo-600 text-white">🚚 IN TRANSIT</span>`,
        COMPLETED:        `<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200">✅ RECEIVED / AVAILABLE</span>`,
        REJECTED:         `<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-rose-100 text-rose-800 border border-rose-200">❌ REJECTED</span>`
      };
      $("inspStatusBadge").innerHTML = statusBadgeMap[st] || statusBadgeMap.PENDING_APPROVAL;

      const canApproveHere = isAdmin || canApprove;
      const canConfirmReceiptHere = canReceive && (!locked || locked === toB);

      const rejectBox = $("inspRejectReasonBox");
      const footer = $("inspActionFooter");
      $("inInspRejectReason").value = "";

      if (st === "PENDING_APPROVAL" && canApproveHere) {
        rejectBox.classList.remove("hidden");
        footer.innerHTML = `
          <button id="btnInspCancel" type="button" class="px-3.5 py-2 rounded-xl bg-slate-200 text-xs font-semibold cursor-pointer">Close</button>
          <button id="btnInspReject" type="button" class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-extrabold cursor-pointer">❌ Reject</button>
          <button id="btnInspApprove" type="button" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold cursor-pointer">✅ Approve (Mark In Transit)</button>
        `;
        $("btnInspCancel").addEventListener("click", () => $("transferInspectModal").classList.add("hidden"));
        $("btnInspReject").addEventListener("click", () => rejectTransferFromHome(t.id));
        $("btnInspApprove").addEventListener("click", () => approveTransferFromHome(t.id));
      } else if (st === "IN_TRANSIT" && canConfirmReceiptHere) {
        rejectBox.classList.add("hidden");
        footer.innerHTML = `
          <button id="btnInspCancel" type="button" class="px-3.5 py-2 rounded-xl bg-slate-200 text-xs font-semibold cursor-pointer">Close</button>
          <button id="btnInspReceive" type="button" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold cursor-pointer">📥 Confirm Physical Receipt</button>
        `;
        $("btnInspCancel").addEventListener("click", () => $("transferInspectModal").classList.add("hidden"));
        $("btnInspReceive").addEventListener("click", () => confirmReceiveTransferFromHome(t.id));
      } else {
        rejectBox.classList.add("hidden");
        footer.innerHTML = `<button id="btnInspCancel" type="button" class="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold cursor-pointer">Close</button>`;
        $("btnInspCancel").addEventListener("click", () => $("transferInspectModal").classList.add("hidden"));
      }

      $("transferInspectModal").classList.remove("hidden");
      refreshIcons();
    }

    async function approveTransferFromHome(trId) {
      const approver = state.activeUser?.name || "APPROVER";
      const btn = $("btnInspApprove");
      if (btn) { btn.disabled = true; btn.textContent = "Approving..."; }
      try {
        await sbFetch(`stock_transfers?id=eq.${encodeURIComponent(trId)}`, {
          method: "PATCH",
          headers: { "Prefer": "return=minimal" },
          body: { status: "IN_TRANSIT", approved_by: approver, approved_at_ms: Date.now() }
        });
        $("transferInspectModal").classList.add("hidden");
        await refreshEverything(false);
        toast("🚚 Approved! Stock deducted from source branch & marked IN TRANSIT.");
      } catch (err) {
        toast("Approval failed: " + (err.message || "SQL Error"));
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "✅ Approve (Mark In Transit)"; }
      }
    }

    async function rejectTransferFromHome(trId) {
      const approver = state.activeUser?.name || "APPROVER";
      const reason = $("inInspRejectReason")?.value.trim() || "Rejected by approver";
      const btn = $("btnInspReject");
      if (btn) { btn.disabled = true; btn.textContent = "Rejecting..."; }
      try {
        await sbFetch(`stock_transfers?id=eq.${encodeURIComponent(trId)}`, {
          method: "PATCH",
          headers: { "Prefer": "return=minimal" },
          body: { status: "REJECTED", approved_by: approver, approved_at_ms: Date.now(), reject_reason: reason }
        });
        $("transferInspectModal").classList.add("hidden");
        await refreshEverything(false);
        toast("❌ Stock transfer request rejected.");
      } catch (err) {
        toast("Reject failed: " + (err.message || "SQL Error"));
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "❌ Reject"; }
      }
    }

    async function confirmReceiveTransferFromHome(trId) {
      const receiver = state.activeUser?.name || "RECEIVER";
      const btn = $("btnInspReceive");
      if (btn) { btn.disabled = true; btn.textContent = "Confirming..."; }
      try {
        await sbFetch(`stock_transfers?id=eq.${encodeURIComponent(trId)}`, {
          method: "PATCH",
          headers: { "Prefer": "return=minimal" },
          body: { status: "COMPLETED", received_by: receiver, received_at_ms: Date.now() }
        });
        $("transferInspectModal").classList.add("hidden");
        await refreshEverything(false);
        toast("✅ Transfer physically received! Unit added to branch SOH & marked AVAILABLE.");
      } catch (err) {
        toast("Confirm receipt failed: " + (err.message || "SQL Error"));
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "📥 Confirm Physical Receipt"; }
      }
    }

    // =========================================================================
    // UI RENDERERS (HERO PULSE, 5 MODULES, BULLETINS, SOP LINKS, STOCK CHECK)
    // =========================================================================
    function renderHeroPulseKpis() {
      const today = getManilaTodayStr();
      const thisMonthPrefix = today.slice(0, 7);
      const lockedBranch = getLockedUserBranch(state.activeUser);

      let todayNet = 0, todayUnits = 0, mtdNet = 0;
      const todaySis = new Set();
      const flMap = Object.create(null);

      state.salesRows.forEach(r => {
        if (lockedBranch && r.branch !== lockedBranch) return;
        if (r.date.startsWith(thisMonthPrefix)) mtdNet = round2(mtdNet + r.net);
        if (r.date === today) {
          todayNet = round2(todayNet + r.net);
          if (r.status !== "CONVERTED") todayUnits += r.qty;
          if (r.si) todaySis.add(`${r.branch}||${r.si}`);
          if (r.fl && r.fl !== "UNASSIGNED" && r.net > 0) {
            const f = flMap[r.fl] || (flMap[r.fl] = { fl: r.fl, branch: r.branch, net: 0, units: 0 });
            f.net = round2(f.net + r.net);
            if (r.status !== "CONVERTED") f.units += r.qty;
          }
        }
      });

      state.todayReceiptsCount = todaySis.size;

      let sohTotal = 0, poBalTotal = 0;
      state.skuStockList.forEach(s => {
        if (lockedBranch) {
          const cell = s.byBranch[lockedBranch] || { deliv: 0, sold: 0, poBal: 0 };
          sohTotal += (cell.deliv - cell.sold);
          poBalTotal += cell.poBal;
        } else {
          sohTotal += s.soh;
          poBalTotal += s.poBal;
        }
      });

      $("kpiSalesLabel").textContent = lockedBranch ? `${lockedBranch} Sales Today` : "Today's Net Sales (All 8)";
      $("kpiTodaySales").textContent = fmtPhp(todayNet);
      $("kpiTodaySalesSub").textContent = `${fmtInt(todaySis.size)} receipt${todaySis.size === 1 ? "" : "s"} encoded today`;
      $("kpiTodayUnits").textContent = fmtInt(todayUnits);
      $("kpiMonthSalesSub").textContent = `Month-to-Date: ${fmtCompactPhp(mtdNet)}`;
      $("kpiSohLabel").textContent = lockedBranch ? `${lockedBranch} Stock (SOH)` : "Total Stock on Hand (All 8)";
      $("kpiSohUnits").textContent = fmtInt(sohTotal);
      $("kpiSohSub").textContent = state.stockIndexBuilt
        ? (lockedBranch ? "Your store's sellable stock" : `Across ${state.branches.length} branches`)
        : "Loading delivery catalog...";
      $("kpiPoLabel").textContent = lockedBranch ? `${lockedBranch} Incoming PO` : "Incoming Open PO (All 8)";
      $("kpiPoBal").textContent = fmtInt(poBalTotal);

      const topFl = Object.values(flMap).sort((a, b) => b.net - a.net)[0];
      if (topFl) {
        $("topPerformerMain").textContent = `${topFl.fl} (${topFl.branch})`;
        $("topPerformerSub").textContent = `${fmtPhp(topFl.net)} • ${fmtInt(topFl.units)} unit${topFl.units === 1 ? "" : "s"} sold today`;
      } else {
        $("topPerformerMain").textContent = lockedBranch ? `No ${lockedBranch} sales yet today` : "No POS sales yet today";
        $("topPerformerSub").textContent = "Encode your first transaction in 4. POS to light up the board!";
      }
    }

    function renderAppLaunchers() {
      const apps = state.portalLinks.filter(l =>
        String(l.category || "").toUpperCase() === "APP" &&
        hasMinRole(state.activeUser, l.min_role) &&
        hasModuleAccess(state.activeUser, l.slug, MODULE_TREE_PREFIXES)
      );
      $("roleAccessNote").textContent = `Showing ${apps.length} module${apps.length === 1 ? "" : "s"} for role: ${getUserRole(state.activeUser)}`;

      const agingTotal = state.nearSixMonthCount + state.overSixMonthCount;
      const palette = {
        app_overview:    { grad: "from-indigo-600 to-blue-600",   badge: `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">Analytics &amp; FL</span>` },
        app_inventory:   { grad: "from-teal-600 to-emerald-600",  badge: agingTotal > 0 ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900 border border-amber-300">⏳ ${fmtInt(agingTotal)} FIFO Alert</span>` : `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-50 text-teal-700 border border-teal-200">SOH • P.Count</span>` },
        app_po:          { grad: "from-amber-500 to-orange-600",  badge: `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">PO &amp; DR</span>` },
        app_pos:         { grad: "from-emerald-600 to-teal-600",  badge: `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">${fmtInt(state.todayReceiptsCount)} today</span>` },
        app_sys_control: { grad: "from-slate-800 to-slate-950",   badge: `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-300">SQL Tables</span>` }
      };

      $("appLauncherGrid").innerHTML = apps.length ? apps.map(app => {
        const pal = palette[app.slug] || { grad: "from-teal-600 to-indigo-600", badge: "" };
        const href = String(app.url || "").trim();
        const hasUrl = isValidHref(href);
        const external = isExternalHref(href);

        if (hasUrl) {
          return `<a href="${esc(href)}" target="${external ? "_blank" : "_self"}" ${external ? 'rel="noopener noreferrer"' : ""} class="group bg-white rounded-2xl border border-slate-200 hover:border-teal-400 hover:shadow-md p-4 flex flex-col justify-between gap-3 transition">
            <div class="space-y-2.5">
              <div class="flex items-start justify-between gap-2">
                <div class="w-10 h-10 rounded-xl bg-gradient-to-br ${pal.grad} flex items-center justify-center shadow-sm group-hover:scale-105 transition shrink-0">
                  <i data-lucide="${esc(app.icon || "external-link")}" class="w-5 h-5 text-white"></i>
                </div>
                ${pal.badge}
              </div>
              <div>
                <h3 class="text-sm font-extrabold text-slate-900 group-hover:text-teal-700 transition">${esc(app.title)}</h3>
                <p class="text-[11px] text-slate-500 mt-1 leading-relaxed">${esc(app.subtitle)}</p>
              </div>
            </div>
            <div class="pt-2 border-t border-slate-100 flex items-center justify-between text-xs font-extrabold text-teal-700">
              <span>Launch Module</span>
              <i data-lucide="${external ? "external-link" : "arrow-right"}" class="w-4 h-4 group-hover:translate-x-1 transition"></i>
            </div>
          </a>`;
        }

        return `<button type="button" class="unlinked-app-btn text-left bg-white rounded-2xl border border-dashed border-slate-300 hover:border-indigo-400 p-4 flex flex-col justify-between gap-3 transition cursor-pointer">
          <div class="space-y-2.5">
            <div class="flex items-start justify-between gap-2">
              <div class="w-10 h-10 rounded-xl bg-gradient-to-br ${pal.grad} opacity-80 flex items-center justify-center">
                <i data-lucide="${esc(app.icon || "external-link")}" class="w-5 h-5 text-white"></i>
              </div>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">Set URL</span>
            </div>
            <div>
              <h3 class="text-sm font-extrabold text-slate-900">${esc(app.title)}</h3>
              <p class="text-[11px] text-slate-500 mt-1 leading-relaxed">${esc(app.subtitle)}</p>
            </div>
          </div>
          <div class="pt-2 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-indigo-600">
            <span>${isAdminOnly(state.activeUser) ? "Click to configure URL" : "Ask Admin to link URL"}</span>
            <i data-lucide="settings" class="w-3.5 h-3.5"></i>
          </div>
        </button>`;
      }).join("") : `<div class="col-span-full rounded-2xl bg-white border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">No modules assigned to your account in the Access Control Tree. Contact Admin.</div>`;

      $("appLauncherGrid").querySelectorAll(".unlinked-app-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          if (isAdminOnly(state.activeUser)) openManageLinksModal();
          else toast("Module URL not linked yet.");
        });
      });

      refreshIcons();
    }

    // =========================================================================
    // EDITABLE STORE BULLETINS + PDF & IMAGE ATTACHMENT HANDLERS
    // =========================================================================
    function isAttachmentImage(url, type) {
      const t = String(type || "").toUpperCase();
      if (t === "IMAGE") return true;
      if (t === "PDF") return false;
      return /\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(String(url || ""));
    }

    function openImageLightbox(url, title) {
      if (!url) return;
      $("lightboxImg").src = url;
      $("lightboxTitle").textContent = title || "Promo Attachment";
      $("lightboxDownloadLink").href = url;
      $("attachmentLightboxModal").classList.remove("hidden");
    }

    function renderAnnouncements() {
      const locked = getLockedUserBranch(state.activeUser);
      const canManage = isAdminOrBoss(state.activeUser) && state.hasNoticesTable;
      // Exclude internal PIN Reset Requests from public Store Bulletin board
      const visible = state.announcements.filter(a => {
        if (isPinResetAnnouncement(a)) return false;
        const tb = String(a.target_branch || "ALL").toUpperCase();
        return !locked || tb === "ALL" || tb === locked;
      });

      $("noticesSub").textContent = state.hasNoticesTable
        ? `${visible.length} active bulletin${visible.length === 1 ? "" : "s"} • Live from Supabase`
        : "Store bulletins ready";

      if (!visible.length) {
        $("noticesList").innerHTML = `<div class="col-span-full rounded-xl bg-slate-50 border border-dashed border-slate-300 p-4 text-center text-xs text-slate-400 italic">No active announcements right now.</div>`;
        return;
      }

      $("noticesList").innerHTML = visible.map(n => {
        const p = String(n.priority || "INFO").toUpperCase();
        const styleMap = {
          URGENT: { wrap: "bg-rose-50/80 border-rose-200", pill: "bg-rose-600 text-white", title: "text-rose-950" },
          PROMO:  { wrap: "bg-emerald-50/75 border-emerald-200", pill: "bg-emerald-600 text-white", title: "text-emerald-950" },
          INFO:   { wrap: "bg-indigo-50/60 border-indigo-200", pill: "bg-indigo-600 text-white", title: "text-indigo-950" }
        };
        const st = styleMap[p] || styleMap.INFO;
        const brTag = n.target_branch && n.target_branch !== "ALL"
          ? `<span class="px-1.5 py-0.5 rounded bg-white/80 text-slate-700 border border-slate-200 text-[9px] font-bold">${esc(n.target_branch)}</span>`
          : `<span class="px-1.5 py-0.5 rounded bg-white/80 text-slate-600 border border-slate-200 text-[9px] font-bold">ALL BRANCHES</span>`;

        const attUrl = String(n.attachment_url || "").trim();
        const attName = String(n.attachment_name || "Attachment").trim();
        let attachmentHtml = "";
        if (attUrl) {
          if (isAttachmentImage(attUrl, n.attachment_type)) {
            attachmentHtml = `<div class="pt-1.5">
              <button type="button" data-lburl="${esc(attUrl)}" data-lbtitle="${esc(n.title)}" class="lb-open-btn group relative block w-full overflow-hidden rounded-xl border border-slate-200 bg-white cursor-pointer">
                <img src="${esc(attUrl)}" alt="${esc(attName)}" loading="lazy" class="w-full max-h-48 object-cover group-hover:scale-[1.02] transition" />
                <span class="absolute bottom-2 right-2 px-2.5 py-1 rounded-lg bg-slate-900/80 text-white text-[10px] font-bold">🔍 Click to Zoom</span>
              </button>
            </div>`;
          } else {
            attachmentHtml = `<div class="pt-1.5">
              <a href="${esc(attUrl)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-800 border border-indigo-200 text-xs font-extrabold shadow-2xs transition">
                <span>📄</span>
                <span class="truncate max-w-[240px]">${esc(attName)}</span>
                <span class="text-[10px] text-indigo-500 uppercase">Open PDF &nearr;</span>
              </a>
            </div>`;
          }
        }

        const adminBtns = (canManage && n.id)
          ? `<div class="flex items-center gap-1 shrink-0">
              <button type="button" data-editid="${esc(n.id)}" class="edit-notice-btn px-2 py-0.5 rounded-lg bg-white/90 hover:bg-indigo-100 text-indigo-700 border border-slate-200 text-[10px] font-bold cursor-pointer">✏️ Edit</button>
              <button type="button" data-archid="${esc(n.id)}" class="arch-notice-btn px-2 py-0.5 rounded-lg bg-white/90 hover:bg-rose-100 text-slate-500 hover:text-rose-700 border border-slate-200 text-[10px] font-bold cursor-pointer">Archive</button>
            </div>`
          : "";

        return `<div class="rounded-xl border p-3.5 space-y-1.5 flex flex-col justify-between ${st.wrap}">
          <div class="space-y-1.5">
            <div class="flex items-start justify-between gap-2">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase ${st.pill}">${esc(p)}</span>
                ${brTag}
                <span class="text-[10px] text-slate-500">${esc(formatManilaDate(n.created_at))}</span>
              </div>
              ${adminBtns}
            </div>
            <h3 class="text-xs sm:text-sm font-extrabold ${st.title}">${esc(n.title)}</h3>
            <p class="text-xs text-slate-700 leading-relaxed whitespace-pre-line">${esc(n.message)}</p>
            ${attachmentHtml}
          </div>
          <div class="text-[10px] text-slate-500 pt-1">Posted by <strong>${esc(n.posted_by || "ADMIN")}</strong></div>
        </div>`;
      }).join("");

      $("noticesList").querySelectorAll(".lb-open-btn").forEach(btn => {
        btn.addEventListener("click", () => openImageLightbox(btn.dataset.lburl, btn.dataset.lbtitle));
      });
      $("noticesList").querySelectorAll(".edit-notice-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          const item = state.announcements.find(a => String(a.id) === String(btn.dataset.editid));
          if (item) openNoticeModal(item);
        });
      });
      $("noticesList").querySelectorAll(".arch-notice-btn").forEach(btn => {
        btn.addEventListener("click", () => archiveAnnouncement(btn.dataset.archid));
      });
    }

    function renderNoticeAttachmentPreview() {
      const box = $("noticeAttachmentPreview");
      const clearBtn = $("btnClearNoticeFile");
      const pickLbl = $("btnPickNoticeFileLabel");

      if (state.selectedNoticeFile) {
        const f = state.selectedNoticeFile;
        const isImg = f.type.startsWith("image/");
        pickLbl.textContent = "Change File";
        clearBtn.classList.remove("hidden");
        box.classList.remove("hidden");
        box.innerHTML = `<div class="flex items-center gap-2 bg-white rounded-lg border border-indigo-200 px-2.5 py-1.5 text-xs">
          <span>${isImg ? "🖼️" : "📄"}</span>
          <span class="font-bold text-slate-800 truncate flex-1">${esc(f.name)}</span>
          <span class="text-[10px] text-slate-400">${(f.size / 1024).toFixed(0)} KB</span>
        </div>`;
        return;
      }

      if (state.existingNoticeAttachment && !state.removeExistingAttachment) {
        const ex = state.existingNoticeAttachment;
        pickLbl.textContent = "Replace Attachment";
        clearBtn.classList.remove("hidden");
        box.classList.remove("hidden");
        box.innerHTML = `<div class="flex items-center gap-2 bg-white rounded-lg border border-emerald-200 px-2.5 py-1.5 text-xs">
          <span>${ex.type === "IMAGE" ? "🖼️" : "📄"}</span>
          <span class="font-bold text-emerald-800 truncate flex-1">Current: ${esc(ex.name || "Attached File")}</span>
          <a href="${esc(ex.url)}" target="_blank" rel="noopener noreferrer" class="text-[10px] font-bold text-indigo-600 hover:underline">View</a>
        </div>`;
        return;
      }

      pickLbl.textContent = "Choose PDF or Image";
      clearBtn.classList.add("hidden");
      box.classList.add("hidden");
      box.innerHTML = "";
    }

    function openNoticeModal(noticeObj = null) {
      if (!isAdminOrBoss(state.activeUser)) return;
      $("inNoticeBranch").innerHTML = `<option value="ALL">All Branches</option>` +
        state.branches.map(b => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join("");

      state.selectedNoticeFile = null;
      state.removeExistingAttachment = false;
      if ($("inNoticeAttachment")) $("inNoticeAttachment").value = "";

      if (noticeObj) {
        state.editingNoticeId = noticeObj.id;
        $("noticeModalTitle").textContent = "Edit Store Bulletin / Promo";
        $("btnSubmitNotice").textContent = "Save Changes";
        $("inNoticeTitle").value = noticeObj.title || "";
        $("inNoticePriority").value = noticeObj.priority || "PROMO";
        $("inNoticeBranch").value = noticeObj.target_branch || "ALL";
        $("inNoticeMsg").value = noticeObj.message || "";
        state.existingNoticeAttachment = noticeObj.attachment_url
          ? { url: noticeObj.attachment_url, name: noticeObj.attachment_name || "Attachment", type: noticeObj.attachment_type || (isAttachmentImage(noticeObj.attachment_url, "") ? "IMAGE" : "PDF") }
          : null;
      } else {
        state.editingNoticeId = null;
        state.existingNoticeAttachment = null;
        $("noticeModalTitle").textContent = "Post Store Bulletin / Promo";
        $("btnSubmitNotice").textContent = "Publish Bulletin";
        $("inNoticeTitle").value = "";
        $("inNoticePriority").value = "PROMO";
        $("inNoticeBranch").value = "ALL";
        $("inNoticeMsg").value = "";
      }

      renderNoticeAttachmentPreview();
      $("postNoticeModal").classList.remove("hidden");
    }

    async function saveAnnouncement() {
      const title = $("inNoticeTitle").value.trim();
      const message = $("inNoticeMsg").value.trim();
      const priority = $("inNoticePriority").value;
      const target_branch = $("inNoticeBranch").value || "ALL";
      if (!title || !message) { toast("Please enter both a Headline and Message."); return; }

      const isEdit = Boolean(state.editingNoticeId);
      const btn = $("btnSubmitNotice");
      btn.disabled = true;
      btn.textContent = state.selectedNoticeFile ? "Uploading File..." : (isEdit ? "Saving..." : "Publishing...");

      try {
        let attachmentFields = {};
        if (state.selectedNoticeFile) {
          const uploaded = await uploadBulletinAttachmentToStorage(state.selectedNoticeFile);
          attachmentFields = {
            attachment_url: uploaded.url,
            attachment_name: uploaded.name,
            attachment_type: uploaded.type
          };
        } else if (state.removeExistingAttachment) {
          attachmentFields = {
            attachment_url: "",
            attachment_name: "",
            attachment_type: ""
          };
        }

        if (isEdit) {
          await sbFetch(`pos_announcements?id=eq.${encodeURIComponent(state.editingNoticeId)}`, {
            method: "PATCH",
            headers: { "Prefer": "return=minimal" },
            body: { title, message, priority, target_branch, ...attachmentFields }
          });
          toast("Bulletin updated!");
        } else {
          await sbFetch("pos_announcements", {
            method: "POST",
            headers: { "Prefer": "return=minimal" },
            body: [{
              title, message, priority, target_branch,
              posted_by: state.activeUser?.name || "ADMIN",
              is_active: true,
              ...attachmentFields
            }]
          });
          toast("Bulletin published live to all branches!");
        }

        $("postNoticeModal").classList.add("hidden");
        await loadAnnouncements();
        renderAnnouncements();
        persistHomeSessionCache();
      } catch (err) {
        toast("Save failed: " + (err.message || "SQL Error"));
      } finally {
        btn.disabled = false;
        btn.textContent = isEdit ? "Save Changes" : "Publish Bulletin";
      }
    }

    async function archiveAnnouncement(id) {
      if (!isAdminOrBoss(state.activeUser) || !id) return;
      try {
        await sbFetch(`pos_announcements?id=eq.${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "Prefer": "return=minimal" },
          body: { is_active: false }
        });
        state.announcements = state.announcements.filter(a => String(a.id) !== String(id));
        renderAnnouncements();
        renderNotificationCenter();
        persistHomeSessionCache();
        toast("Bulletin archived.");
      } catch (err) { toast("Archive failed: " + err.message); }
    }

    function renderSopLinks() {
      const sops = state.portalLinks.filter(l => String(l.category || "").toUpperCase() === "SOP" && hasMinRole(state.activeUser, l.min_role));
      $("sopLinksGrid").innerHTML = sops.map(s => {
        const href = String(s.url || "").trim();
        if (isValidHref(href)) {
          return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" class="group rounded-xl border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/40 p-3 flex items-start gap-3 transition">
            <div class="w-9 h-9 rounded-xl bg-slate-100 group-hover:bg-indigo-100 text-slate-600 group-hover:text-indigo-700 flex items-center justify-center shrink-0">
              <i data-lucide="${esc(s.icon || "file-text")}" class="w-4 h-4"></i>
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-xs font-extrabold text-slate-900 group-hover:text-indigo-700 truncate">${esc(s.title)}</div>
              <div class="text-[11px] text-slate-500 mt-0.5 line-clamp-2">${esc(s.subtitle)}</div>
            </div>
            <i data-lucide="external-link" class="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-600 shrink-0 mt-0.5"></i>
          </a>`;
        }
        return `<div class="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-3 flex items-start gap-3 opacity-80">
          <div class="w-9 h-9 rounded-xl bg-slate-200/70 text-slate-500 flex items-center justify-center shrink-0">
            <i data-lucide="${esc(s.icon || "file-text")}" class="w-4 h-4"></i>
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center justify-between gap-1">
              <span class="text-xs font-bold text-slate-700 truncate">${esc(s.title)}</span>
              <span class="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 shrink-0">Unlinked</span>
            </div>
            <div class="text-[11px] text-slate-400 mt-0.5">${esc(s.subtitle)}</div>
          </div>
        </div>`;
      }).join("");

      refreshIcons();
    }

    function renderQuickStockResults() {
      const q = state.quickStockQuery.trim().toLowerCase();
      $("btnClearQuickStock").classList.toggle("hidden", !q);
      const container = $("quickStockResults");

      if (!q) {
        container.innerHTML = `<div class="rounded-xl bg-slate-50 border border-slate-200 p-4 text-center text-xs text-slate-500">
          Start typing any <strong>Model / Item Code / Color / IMEI</strong> above to instantly see which of the ${state.branches.length} branches currently hold units.
        </div>`;
        return;
      }

      if (!state.stockIndexBuilt) {
        container.innerHTML = `<div class="rounded-xl bg-amber-50 border border-amber-200 p-4 text-center text-xs text-amber-800 font-semibold">Still loading 2026 Delivery &amp; PO catalog...</div>`;
        return;
      }

      const compactQ = q.replace(/[^a-z0-9]/g, "");
      const matchedImeis = compactQ.length >= 5
        ? state.inStockImeis.filter(it => it.imeiKey.includes(compactQ)).slice(0, 6)
        : [];
      const matchedSkus = state.skuStockList.filter(s => s.blob.includes(q)).slice(0, 12);

      const blocks = [];
      if (matchedImeis.length) {
        blocks.push(`<div class="rounded-xl border-2 border-emerald-300 bg-emerald-50/70 p-3 space-y-2">
          <div class="text-[10px] font-extrabold uppercase text-emerald-800">✅ Exact In-Stock Serial / IMEI Match (${matchedImeis.length})</div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            ${matchedImeis.map(it => {
              const fifoTag = it.ageDays >= 180
                ? `<span class="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9px] font-extrabold">⚠️ ${it.ageDays}d (&gt;6-Mo)</span>`
                : (it.ageDays >= 150
                  ? `<span class="px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[9px] font-extrabold">⏳ ${it.ageDays}d (FIFO Priority)</span>`
                  : `<span class="text-[10px] text-slate-500">${it.ageDays}d old</span>`);
              return `<div class="bg-white rounded-xl border border-emerald-200 p-2.5 flex items-center justify-between gap-2 text-xs">
                <div class="min-w-0">
                  <div class="font-mono font-extrabold text-slate-900 truncate">${esc(it.imei)}</div>
                  <div class="text-[11px] font-bold text-indigo-700 truncate">${esc(it.code)} • ${esc(it.grouped)}</div>
                  <div class="flex items-center gap-1.5 mt-0.5">
                    <span class="text-[10px] text-slate-500">DR# ${esc(it.drNo || "—")} (${esc(it.drDate)})</span>
                    ${fifoTag}
                  </div>
                </div>
                <span class="px-2.5 py-1 rounded-xl bg-teal-600 text-white text-[11px] font-extrabold shrink-0">${esc(it.branch)}</span>
              </div>`;
            }).join("")}
          </div>
        </div>`);
      }

      if (matchedSkus.length) {
        blocks.push(`<div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          ${matchedSkus.map(s => {
            const availBranches = state.branches
              .map(b => ({ label: b.shortLabel, name: b.name, qty: s.branchSoh[b.name] || 0 }))
              .filter(x => x.qty !== 0);
            const chipsHtml = availBranches.length
              ? availBranches.map(x => {
                  const cls = x.qty > 2
                    ? "bg-emerald-100 text-emerald-900 border-emerald-200"
                    : (x.qty >= 1 ? "bg-amber-100 text-amber-900 border-amber-200" : "bg-rose-100 text-rose-800 border-rose-200");
                  return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-extrabold ${cls}">${esc(x.label)}: ${fmtInt(x.qty)}</span>`;
                }).join("")
              : `<span class="text-[11px] text-slate-400 italic">0 units on hand across all branches</span>`;

            return `<div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2 hover:border-teal-300 transition">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <div class="font-mono font-extrabold text-xs text-indigo-700 truncate">${esc(s.code)}</div>
                  <div class="text-[11px] font-semibold text-slate-700 truncate">${esc(s.grouped)} • ${esc(s.supplier)}</div>
                </div>
                <div class="text-right shrink-0">
                  <span class="px-2 py-0.5 rounded-lg text-xs font-extrabold ${s.soh > 0 ? "bg-teal-600 text-white" : "bg-slate-200 text-slate-600"}">Total: ${fmtInt(s.soh)}</span>
                  ${s.poBal > 0 ? `<div class="text-[10px] font-bold text-amber-700 mt-0.5">+${fmtInt(s.poBal)} PO</div>` : ""}
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-200/80">${chipsHtml}</div>
            </div>`;
          }).join("")}
        </div>`);
      }

      container.innerHTML = blocks.length
        ? blocks.join("")
        : `<div class="rounded-xl bg-slate-50 border border-slate-200 p-4 text-center text-xs text-slate-400 italic">No matching SKUs or in-stock IMEIs found for "${esc(state.quickStockQuery)}".</div>`;
    }

    // =========================================================================
    // ADMIN / BOSS LIVE VIEWERS & ACCESS LOGSHEET MONITOR
    // =========================================================================
    function isSessionOnline(log) {
      if (!log || String(log.status || "").toUpperCase() !== "ONLINE") return false;
      const lastMs = Date.parse(log.last_seen || log.time_in || "");
      return !isNaN(lastMs) && (Date.now() - lastMs) <= 105000;
    }

    async function loadMonitorAndCheckinBoard(silent = false) {
      if (!isAdminOrBoss(state.activeUser)) return;
      if (!silent) $("logsSpinIcon")?.classList.add("spin");
      try {
        state.accessLogs = await sbFetchAllPages("site_access_logs?select=*&order=time_in.desc", 15);
        renderBranchCheckinBoard();
        renderMonitorModal();
      } catch (err) {
        if (!silent) toast("Could not load access logs: " + err.message);
      } finally {
        $("logsSpinIcon")?.classList.remove("spin");
      }
    }

    function renderBranchCheckinBoard() {
      if (!isAdminOrBoss(state.activeUser)) return;
      const today = getManilaTodayStr();
      const onlineTotal = state.accessLogs.filter(isSessionOnline).length;
      $("monitorBtnLabel").textContent = `${onlineTotal} Viewing Now • Logs`;

      let checkedInBranches = 0;
      const cards = state.branches.map(b => {
        const brLogsToday = state.accessLogs.filter(l => String(l.branch || "").toUpperCase() === b.name && formatManilaDate(l.time_in) === today);
        const onlineLogs = brLogsToday.filter(isSessionOnline);

        if (onlineLogs.length > 0) {
          checkedInBranches++;
          return `<div class="rounded-xl bg-emerald-500/20 border border-emerald-400/40 p-2.5 space-y-1">
            <div class="flex items-center justify-between gap-1">
              <span class="text-[11px] font-extrabold text-white truncate">${esc(b.shortLabel)}</span>
              <span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0"></span>
            </div>
            <div class="text-[10px] font-bold text-emerald-200 truncate">${esc(onlineLogs[0].viewer_name)}</div>
            <div class="text-[9px] text-emerald-300/90">${onlineLogs.length} online now</div>
          </div>`;
        }
        if (brLogsToday.length > 0) {
          checkedInBranches++;
          return `<div class="rounded-xl bg-amber-500/15 border border-amber-400/30 p-2.5 space-y-1">
            <div class="flex items-center justify-between gap-1">
              <span class="text-[11px] font-extrabold text-amber-100 truncate">${esc(b.shortLabel)}</span>
              <span class="w-2 h-2 rounded-full bg-amber-400 shrink-0"></span>
            </div>
            <div class="text-[10px] font-semibold text-amber-200 truncate">${esc(brLogsToday[0].viewer_name)}</div>
            <div class="text-[9px] text-amber-200/80">Last: ${esc(formatManilaTime(brLogsToday[0].last_seen || brLogsToday[0].time_in))}</div>
          </div>`;
        }
        return `<div class="rounded-xl bg-white/5 border border-white/10 p-2.5 space-y-1">
          <div class="flex items-center justify-between gap-1">
            <span class="text-[11px] font-bold text-slate-400 truncate">${esc(b.shortLabel)}</span>
            <span class="w-2 h-2 rounded-full bg-slate-600 shrink-0"></span>
          </div>
          <div class="text-[10px] text-slate-500">No check-in</div>
          <div class="text-[9px] text-slate-600">Today</div>
        </div>`;
      });

      $("checkinSummaryPill").textContent = `${checkedInBranches} / ${state.branches.length} branches active today`;
      $("branchCheckinGrid").innerHTML = cards.join("");
    }

    function getFilteredLogs() {
      const q = state.logFilterSearch.trim().toLowerCase();
      return state.accessLogs.filter(l => {
        const d = formatManilaDate(l.time_in);
        if (state.logFilterDate && d !== state.logFilterDate) return false;
        if (state.logFilterPage !== "ALL" && l.page_name !== state.logFilterPage) return false;
        if (q && !`${d} ${l.viewer_name} ${l.role} ${l.branch} ${l.page_name} ${l.device_type}`.toLowerCase().includes(q)) return false;
        return true;
      });
    }

    function renderMonitorModal() {
      const online = state.accessLogs.filter(isSessionOnline);
      $("liveViewersCount").textContent = `${online.length} online`;

      $("liveViewersList").innerHTML = online.length ? online.map(l => {
        const mins = Math.max(0, (Date.now() - Date.parse(l.time_in || "")) / 60000);
        return `<div class="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 flex items-start justify-between gap-2">
          <div class="min-w-0 space-y-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0"></span>
              <span class="text-xs font-extrabold text-slate-900 truncate">${esc(l.viewer_name)}</span>
              <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-indigo-100 text-indigo-800">${esc(l.role)}</span>
            </div>
            <div class="text-[11px] font-semibold text-slate-600">${esc(l.page_name)} • ${esc(l.branch)}</div>
            <div class="text-[10px] text-slate-500">In: ${esc(formatManilaTime(l.time_in))} • ${esc(l.device_type)}</div>
          </div>
          <span class="px-2 py-0.5 rounded-lg bg-white border border-emerald-200 text-[10px] font-extrabold text-emerald-700 shrink-0">${esc(formatDurationMins(mins))}</span>
        </div>`;
      }).join("") : `<div class="col-span-full rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs text-slate-400 italic">No active viewers online right now.</div>`;

      const filtered = getFilteredLogs();
      $("logsheetCountSub").textContent = `Showing ${Math.min(filtered.length, 300)} of ${fmtInt(filtered.length)} access records (Asia/Manila time)`;

      $("tAccessLogs").innerHTML = filtered.length ? filtered.slice(0, 300).map(l => {
        const live = isSessionOnline(l);
        let outHtml = "";
        let dur = Number(l.duration_mins) || 0;
        if (live) {
          outHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Viewing Now</span>`;
          dur = Math.max(0, (Date.now() - Date.parse(l.time_in || "")) / 60000);
        } else if (l.time_out) {
          outHtml = `<span class="font-mono text-slate-700">${esc(formatManilaTime(l.time_out))}</span>`;
        } else {
          outHtml = `<span class="font-mono text-slate-500">${esc(formatManilaTime(l.last_seen))} <span class="text-[9px] text-amber-700">(est.)</span></span>`;
        }
        return `<tr class="hover:bg-slate-50">
          <td class="p-2.5 font-mono text-slate-600">${esc(formatManilaDate(l.time_in))}</td>
          <td class="p-2.5 font-bold text-slate-900">${esc(l.viewer_name)}</td>
          <td class="p-2.5"><span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${(l.role === "ADMIN" || l.role === "BOSS") ? "bg-indigo-50 text-indigo-700" : "bg-slate-100 text-slate-600"}">${esc(l.role)}</span></td>
          <td class="p-2.5 font-semibold text-slate-700">${esc(l.branch)}</td>
          <td class="p-2.5 font-medium text-teal-800">${esc(l.page_name)}</td>
          <td class="p-2.5 text-slate-500">${esc(l.device_type)}</td>
          <td class="p-2.5 font-mono text-slate-700">${esc(formatManilaTime(l.time_in))}</td>
          <td class="p-2.5">${outHtml}</td>
          <td class="p-2.5 text-right font-bold text-slate-800">${esc(formatDurationMins(dur))}</td>
        </tr>`;
      }).join("") : `<tr><td colspan="9" class="p-6 text-center text-slate-400 italic">No access records match your filters.</td></tr>`;
    }

    function startAdminMonitorPolling() {
      if (state.monitorPollTimer) clearInterval(state.monitorPollTimer);
      state.monitorPollTimer = setInterval(() => {
        if (document.visibilityState === "visible" && isAdminOrBoss(state.activeUser)) loadMonitorAndCheckinBoard(true);
      }, 30000);
    }

    function exportLogsCsv() {
      if (!isAdminOrBoss(state.activeUser)) return;
      const rows = getFilteredLogs();
      if (!rows.length) { toast("No log rows to export."); return; }
      const csvCell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const headers = ["DATE_MANILA","VIEWER_NAME","ROLE","BRANCH","PAGE","DEVICE","TIME_IN","TIME_OUT","DURATION_MINS","STATUS"];
      const lines = [headers.join(",")];
      rows.forEach(l => {
        const live = isSessionOnline(l);
        const out = live ? "ONLINE NOW" : (l.time_out ? formatManilaTime(l.time_out) : formatManilaTime(l.last_seen) + " (est.)");
        lines.push([formatManilaDate(l.time_in), l.viewer_name, l.role, l.branch, l.page_name, l.device_type, formatManilaTime(l.time_in), out, round2(l.duration_mins), live ? "ONLINE" : "OFFLINE"].map(csvCell).join(","));
      });
      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `JCT_Access_Logsheet_${getManilaTodayStr()}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(`Exported ${fmtInt(rows.length)} access log rows!`);
    }

    function openManageLinksModal() {
      if (!isAdminOnly(state.activeUser)) return;
      $("linksEditorBody").innerHTML = state.portalLinks.map(l => `
        <div class="rounded-xl border border-slate-200 p-3 bg-slate-50/70 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded text-[9px] font-extrabold uppercase ${l.category === "APP" ? "bg-teal-100 text-teal-800" : "bg-indigo-100 text-indigo-800"}">${esc(l.category)}</span>
              <span class="text-xs font-extrabold text-slate-900">${esc(l.title)}</span>
            </div>
            <span class="text-[10px] font-bold text-slate-400">Min Role: ${esc(l.min_role)}</span>
          </div>
          <input type="text" data-linkslug="${esc(l.slug)}" value="${esc(l.url || "")}" placeholder="e.g. ./overview.html or https://drive.google.com/..." class="link-url-inp w-full bg-white border border-slate-300 rounded-xl px-3 py-1.5 text-xs font-mono focus:ring-2 focus:ring-indigo-500" />
        </div>`).join("");
      $("manageLinksModal").classList.remove("hidden");
    }

    async function saveAllPortalLinks() {
      if (!isAdminOnly(state.activeUser)) return;
      const inputs = [...$("linksEditorBody").querySelectorAll(".link-url-inp")];
      const btn = $("btnSaveAllLinks");
      btn.disabled = true; btn.textContent = "Saving...";
      const fallbackMap = {};
      try {
        for (const inp of inputs) {
          const slug = inp.dataset.linkslug;
          const url = inp.value.trim();
          fallbackMap[slug] = url;
          const localItem = state.portalLinks.find(x => x.slug === slug);
          if (localItem) localItem.url = url || BUILTIN_MODULE_URLS[slug] || "";
          if (state.hasLinksTable) {
            await sbFetch(`pos_portal_links?slug=eq.${encodeURIComponent(slug)}`, {
              method: "PATCH",
              headers: { "Prefer": "return=minimal" },
              body: { url }
            });
          }
        }
        try { localStorage.setItem(LOCAL_LINKS_FALLBACK_KEY, JSON.stringify(fallbackMap)); } catch (_) {}
        $("manageLinksModal").classList.add("hidden");
        renderAppLaunchers();
        renderSopLinks();
        persistHomeSessionCache();
        toast(state.hasLinksTable ? "Portal & SOP links saved to Supabase!" : "Links saved locally.");
      } catch (err) {
        toast("Save failed: " + err.message);
      } finally {
        btn.disabled = false; btn.textContent = "Save Links to Supabase";
      }
    }

    // =========================================================================
    // BOOTSTRAP
    // =========================================================================
    function initHomeApp() {
      if (window.__HOME_HUB_INIT__) return;
      window.__HOME_HUB_INIT__ = true;
      if (typeof refreshIcons !== "function" || typeof sbFetch !== "function") {
        const sub = document.getElementById("manilaClockSub");
        if (sub) sub.textContent = "Missing jct-shared.js — open via local server inside titanium-portal-2026";
        return;
      }
      refreshIcons();

      try {
        const params = new URLSearchParams(window.location.search || "");
        const next = params.get("next") || "";
        if (next && /^[a-z0-9_\-]+\.html$/i.test(next)) {
          state.pendingReturnTo = next;
          $("pinRedirectNotice")?.classList.remove("hidden");
        }
      } catch (_) {}

      updateManilaClock();
      setInterval(updateManilaClock, 30000);

      $("btnPinSubmit").addEventListener("click", handlePinSubmit);
      $("inStaffPin").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); handlePinSubmit(); } });

      // Forgot PIN / Reset Request (Standalone Modal Swap)
      $("btnForgotPin").addEventListener("click", () => {
        window.JCTPinReset?.openRequestModal(state.branches);
      });
      window.JCTPinReset?.wireEvents(() => state.activeUser, () => refreshEverything(false));
	window.JCTPinReset?.wireEvents(() => state.activeUser, () => refreshEverything(false));
      $("btnSignOut").addEventListener("click", handleSignOut);
      $("btnRefreshAll").addEventListener("click", () => refreshEverything(true));

      $("btnJumpNotifications").addEventListener("click", () => {
        $("notificationCenterSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });

      document.querySelectorAll(".notif-tab-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          state.notifTabFilter = btn.dataset.nfilter;
          renderNotificationCenter();
        });
      });

      $("btnCloseInspectModal").addEventListener("click", () => $("transferInspectModal").classList.add("hidden"));

      $("btnOpenMonitor").addEventListener("click", () => {
        if (!isAdminOrBoss(state.activeUser)) return;
        if (!state.logFilterDate) { state.logFilterDate = getManilaTodayStr(); $("fLogDate").value = state.logFilterDate; }
        $("monitorModal").classList.remove("hidden");
        loadMonitorAndCheckinBoard(false);
      });
      $("btnCloseMonitor").addEventListener("click", () => $("monitorModal").classList.add("hidden"));
      $("btnRefreshLogs").addEventListener("click", () => loadMonitorAndCheckinBoard(false));
      $("btnExportLogsCsv").addEventListener("click", exportLogsCsv);
      $("fLogDate").addEventListener("change", e => { state.logFilterDate = e.target.value; renderMonitorModal(); });
      $("btnClearLogDate").addEventListener("click", () => { state.logFilterDate = ""; $("fLogDate").value = ""; renderMonitorModal(); });
      $("fLogPage").addEventListener("change", e => { state.logFilterPage = e.target.value; renderMonitorModal(); });
      $("fLogSearch").addEventListener("input", debounce(e => { state.logFilterSearch = e.target.value; renderMonitorModal(); }, 160));

      $("btnOpenPostNotice").addEventListener("click", () => openNoticeModal(null));
      $("btnClosePostNotice").addEventListener("click", () => $("postNoticeModal").classList.add("hidden"));
      $("btnCancelPostNotice").addEventListener("click", () => $("postNoticeModal").classList.add("hidden"));
      $("btnPickNoticeFile").addEventListener("click", () => $("inNoticeAttachment").click());
      $("inNoticeAttachment").addEventListener("change", e => {
        const file = e.target.files?.[0];
        if (!file) return;
        state.selectedNoticeFile = file;
        state.removeExistingAttachment = false;
        renderNoticeAttachmentPreview();
      });
      $("btnClearNoticeFile").addEventListener("click", () => {
        state.selectedNoticeFile = null;
        if ($("inNoticeAttachment")) $("inNoticeAttachment").value = "";
        if (state.existingNoticeAttachment) state.removeExistingAttachment = true;
        renderNoticeAttachmentPreview();
      });
      $("btnSubmitNotice").addEventListener("click", saveAnnouncement);

      $("btnCloseLightbox").addEventListener("click", () => $("attachmentLightboxModal").classList.add("hidden"));
      $("attachmentLightboxModal").addEventListener("click", e => {
        if (e.target === $("attachmentLightboxModal")) $("attachmentLightboxModal").classList.add("hidden");
      });

      $("btnManageLinks").addEventListener("click", openManageLinksModal);
      $("btnCloseLinksModal").addEventListener("click", () => $("manageLinksModal").classList.add("hidden"));
      $("btnCancelLinks").addEventListener("click", () => $("manageLinksModal").classList.add("hidden"));
      $("btnSaveAllLinks").addEventListener("click", saveAllPortalLinks);

      $("inQuickStockSearch").addEventListener("input", debounce(e => { state.quickStockQuery = e.target.value; renderQuickStockResults(); }, 150));
      $("btnClearQuickStock").addEventListener("click", () => {
        state.quickStockQuery = ""; $("inQuickStockSearch").value = ""; renderQuickStockResults(); $("inQuickStockSearch").focus();
      });
      $("chkStockIncludeSales").addEventListener("change", e => {
        state.deductSalesInStockCheck = e.target.checked;
        rebuildStockIndex();
      });

      window.addEventListener("pagehide", () => stampTimeOut(true));
      window.addEventListener("beforeunload", () => stampTimeOut(true));
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && state.accessSessionId) sendHeartbeat();
      });

      hydrateFromSessionCache();
      refreshEverything(false);
      tryAutoRestoreSession();
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initHomeApp);
    else initHomeApp();
