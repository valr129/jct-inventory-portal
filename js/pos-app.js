    // =========================================================================
    // CONFIG — MODULE 4: POS (SPEED UPGRADE + SMART SALES RETURN & DEFECTIVE)
    // =========================================================================
    let SUPABASE_TABLE = window.JCT_DSR_TABLE || window.JCT_DSR_FALLBACK || "dsr";
    if (window.jctYearReady) window.jctYearReady.then(t => {
      SUPABASE_TABLE = t;
      const lbl = document.getElementById("posLedgerTable");
      if (lbl) lbl.textContent = t;
    }).catch(() => {});
    const CURRENT_PAGE_NAME = "POS Module";
    const CACHE_POS_SNAP_KEY = "JCT_CACHE_POS_SNAP_" + (window.JCT_YEAR || new Date().getFullYear());
    const CACHE_POS_CATALOG_KEY = "JCT_CACHE_POS_CATALOG_" + (window.JCT_YEAR || new Date().getFullYear());

    let MONTHS = monthLabels(window.JCT_YEAR || new Date().getFullYear());
    const FALLBACK_MOPS = [
      { name: "CASH", requiresDetails: false },
      { name: "CREDIT CARD", requiresDetails: true },
      { name: "DEBIT CARD", requiresDetails: true },
      { name: "GCASH", requiresDetails: true },
      { name: "MAYA", requiresDetails: true },
      { name: "QRPH", requiresDetails: true },
      { name: "HOME CREDIT", requiresDetails: true },
      { name: "SALMON / BILLEASE", requiresDetails: true },
      { name: "BANK TRANSFER", requiresDetails: true },
      { name: "CHECK / VOUCHER", requiresDetails: true }
    ];
    const FALLBACK_BRANCHES = ["SES MEGA","SES GC","AYALA","SES CALOOCAN","TMEI MEGA","TMEI GC","ONLINE","SPS SAN PEDRO"];
    const FALLBACK_BRANDS = ["SAMSUNG CLPHONES","SAMSUNG TABLETS","SAMSUNG WEARABLES","SAMSUNG ACCS","SAMSUNG CARE+","PRE-ORDER","MULTI-BRAND","FREEBIE / FOC"];
    const FALLBACK_BANKS = ["BDO","BPI","METROBANK","RCBC","UNIONBANK","EASTWEST","SECURITY BANK","PNB","CHINABANK","HSBC","HOME CREDIT","SALMON","BILLEASE","ATOME"];
    const FALLBACK_TERMS = ["STRAIGHT","3 MOS","6 MOS","9 MOS","12 MOS","18 MOS","24 MOS","36 MOS"];
    const MASTER_HEADERS = [
      "TXN_REF","DATE","MONTH","DOC_TYPE","STATUS","QTY","BRAND","MODEL","COLOR","IMEI","COST","BRANCH","SI","REF_SI",
      "TENDER AMOUNT","MOP","BANK","TERM","REF#","CARD_LAST4","DOWN_PAYMENT","TOTAL","SRP","PROMO","CUSTOMER","FL","NOTES"
    ];

    const state = {
      activeUser: null,
      accessSessionId: "",
      accessTimeInMs: 0,
      heartbeatTimer: null,
      isFetchingSql: false,
      cloudRows: [],
      imeiCatalog: {},
      skuCatalog: {},
      skuLookupList: [],
      eodSnapshot: null,
      mops: [...FALLBACK_MOPS],
      branches: [...FALLBACK_BRANCHES],
      brands: [...FALLBACK_BRANDS],
      banks: [...FALLBACK_BANKS],
      terms: [...FALLBACK_TERMS],
      localFls: new Set(),
      cloudFls: new Set(),
      knownFls: new Set(),
      currentTxnRef: "",
      lastSavedRef: "",
      lastSavedDocType: "",
      pulledReservation: null,
      matchedReturnSale: null,
      returnCandidateList: [],
      docType: "RESERVATION SLIP",
      trackMode: "SERIALIZED",
      isFreebieMode: false,
      lastNonFreebieSrp: 0,
      manualLineNetOverride: false,
      lastAutoGroupedFromModel: "",
      cartItems: [],
      payments: [],
      filterBranch: "ALL",
      filterYear: window.JCT_YEAR || new Date().getFullYear(),
      filterMonth: "ALL",
      filterDocType: "ALL",
      filterStatus: "ACTIVE",
      filterSearch: "",
      pendingVoidRow: null
    };

    function applyPosPermissions() {
      const docPermMap = {
        "RESERVATION SLIP": "pos_reservation",
        "COLLECTION / AR":  "pos_collection",
        "SALES INVOICE":    "pos_invoice",
        "SALES RETURN":     "pos_return"
      };
      let firstAllowedDoc = "";
      document.querySelectorAll(".doc-type-btn").forEach(btn => {
        const dt = btn.dataset.doctype;
        const allowed = hasPermission(state.activeUser, docPermMap[dt]);
        btn.classList.toggle("hidden", !allowed);
        if (allowed && !firstAllowedDoc) firstAllowedDoc = dt;
      });

      if (!firstAllowedDoc) {
        $("docTypeBar")?.classList.add("hidden");
        $("posFormWorkspace")?.classList.add("hidden");
        $("noPosAccessNotice")?.classList.remove("hidden");
      } else {
        $("docTypeBar")?.classList.remove("hidden");
        $("posFormWorkspace")?.classList.remove("hidden");
        $("noPosAccessNotice")?.classList.add("hidden");
        if (!hasPermission(state.activeUser, docPermMap[state.docType])) {
          setDocumentType(firstAllowedDoc);
        }
      }

      $("btnOpenEod")?.classList.toggle("hidden", !hasPermission(state.activeUser, "pos_eod"));
    }

    function setCloudBadge(mode, text) {
      const pill = $("cloudPill"), dot = $("cloudDot"), lbl = $("cloudStatusText");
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
    // UNIQUE REFERENCE NUMBER GENERATOR
    // =========================================================================
    function getBranchShortCode(branch) {
      const b = String(branch || "GEN").trim().toUpperCase();
      const map = { "SES MEGA":"MEGA", "SES GC":"GC", "AYALA":"AYALA", "SES CALOOCAN":"CAL", "TMEI MEGA":"TMEGA", "TMEI GC":"TGC", "ONLINE":"ONL", "SPS SAN PEDRO":"SPS" };
      return map[b] || b.replace(/[^A-Z0-9]/g, "").slice(0, 5) || "GEN";
    }

    function getDocTypePrefix(docType) {
      if (docType === "RESERVATION SLIP") return "RSV";
      if (docType === "COLLECTION / AR")  return "CR";
      if (docType === "SALES RETURN")     return "SR";
      if (docType === "EOD")              return "EOD";
      if (docType === "DEF")              return "DEF";
      return "SI";
    }

    function generateUniqueTxnRef(docType, branch, dateStr) {
      const prefix = getDocTypePrefix(docType);
      const brCode = getBranchShortCode(branch);
      const ymd = (dateStr && dateStr.length >= 10) ? dateStr : getManilaTodayStr();
      const dateCode = ymd.replace(/-/g, "").slice(2, 8);
      const existingRefs = new Set(state.cloudRows.map(r => r.txnRef).filter(Boolean));
      let candidate = "";
      for (let i = 0; i < 25; i++) {
        let rand4 = "";
        if (window.crypto && typeof window.crypto.getRandomValues === "function") {
          const buf = new Uint32Array(1);
          window.crypto.getRandomValues(buf);
          rand4 = String(1000 + (buf[0] % 9000));
        } else {
          rand4 = String(Math.floor(1000 + Math.random() * 9000));
        }
        candidate = `JCT-${prefix}-${brCode}-${dateCode}-${rand4}`;
        if (!existingRefs.has(candidate)) break;
      }
      if (existingRefs.has(candidate)) {
        // Exhausted random attempts — append timestamp for guaranteed uniqueness
        candidate = `JCT-${prefix}-${brCode}-${dateCode}-${Date.now().toString().slice(-6)}`;
      }
      return candidate;
    }

    function refreshCurrentTxnRef(autoFillDocInput = false) {
      const branch = getLockedUserBranch(state.activeUser) || ($("inBranch")?.value || state.branches[0] || "SES MEGA");
      const dateStr = $("inDate")?.value || getManilaTodayStr();
      const ref = generateUniqueTxnRef(state.docType, branch, dateStr);
      state.currentTxnRef = ref;
      if ($("txnRefDisplay")) $("txnRefDisplay").textContent = ref;
      if (autoFillDocInput && $("inSi")) $("inSi").value = ref.replace(/^JCT-/, "");
    }

    // SUPABASE CLIENT + SESSION GUARD (supabaseRestFetch wrapper uses shared sbFetch)
    // verifyPinSecurely kept locally (different return type - returns userObj | null | "OFFLINE_TRUST")
    async function supabaseRestFetch(path, options = {}) {
      return sbFetch(path, options);
    }

    async function verifyPinSecurely(pin) {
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
      if (locked) state.filterBranch = locked;
      applyPosPermissions();
    }

    async function initInheritedHomeSession() {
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
          verifyPinSecurely(saved.pin).then(verified => {
            if (verified && verified !== "OFFLINE_TRUST") applyVerifiedUserToUi(verified);
            else if (verified === null) handleSignOutToHome();
          }).catch(() => {});
          startAccessSession();
          return true;
        }

        const verified = await verifyPinSecurely(saved.pin);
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
        await supabaseRestFetch("site_access_logs", {
          method: "POST", headers: { "Prefer": "return=minimal" },
          body: [{
            id: state.accessSessionId, user_id: state.activeUser.id || null,
            viewer_name: state.activeUser.name, role: state.activeUser.role,
            branch: getLockedUserBranch(state.activeUser) || state.activeUser.branch || "ALL",
            page_name: CURRENT_PAGE_NAME, device_type: detectDeviceType(),
            time_in: nowIso, last_seen: nowIso, status: "ONLINE", duration_mins: 0
          }]
        });
      } catch (_) {}
      if (state.heartbeatTimer) clearInterval(state.heartbeatTimer);
      state.heartbeatTimer = setInterval(() => {
        if (document.visibilityState === "visible") sendAccessHeartbeat();
      }, 45000);
    }

    function sendAccessHeartbeat() {
      if (!state.accessSessionId) return;
      const nowIso = new Date().toISOString();
      const mins = round2((Date.now() - state.accessTimeInMs) / 60000);
      supabaseRestFetch(`site_access_logs?id=eq.${encodeURIComponent(state.accessSessionId)}`, {
        method: "PATCH", headers: { "Prefer": "return=minimal" },
        body: { last_seen: nowIso, duration_mins: mins, status: "ONLINE" }
      }).catch(() => {});
    }

    function stampAccessTimeOut(useKeepalive = true) {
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
    // 4. SALES RETURN LOOKUP & AUTO-DEFECTIVE ROUTING (ISSUE #3)
    // =========================================================================
    function isReasonDefective(reasonText) {
      return /defective/i.test(String(reasonText || ""));
    }

    function updateReturnDefectiveBadge() {
      const reason = $("inReturnReason")?.value || "";
      $("retDefectiveAutoBadge")?.classList.toggle("hidden", !isReasonDefective(reason));
    }

    function getTotalPaidForSaleRow(targetRow) {
      if (!targetRow) return 0;
      const si = String(targetRow.si || "").trim().toUpperCase();
      const br = String(targetRow.branch || "").trim().toUpperCase();
      const sameSiRows = state.cloudRows.filter(r =>
        r.status !== "VOIDED" &&
        r.docType === "SALES INVOICE" &&
        r.branch === br &&
        r.si === si
      );
      const itemLinesOnSi = sameSiRows.filter(r => r.trackMode !== "SPLIT_PAYMENT" && r.qty > 0);
      if (itemLinesOnSi.length === 1) {
        return round2(sameSiRows.reduce((s, r) => s + (Number(r.tenderAmount) || 0), 0));
      }
      return getLineNetContractPrice(targetRow);
    }

    function selectSoldRowForReturn(row) {
      if (!row) return;
      state.matchedReturnSale = row;
      const netPaid = getTotalPaidForSaleRow(row);

      if (!getLockedUserBranch(state.activeUser) && state.branches.includes(row.branch)) {
        $("inBranch").value = row.branch;
      }
      $("inCustomer").value = row.customer || "Walk-in";
      $("inRefSi").value = row.si || row.txnRef;
      if (row.fl && !$("inFl").value.trim()) $("inFl").value = row.fl;

      $("retOrigRefBadge").textContent = row.txnRef || row.si;
      $("retDetDate").textContent = row.date || "—";
      $("retDetBranch").textContent = row.branch || "—";
      $("retDetSi").textContent = row.si || "—";
      $("retDetCustomer").textContent = row.customer || "Walk-in";
      $("retDetFl").textContent = row.fl || "—";
      $("retDetMop").textContent = row.mop || "—";
      $("retDetModel").textContent = `${row.model}${row.groupedModel && row.groupedModel !== row.model ? ` (${row.groupedModel})` : ""}`;
      $("retDetImei").textContent = row.imei ? `IMEI / Serial: ${row.imei}` : "Non-Serialized Item";
      $("retDetPaidAmt").textContent = fmtPhp(netPaid);
      $("retDetQty").textContent = `Qty: ${fmtInt(Math.abs(row.qty) || 1)}`;

      $("retSoldDetailsBox").classList.remove("hidden");
      $("btnClearReturnLookup").classList.remove("hidden");

      state.payments = [createDefaultPayment(netPaid, row.mop || "CASH")];
      renderPaymentsList();
      refreshCurrentTxnRef(true);
      $("inReturnReason")?.focus();
    }

    function clearSalesReturnLookup() {
      state.matchedReturnSale = null;
      state.returnCandidateList = [];
      if ($("inRetLookupSi")) $("inRetLookupSi").value = "";
      if ($("inRetLookupImei")) $("inRetLookupImei").value = "";
      if ($("inReturnReason")) $("inReturnReason").value = "";
      $("retSoldDetailsBox")?.classList.add("hidden");
      $("retMultiItemPicker")?.classList.add("hidden");
      $("btnClearReturnLookup")?.classList.add("hidden");
      $("retDefectiveAutoBadge")?.classList.add("hidden");
      state.payments = [createDefaultPayment(0)];
      renderPaymentsList();
    }

    function lookupSoldTransactionForReturn() {
      const siQuery = $("inRetLookupSi").value.trim().toUpperCase();
      const imeiRaw = $("inRetLookupImei").value.trim().toUpperCase();
      const imeiKey = normalizeImeiKey(imeiRaw);

      if (!siQuery && !imeiKey) {
        toast("Enter the issued Sales Invoice # or scan the Serial / IMEI.");
        $("inRetLookupSi").focus();
        return false;
      }

      const effBr = getLockedUserBranch(state.activeUser);
      let candidates = [];

      if (imeiKey) {
        const imeiSales = state.cloudRows.filter(r =>
          r.status !== "VOIDED" &&
          r.docType === "SALES INVOICE" &&
          r.trackMode !== "SPLIT_PAYMENT" &&
          r.qty > 0 &&
          r.imeiKey === imeiKey
        );
        if (!imeiSales.length) {
          toast(`No Sales Invoice found for Serial / IMEI "${imeiRaw}".`);
          return false;
        }
        const latestSale = imeiSales[0];
        const alreadyReturned = state.cloudRows.some(r =>
          r.status !== "VOIDED" &&
          r.docType === "SALES RETURN" &&
          r.imeiKey === imeiKey &&
          r.createdAtMs > latestSale.createdAtMs
        );
        if (alreadyReturned) {
          toast(`⚠️ Serial / IMEI "${imeiRaw}" has already been returned!`);
          return false;
        }
        candidates = [latestSale];
      } else {
        const cleanSi = siQuery.replace(/^SI[-\s#]*/i, "");
        candidates = state.cloudRows.filter(r => {
          if (r.status === "VOIDED" || r.docType !== "SALES INVOICE") return false;
          if (r.trackMode === "SPLIT_PAYMENT" || r.qty <= 0) return false;
          if (effBr && r.branch !== effBr) return false;
          const rSiClean = r.si.replace(/^SI[-\s#]*/i, "");
          return r.si === siQuery || rSiClean === cleanSi || r.txnRef === siQuery;
        });

        if (!candidates.length) {
          toast(`No issued Sales Invoice found matching "${siQuery}".`);
          return false;
        }
      }

      state.returnCandidateList = candidates;
      if (candidates.length === 1) {
        $("retMultiItemPicker").classList.add("hidden");
        selectSoldRowForReturn(candidates[0]);
        toast(`✅ Loaded sold details for SI# ${candidates[0].si}!`);
      } else {
        $("retMultiItemList").innerHTML = candidates.map((c, idx) => `
          <button type="button" data-retidx="${idx}" class="ret-pick-item w-full p-2 rounded-lg border border-slate-200 hover:border-rose-400 hover:bg-rose-50/50 text-left flex items-center justify-between gap-2 cursor-pointer">
            <div class="min-w-0">
              <div class="font-mono font-extrabold text-indigo-700 truncate">${esc(c.model)}${c.imei ? ` • ${esc(c.imei)}` : ""}</div>
              <div class="text-[10px] text-slate-500">${esc(c.date)} • ${esc(c.branch)} • Cust: ${esc(c.customer || "Walk-in")}</div>
            </div>
            <span class="text-xs font-extrabold text-slate-900 shrink-0">${fmtPhp(getLineNetContractPrice(c))}</span>
          </button>`).join("");

        $("retMultiItemList").querySelectorAll(".ret-pick-item").forEach(btn => {
          btn.addEventListener("click", () => {
            const picked = state.returnCandidateList[Number(btn.dataset.retidx)];
            if (picked) {
              $("retMultiItemPicker").classList.add("hidden");
              selectSoldRowForReturn(picked);
            }
          });
        });
        $("retMultiItemPicker").classList.remove("hidden");
        selectSoldRowForReturn(candidates[0]);
        toast(`Found ${candidates.length} items on SI# ${candidates[0].si} — verify which item is being returned.`);
      }
      return true;
    }

    // =========================================================================
    // SERIALIZED IMEI TRACKING, FREEBIE MODE & BARCODE SCANNER HANDLERS
    // =========================================================================
    function findActiveSoldOrReservedImei(imeiKey) {
      if (!imeiKey) return null;
      const inCart = state.cartItems.find(it => it.imeiKey === imeiKey);
      if (inCart) {
        return {
          source: "IN CURRENT CART",
          branch: getLockedUserBranch(state.activeUser) || $("inBranch")?.value || "CURRENT",
          si: $("inSi")?.value || "CART",
          date: $("inDate")?.value || getManilaTodayStr()
        };
      }

      const ascRows = [...state.cloudRows].reverse();
      let activeLock = null;
      ascRows.forEach(r => {
        if (r.status === "VOIDED" || r.imeiKey !== imeiKey) return;
        if (r.docType === "SALES RETURN" || r.qty < 0) {
          activeLock = null;
        } else if (r.status === "ACTIVE" && (r.docType === "SALES INVOICE" || r.docType === "RESERVATION SLIP")) {
          activeLock = {
            source: r.docType === "RESERVATION SLIP" ? "RESERVED" : "ALREADY SOLD",
            branch: r.branch,
            si: r.txnRef || r.si,
            date: r.date
          };
        }
      });
      return activeLock;
    }

    function setFreebieMode(on) {
      const wasOn = state.isFreebieMode;
      state.isFreebieMode = on;
      const btn = $("btnToggleFreebie");
      const lbl = $("btnFreebieLabel");
      const strip = $("freebieNoticeStrip");
      const addLbl = $("btnAddToCartLabel");

      if (on) {
        if (!wasOn) {
          const curSrp = Number($("inSrp").value) || 0;
          if (curSrp > 0) state.lastNonFreebieSrp = curSrp;
        }
        btn.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-extrabold border bg-sky-600 hover:bg-sky-500 text-white border-sky-700 shadow-xs transition cursor-pointer";
        lbl.textContent = "FREEBIE ON (₱0.00)";
        strip.classList.remove("hidden");
        addLbl.textContent = "Add Freebie to Cart";
        $("inSrp").value = 0;
        $("inLineNet").value = "0.00";
        $("inLineNet").readOnly = true;
        $("inSrp").readOnly = true;
        if (state.brands.includes("FREEBIE / FOC")) $("inBrand").value = "FREEBIE / FOC";
        if (!$("inPromo").value.trim()) {
          $("inPromo").value = state.trackMode === "SERIALIZED" ? "FREEBIE (SERIALIZED)" : "FREEBIE (NON-SERIALIZED)";
        }
      } else {
        btn.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-bold border bg-slate-50 hover:bg-sky-50 text-slate-700 border-slate-300 transition cursor-pointer";
        lbl.textContent = "Mark as Freebie (₱0.00)";
        strip.classList.add("hidden");
        addLbl.textContent = "Add Item to Cart";
        $("inLineNet").readOnly = false;
        $("inSrp").readOnly = false;
        if (wasOn && state.lastNonFreebieSrp > 0 && Number($("inSrp").value) === 0) {
          $("inSrp").value = state.lastNonFreebieSrp;
          state.manualLineNetOverride = false;
        }
        if (/^FREEBIE \((SERIALIZED|NON-SERIALIZED)\)$/i.test($("inPromo").value.trim())) {
          $("inPromo").value = "";
        }
      }
      recalculateLineTotals();
    }

    function setTrackMode(mode) {
      state.trackMode = mode;
      document.querySelectorAll(".track-btn").forEach(btn => {
        const on = btn.dataset.track === mode;
        btn.className = "track-btn px-2 py-1.5 rounded-lg cursor-pointer " +
          (on ? "bg-emerald-600 text-white" : "text-slate-600 hover:bg-slate-200/60");
      });

      const isSer = mode === "SERIALIZED";
      $("imeiBox").classList.toggle("hidden", !isSer);
      $("inQty").readOnly = isSer;
      $("inQty").className = "w-full border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-extrabold text-right " +
        (isSer ? "bg-slate-100" : "bg-white");
      if (isSer) $("inQty").value = 1;
      if (!isSer) {
        $("inImei").value = "";
        $("btnClearImei")?.classList.add("hidden");
      }

      if (mode === "CARE_PLUS" && state.brands.includes("SAMSUNG CARE+")) {
        $("inBrand").value = "SAMSUNG CARE+";
      } else if (mode === "PRE_ORDER" && state.brands.includes("PRE-ORDER")) {
        $("inBrand").value = "PRE-ORDER";
      } else if (mode === "NON-SERIALIZED") {
        const target = state.isFreebieMode ? "FREEBIE / FOC" : "SAMSUNG ACCS";
        if (state.brands.includes(target)) $("inBrand").value = target;
      } else {
        const target = state.isFreebieMode ? "FREEBIE / FOC" : "SAMSUNG CLPHONES";
        if (state.brands.includes(target)) $("inBrand").value = target;
      }

      if (state.isFreebieMode && /^FREEBIE \((SERIALIZED|NON-SERIALIZED)\)$/i.test($("inPromo").value.trim())) {
        $("inPromo").value = isSer ? "FREEBIE (SERIALIZED)" : "FREEBIE (NON-SERIALIZED)";
      }
      recalculateLineTotals();
    }

    function handleImeiInput() {
      const raw = $("inImei").value.trim();
      $("btnClearImei")?.classList.toggle("hidden", !raw);
      const key = normalizeImeiKey(raw);
      const banner = $("imeiMatchBanner");
      if (!banner) return;

      if (!key) {
        banner.className = "mt-1.5 text-[11px] font-semibold text-slate-500";
        banner.textContent = `Scan or type IMEI/Serial to auto-fill from ${window.JCT_YEAR || new Date().getFullYear()} Delivery records.`;
        return;
      }

      const dup = findActiveSoldOrReservedImei(key);
      if (dup) {
        banner.className = "mt-1.5 px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] font-bold text-rose-700";
        banner.textContent = `🚫 ${dup.source} at ${dup.branch} (Ref/SI# ${dup.si || "—"} on ${dup.date})!`;
        return;
      }

      const match = state.imeiCatalog[key];
      if (match) {
        if (!state.isFreebieMode && match.brand && state.brands.includes(match.brand)) {
          $("inBrand").value = match.brand;
        }
        $("inModel").value = match.exactCode;
        $("inGroupedModel").value = match.grouped;
        state.lastAutoGroupedFromModel = match.grouped;
        $("inColor").value = match.color || "";
        $("inQty").value = 1;
        $("inCost").value = match.unitCost || 0;
        if (match.srp > 0) {
          state.lastNonFreebieSrp = match.srp;
          if (!state.isFreebieMode) $("inSrp").value = match.srp;
        }
        state.manualLineNetOverride = false;
        recalculateLineTotals();

        banner.className = "mt-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-800";
        banner.textContent = `✅ Matched ${window.JCT_YEAR || new Date().getFullYear()} DR#${match.drNo || "—"} (${match.branch}) → ${match.exactCode} • ${match.grouped}`;
      } else {
        banner.className = "mt-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-800";
        banner.textContent = `⚠️ UNMATCHED IMEI (Not in ${window.JCT_YEAR || new Date().getFullYear()} Delivery). Verify digits or pick Exact Item Code below.`;
      }
    }

    // =========================================================================
    // RESERVATION SLIP GROUPING & AUTO-PULL ENGINE
    // =========================================================================
    function getLineNetContractPrice(r) {
      const gross = Number(r.total) || round2((Number(r.srp) || 0) * (Number(r.qty) || 1));
      const deductions = round2(
        (Number(r.discount) || 0) +
        (Number(r.bankDiscount) || 0) +
        (Number(r.externalDscnt) || 0) +
        (Number(r.tituValue) || 0) +
        (Number(r.tituToken) || 0) +
        (Number(r.compasiaToken) || 0) +
        (Number(r.srPlus) || 0)
      );
      return Math.max(0, round2(gross - deductions));
    }

    function getActiveReservationGroups() {
      const effBr = getLockedUserBranch(state.activeUser);
      const rsvMap = {};

      state.cloudRows.forEach(r => {
        if (r.status !== "ACTIVE" || r.docType !== "RESERVATION SLIP") return;
        if (effBr && r.branch !== effBr) return;
        const key = r.txnRef || `${r.branch}||${r.si}`;
        if (!rsvMap[key]) {
          rsvMap[key] = {
            key,
            txnRef: r.txnRef || r.si,
            si: r.si,
            date: r.date,
            branch: r.branch,
            customer: r.customer || "Walk-in",
            fl: r.fl,
            rows: [],
            itemRows: [],
            contractTotal: 0,
            depositPaid: 0,
            collectionsPaid: 0
          };
        }
        rsvMap[key].rows.push(r);
        rsvMap[key].depositPaid = round2(rsvMap[key].depositPaid + (Number(r.tenderAmount) || 0));
        if (r.trackMode !== "SPLIT_PAYMENT" && r.qty > 0) {
          rsvMap[key].itemRows.push(r);
          rsvMap[key].contractTotal = round2(rsvMap[key].contractTotal + getLineNetContractPrice(r));
        }
      });

      Object.values(rsvMap).forEach(g => {
        const refMatchSet = new Set([g.txnRef, g.si].filter(Boolean));
        state.cloudRows.forEach(c => {
          if (c.status === "VOIDED" || c.docType !== "COLLECTION / AR") return;
          if (refMatchSet.has(c.refSi)) {
            g.collectionsPaid = round2(g.collectionsPaid + (Number(c.tenderAmount) || 0));
          }
        });
        g.priorPaid = round2(g.depositPaid + g.collectionsPaid);
        g.remBal = Math.max(0, round2(g.contractTotal - g.priorPaid));
      });

      return Object.values(rsvMap).sort((a, b) => (b.date > a.date ? 1 : -1));
    }

    function populateActiveReservationDropdown() {
      const groups = getActiveReservationGroups();
      if ($("openRsvCountPill")) $("openRsvCountPill").textContent = `${groups.length} active`;
      const sel = $("selActiveReservation");
      if (!sel) return;
      sel.innerHTML = `<option value="">-- Select an Active Reservation Slip (${groups.length}) --</option>` +
        groups.map(g => {
          const itemPreview = g.itemRows.map(x => x.model).slice(0, 2).join(", ");
          return `<option value="${esc(g.txnRef)}">${esc(g.txnRef)} • ${esc(g.customer)} • ${esc(itemPreview)} (Bal: ${fmtPhp(g.remBal)})</option>`;
        }).join("");
    }

    function pullReservationByRef(rawRef, targetDocType = "") {
      const cleanRef = String(rawRef || "").trim().toUpperCase();
      if (!cleanRef) { toast("Select or type a Reservation Ref # to pull."); return false; }

      if (targetDocType && state.docType !== targetDocType) {
        setDocumentType(targetDocType);
      }

      const groups = getActiveReservationGroups();
      const found = groups.find(g => g.txnRef === cleanRef || g.si === cleanRef);
      if (!found) {
        toast(`No active Reservation Slip found for "${cleanRef}" (may already be Converted or Voided).`);
        return false;
      }

      state.pulledReservation = found;

      if (!getLockedUserBranch(state.activeUser) && state.branches.includes(found.branch)) {
        $("inBranch").value = found.branch;
      }
      $("inCustomer").value = found.customer || "";
      if (found.fl) $("inFl").value = found.fl;
      $("inRefSi").value = found.txnRef;
      $("inPullRsvRef").value = found.txnRef;
      if ($("selActiveReservation")) $("selActiveReservation").value = found.txnRef;

      $("pulledRsvRefCode").textContent = found.txnRef;
      $("pulledContractAmt").textContent = fmtPhp(found.contractTotal);
      $("pulledPriorPaid").textContent = fmtPhp(found.priorPaid);
      $("pulledRemBal").textContent = fmtPhp(found.remBal);
      $("pulledRsvSummary").classList.remove("hidden");

      if (state.docType === "COLLECTION / AR") {
        const descItems = found.itemRows.map(x => `${x.model}${x.imei ? ` (${x.imei})` : ""}`).join(" + ");
        $("inArParticulars").value = `AR PAYMENT — ${descItems || found.txnRef}`;
        $("inArAmount").value = found.remBal.toFixed(2);
        $("inArNotes").value = `Reservation Ref: ${found.txnRef} | Net Contract: ${fmtPhp(found.contractTotal)} | Prior Paid: ${fmtPhp(found.priorPaid)}`;
        state.payments = [createDefaultPayment(found.remBal)];
        renderPaymentsList();
        toast(`✅ Pulled Reservation ${found.txnRef} into Collection / AR (Bal: ${fmtPhp(found.remBal)})!`);
      } else if (state.docType === "SALES INVOICE") {
        let remToAllocate = found.remBal;
        const paidItemIndices = found.itemRows
          .map((r, i) => ({ i, netPrice: getLineNetContractPrice(r), isFree: r.mop === "FREEBIE / 0 TENDER" || r.brand === "FREEBIE / FOC" }))
          .filter(x => !x.isFree && x.netPrice > 0);
        const lastPaidIdx = paidItemIndices.length ? paidItemIndices[paidItemIndices.length - 1].i : -1;

        state.cartItems = found.itemRows.map((r, idx) => {
          const netPrice = getLineNetContractPrice(r);
          const isFreebie = r.mop === "FREEBIE / 0 TENDER" || r.brand === "FREEBIE / FOC" || netPrice <= 0;
          let lineNetToday = 0;
          if (!isFreebie) {
            if (idx === lastPaidIdx) {
              lineNetToday = remToAllocate;
              remToAllocate = 0;
            } else {
              const share = Math.min(remToAllocate, netPrice);
              lineNetToday = share;
              remToAllocate = round2(remToAllocate - share);
            }
          }
          return {
            cid: `pulled_${Date.now()}_${idx}`,
            trackMode: r.trackMode || (r.imeiKey ? "SERIALIZED" : "NON-SERIALIZED"),
            isFreebie,
            brand: r.brand,
            model: r.model,
            groupedModel: r.groupedModel || r.model,
            color: r.color || "",
            imei: r.imei || "",
            imeiKey: r.imeiKey || "",
            qty: r.qty || 1,
            cost: r.cost || 0,
            srp: r.srp || 0,
            total: r.total || 0,
            lineNet: lineNetToday,
            discount: r.discount || 0,
            bankDiscount: r.bankDiscount || 0,
            externalDscnt: r.externalDscnt || 0,
            tituValue: r.tituValue || 0,
            tituToken: r.tituToken || 0,
            compasiaToken: r.compasiaToken || 0,
            srPlus: r.srPlus || 0,
            crossSell: r.crossSell || 0,
            others: r.others || 0,
            promo: r.promo || "",
            notes: [r.notes, `From Reservation ${found.txnRef} (Prior Paid: ${fmtPhp(found.priorPaid)})`].filter(Boolean).join(" • "),
            drLinkStatus: r.drLinkStatus || (r.imeiKey ? "DR_VERIFIED" : "NON_SERIALIZED")
          };
        });

        state.payments = [createDefaultPayment(found.remBal)];
        clearItemBuilderOnly();
        renderCartAndSyncPayments(true);
        toast(`✅ Pulled ${state.cartItems.length} item(s) from ${found.txnRef} into Sales Invoice!`);
      }
      return true;
    }

    function clearPulledReservation() {
      state.pulledReservation = null;
      $("pulledRsvSummary").classList.add("hidden");
      $("inPullRsvRef").value = "";
      if ($("selActiveReservation")) $("selActiveReservation").value = "";
      $("inRefSi").value = "";
    }

    // =========================================================================
    // 4 DOCUMENT TYPES CONTROLLER
    // =========================================================================
    function setDocumentType(docType) {
      state.docType = docType;
      const isReservation = docType === "RESERVATION SLIP";
      const isCollection = docType === "COLLECTION / AR";
      const isInvoice = docType === "SALES INVOICE";
      const isReturn = docType === "SALES RETURN";

      clearPulledReservation();
      clearSalesReturnLookup();
      const autoDoc = !isInvoice;
      refreshCurrentTxnRef(autoDoc);
      if (isInvoice && $("inSi") && /^((RSV|CR|SR)-)/i.test($("inSi").value.trim())) {
        $("inSi").value = "";
      }

      document.querySelectorAll(".doc-type-btn").forEach(btn => {
        const on = btn.dataset.doctype === docType;
        let activeCls = "bg-sky-600 text-white shadow-xs";
        if (docType === "COLLECTION / AR") activeCls = "bg-indigo-600 text-white shadow-xs";
        else if (docType === "SALES INVOICE") activeCls = "bg-emerald-600 text-white shadow-xs";
        else if (docType === "SALES RETURN") activeCls = "bg-rose-600 text-white shadow-xs";
        const hiddenCls = btn.classList.contains("hidden") ? " hidden" : "";
        btn.className = "doc-type-btn py-2 px-2 rounded-xl text-[11px] cursor-pointer " + (on ? "font-extrabold " + activeCls : "font-bold text-slate-700 hover:bg-white") + hiddenCls;
      });

      const notices = {
        "RESERVATION SLIP": {
          cls: "bg-sky-50 border-sky-200 text-sky-950",
          html: "<strong>📌 1. Reservation Slip (First Method):</strong> Generates a unique <code class='font-mono'>JCT-RSV-...</code> Ref#, locks the IMEI, and saves all customer/unit details so they can be pulled into Collection/AR &amp; Sales Invoice!",
          docLbl: "Reservation Slip # *", docPh: "Auto RSV #", saveBtn: "Save Reservation Slip & Generate Unique Ref#",
          btnCls: "bg-sky-600 hover:bg-sky-500"
        },
        "COLLECTION / AR": {
          cls: "bg-indigo-50 border-indigo-200 text-indigo-950",
          html: "<strong>💵 2. Collection / Acknowledgement Receipt:</strong> Pull a Reservation Ref# below to auto-fill customer, unit particulars &amp; balance payment.",
          docLbl: "Collection / AR # *", docPh: "Auto CR #", saveBtn: "Save Collection / AR Receipt",
          btnCls: "bg-indigo-600 hover:bg-indigo-500"
        },
        "SALES INVOICE": {
          cls: "bg-emerald-50 border-emerald-200 text-emerald-950",
          html: "<strong>🧾 3. Sales Invoice:</strong> Pull a saved Reservation Ref# below to auto-fill all unit/customer details &amp; convert the reservation, OR encode a direct walk-in sale.",
          docLbl: "Sales Invoice # *", docPh: "e.g. SI-10452", saveBtn: "Save Sales Invoice to Supabase Cloud",
          btnCls: "bg-emerald-600 hover:bg-emerald-500"
        },
        "SALES RETURN": {
          cls: "bg-rose-50 border-rose-200 text-rose-950",
          html: "<strong>↩️ 4. Sales Return:</strong> Enter the issued <strong>Sales Invoice #</strong> or <strong>Serial / IMEI</strong> below. All sold details auto-fill, Return Reason is required, and <em>'defective'</em> auto-routes to Module 2 (Defective / RMA)!",
          docLbl: "Sales Return / CM # *", docPh: "Auto SR #", saveBtn: "Save Sales Return",
          btnCls: "bg-rose-600 hover:bg-rose-500"
        }
      };

      const cfg = notices[docType] || notices["RESERVATION SLIP"];
      $("docTypeNotice").className = "rounded-xl px-3 py-2 text-[11px] font-semibold border " + cfg.cls;
      $("docTypeNotice").innerHTML = cfg.html;
      $("lblDocNo").textContent = cfg.docLbl;
      $("inSi").placeholder = cfg.docPh;
      $("btnSaveReceiptText").textContent = cfg.saveBtn;
      $("btnSaveReceipt").className = "w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-white text-xs sm:text-sm font-extrabold shadow-sm transition cursor-pointer " + cfg.btnCls;

      $("pullReservationPanel").classList.toggle("hidden", !(isCollection || isInvoice));
      if (isCollection || isInvoice) populateActiveReservationDropdown();

      $("refSiBox").classList.toggle("hidden", isReservation || isReturn);
      $("lblRefSi").textContent = "Linked Reservation Ref # (Auto-Filled on Pull)";

      $("salesReturnCard").classList.toggle("hidden", !isReturn);
      $("collectionArCard").classList.toggle("hidden", !isCollection);
      $("itemBuilderCard").classList.toggle("hidden", isCollection || isReturn);
      $("receiptCartCard").classList.toggle("hidden", isCollection || isReturn);

      $("lblLineNet").textContent = isReservation ? "Deposit Now (₱)" : "Due Today (₱)";
      $("lblCartDueTitle").textContent = isReservation ? "Deposit Today:" : "Due Today:";
      $("lblMopSectionTitle").textContent = isReturn
        ? "3. Refund Mode of Payment (Split Refund Supported)"
        : "4. Mode of Payment (Split MOP Supported)";
      $("lblBalDuePrefix").textContent = isReturn ? "Refund Due:" : "Due Today:";

      if (isReturn) {
        state.payments = [createDefaultPayment(0)];
        renderPaymentsList();
        setTimeout(() => $("inRetLookupSi")?.focus(), 80);
      } else if (isCollection) {
        const arAmt = round2(Number($("inArAmount").value) || 0);
        if (state.payments.length === 1) state.payments[0].amount = arAmt;
        renderPaymentsList();
      } else {
        renderCartAndSyncPayments(true);
      }
    }

    // =========================================================================
    // CONFIG TABLES & FRONTLINERS
    // =========================================================================
    function renderDynamicDropdowns() {
      const locked = getLockedUserBranch(state.activeUser);
      const branchList = (locked && !state.branches.includes(locked)) ? [...state.branches, locked] : [...state.branches];
      const prevInBr = $("inBranch")?.value || "";
      const savedBr = (() => { try { return localStorage.getItem("CLOUD_DSR_BRANCH") || ""; } catch (_) { return ""; } })();

      if ($("inBranch")) {
        $("inBranch").innerHTML = branchList.map(b => `<option value="${esc(b)}" ${locked && b !== locked ? "disabled" : ""}>${esc(b)}</option>`).join("");
        if (locked) {
          $("inBranch").value = locked; $("inBranch").disabled = true;
          $("branchLockBadge")?.classList.remove("hidden");
        } else {
          $("inBranch").disabled = false;
          if (prevInBr && branchList.includes(prevInBr)) $("inBranch").value = prevInBr;
          else if (savedBr && branchList.includes(savedBr)) $("inBranch").value = savedBr;
        }
      }

      if ($("fBranch")) {
        $("fBranch").innerHTML = `<option value="ALL" ${locked ? "disabled" : ""}>All ${branchList.length} Branches</option>` +
          branchList.map(b => `<option value="${esc(b)}" ${locked && b !== locked ? "disabled" : ""}>${esc(b)}</option>`).join("");
        if (locked) {
          $("fBranch").value = locked; $("fBranch").disabled = true; state.filterBranch = locked;
          $("ledgerLockPill")?.classList.remove("hidden");
        } else $("fBranch").value = state.filterBranch;
      }

      if ($("inBrand")) $("inBrand").innerHTML = state.brands.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
      if ($("bankCatalogList")) $("bankCatalogList").innerHTML = state.banks.map(b => `<option value="${esc(b)}"></option>`).join("");
      if (state.payments.length) renderPaymentsList();
    }

    function mopRequiresDetails(mopName) {
      const m = state.mops.find(x => x.name === mopName);
      return m ? Boolean(m.requiresDetails) : String(mopName || "").toUpperCase() !== "CASH";
    }

    async function loadSupabaseConfigTables() {
      const safeGet = async (q) => { try { const { data } = await supabaseRestFetch(q); return Array.isArray(data) ? data : null; } catch (_) { return null; } };
      const [mopsData, branchesData, brandsData, banksData, termsData, flData] = await Promise.all([
        safeGet("pos_mops?select=name,requires_details,sort_order&is_active=eq.true&order=sort_order.asc,name.asc"),
        safeGet("pos_branches?select=name,sort_order&is_active=eq.true&order=sort_order.asc,name.asc"),
        safeGet("pos_brands?select=name,sort_order&is_active=eq.true&order=sort_order.asc,name.asc"),
        safeGet("pos_banks?select=name,sort_order&is_active=eq.true&order=sort_order.asc,name.asc"),
        safeGet("pos_terms?select=name,sort_order&is_active=eq.true&order=sort_order.asc,name.asc"),
        safeGet("pos_frontliners?select=name&is_active=eq.true&order=name.asc")
      ]);
      if (mopsData?.length) state.mops = mopsData.map(r => ({ name: String(r.name || "").toUpperCase(), requiresDetails: r.requires_details !== false }));
      if (branchesData?.length) state.branches = branchesData.map(r => String(r.name || "").toUpperCase());
      if (brandsData?.length) state.brands = brandsData.map(r => String(r.name || "").toUpperCase());
      if (banksData?.length) state.banks = banksData.map(r => String(r.name || "").toUpperCase());
      if (termsData?.length) state.terms = termsData.map(r => String(r.name || "").toUpperCase());
      if (flData !== null) {
        state.cloudFls.clear();
        flData.forEach(r => { const n = String(r.name || "").trim().toUpperCase(); if (n) state.cloudFls.add(n); });
        rebuildKnownFrontliners();
      }
      renderDynamicDropdowns();
    }

    const SAVED_FL_KEY = "CLOUD_DSR_SAVED_FLS_2026";
    function cleanFlName(raw) { const s = String(raw || "").trim().toUpperCase().replace(/\s+/g, " "); return (s && s !== "UNASSIGNED") ? s : ""; }
    function rebuildKnownFrontliners() {
      state.knownFls = new Set([...state.localFls, ...state.cloudFls]);
      if ($("flSavedCount")) $("flSavedCount").textContent = state.knownFls.size > 0 ? `${state.knownFls.size} saved` : "";
    }
    function loadSavedFrontliners() {
      try {
        const arr = JSON.parse(localStorage.getItem(SAVED_FL_KEY) || "[]");
        if (Array.isArray(arr)) arr.forEach(x => { const n = cleanFlName(x); if (n) state.localFls.add(n); });
      } catch (_) {}
      rebuildKnownFrontliners();
    }
    function registerFrontlinerName(rawName, showSavedToast = false) {
      const clean = cleanFlName(rawName);
      if (!clean) return "";
      const isNew = !state.knownFls.has(clean);
      if ($("inFl")) $("inFl").value = clean;
      state.localFls.add(clean);
      try { localStorage.setItem(SAVED_FL_KEY, JSON.stringify([...state.localFls].sort())); localStorage.setItem("CLOUD_DSR_FL", clean); } catch (_) {}
      rebuildKnownFrontliners();
      if (isNew) {
        const br = getLockedUserBranch(state.activeUser) || $("inBranch")?.value || "";
        supabaseRestFetch("pos_frontliners?on_conflict=name", {
          method: "POST", headers: { "Prefer": "resolution=ignore-duplicates,return=minimal" },
          body: [{ name: clean, primary_branch: br, is_active: true }]
        }).then(() => { state.cloudFls.add(clean); rebuildKnownFrontliners(); }).catch(() => {});
        if (showSavedToast) toast(`Saved new Frontliner "${clean}"!`);
      }
      return clean;
    }

    function renderFlDropdown(showAll = false) {
      const listEl = $("flDropdownList");
      if (!listEl) return;
      const typed = cleanFlName($("inFl")?.value || "");
      const allNames = [...state.knownFls].sort();
      const filtered = (showAll || !typed) ? allNames : allNames.filter(n => n.includes(typed));
      const rows = [];
      if (typed && !state.knownFls.has(typed)) {
        rows.push(`<button type="button" data-fladd="${esc(typed)}" class="fl-add-btn w-full px-3 py-2 text-left bg-emerald-50 text-emerald-800 font-bold cursor-pointer">+ Save &amp; use "${esc(typed)}"</button>`);
      }
      filtered.forEach(name => {
        rows.push(`<button type="button" data-flpick="${esc(name)}" class="fl-pick-btn w-full px-3 py-1.5 text-left font-semibold uppercase hover:bg-slate-50 cursor-pointer">${esc(name)}</button>`);
      });
      if (!rows.length) rows.push(`<div class="px-3 py-3 text-center text-[11px] text-slate-400 italic">Type a Frontliner name to auto-save</div>`);
      listEl.innerHTML = rows.join("");
      listEl.querySelectorAll(".fl-add-btn").forEach(b => { b.addEventListener("mousedown", e => e.preventDefault()); b.addEventListener("click", () => { registerFrontlinerName(b.dataset.fladd, true); $("flDropdown").classList.add("hidden"); }); });
      listEl.querySelectorAll(".fl-pick-btn").forEach(b => { b.addEventListener("mousedown", e => e.preventDefault()); b.addEventListener("click", () => { registerFrontlinerName(b.dataset.flpick, false); $("flDropdown").classList.add("hidden"); }); });
    }

    // =========================================================================
    // STALE-WHILE-REVALIDATE CACHE & DATA LOADERS
    // =========================================================================
    function dbRowToClient(r) {
      if (!r || !r.id) return null;
      const date = String(r.sale_date || "").trim();
      const imei = String(r.imei || "").trim().toUpperCase();
      return {
        id: String(r.id),
        txnRef: String(r.txn_ref || "").trim().toUpperCase(),
        date,
        month: String(r.month || monthFromYmd(date)).trim(),
        docType: String(r.doc_type || "SALES INVOICE").trim().toUpperCase(),
        refSi: String(r.ref_si || "").trim().toUpperCase(),
        qty: r.qty !== null && r.qty !== undefined && r.qty !== "" ? Number(r.qty) : 1,
        brand: String(r.brand || "").trim().toUpperCase(),
        model: String(r.model || "").trim().toUpperCase(),
        groupedModel: String(r.grouped_model || r.model || "").trim().toUpperCase(),
        color: String(r.color || "").trim().toUpperCase(),
        imei,
        imeiKey: String(r.imei_key || normalizeImeiKey(imei)),
        cost: Number(r.cost) || 0,
        branch: String(r.branch || "").trim().toUpperCase(),
        si: String(r.si || "").trim().toUpperCase(),
        tenderAmount: Number(r.tender_amount) || 0,
        mop: String(r.mop || "").trim().toUpperCase(),
        bank: String(r.bank || "").trim().toUpperCase(),
        term: String(r.term || "").trim().toUpperCase(),
        refNo: String(r.ref_no || "").trim(),
        cardLast4: String(r.card_last4 || "").trim(),
        downPayment: Number(r.down_payment) || 0,
        tituValue: Number(r.titu_value) || 0,
        tituToken: Number(r.titu_token) || 0,
        compasiaToken: Number(r.compasia_token) || 0,
        externalDscnt: Number(r.external_dscnt) || 0,
        discount: Number(r.discount) || 0,
        crossSell: Number(r.cross_sell) || 0,
        others: Number(r.others) || 0,
        bankDiscount: Number(r.bank_discount) || 0,
        srPlus: Number(r.sr_plus) || 0,
        total: Number(r.total) || 0,
        srp: Number(r.srp) || 0,
        promo: String(r.promo || "").trim(),
        customer: String(r.customer || "").trim(),
        fl: String(r.fl || "").trim().toUpperCase(),
        notes: String(r.notes || "").trim(),
        status: String(r.status || "ACTIVE").trim().toUpperCase(),
        voidReason: String(r.void_reason || "").trim(),
        trackMode: String(r.track_mode || "SERIALIZED").trim().toUpperCase(),
        drLinkStatus: String(r.dr_link_status || "").trim().toUpperCase(),
        createdAtMs: Number(r.created_at_ms) || 0
      };
    }

    function hydratePosFromSessionCache() {
      try {
        const snapRaw = sessionStorage.getItem(CACHE_POS_SNAP_KEY);
        if (snapRaw) {
          const snap = JSON.parse(snapRaw);
          if (Array.isArray(snap.cloudRows)) state.cloudRows = snap.cloudRows;
          if (Array.isArray(snap.mops) && snap.mops.length) state.mops = snap.mops;
          if (Array.isArray(snap.branches) && snap.branches.length) state.branches = snap.branches;
          if (Array.isArray(snap.brands) && snap.brands.length) state.brands = snap.brands;
          if (Array.isArray(snap.banks) && snap.banks.length) state.banks = snap.banks;
          if (Array.isArray(snap.terms) && snap.terms.length) state.terms = snap.terms;
          renderDynamicDropdowns();
          populateActiveReservationDropdown();
          renderCloudLedger();
          setCloudBadge("live", `Supabase SQL Cached • ${fmtInt(state.cloudRows.length)} rows`);
        }

        const catRaw = sessionStorage.getItem(CACHE_POS_CATALOG_KEY);
        if (catRaw) {
          const cat = JSON.parse(catRaw);
          if (cat.imeiCatalog && cat.skuCatalog && Array.isArray(cat.skuLookupList)) {
            state.imeiCatalog = cat.imeiCatalog;
            state.skuCatalog = cat.skuCatalog;
            state.skuLookupList = cat.skuLookupList;
            $("drCatalogText").textContent = `${fmtInt(Object.keys(state.imeiCatalog).length)} IMEIs • ${fmtInt(state.skuLookupList.length)} SKUs`;
          }
        }
      } catch (_) {}
    }

    function persistPosSessionCache() {
      try {
        sessionStorage.setItem(CACHE_POS_SNAP_KEY, JSON.stringify({
          ts: Date.now(),
          cloudRows: state.cloudRows,
          mops: state.mops,
          branches: state.branches,
          brands: state.brands,
          banks: state.banks,
          terms: state.terms
        }));
      } catch (_) {}
    }

    async function fetchSupabaseRows(showToastMsg = false, silent = false) {
      if (state.isFetchingSql) return;
      state.isFetchingSql = true;
      if (!silent) $("ledgerSyncIcon")?.classList.add("spin");
      try {
        const rawData = await sbFetchAllPages(`${SUPABASE_TABLE}?select=*&order=sale_date.desc,created_at_ms.desc`, 60);
        state.cloudRows = rawData.map(dbRowToClient).filter(Boolean).sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : (b.createdAtMs - a.createdAtMs)));
        if (!silent) await loadSupabaseConfigTables();
        persistPosSessionCache();
        setCloudBadge("live", `Supabase SQL Live • ${fmtInt(state.cloudRows.length)} rows`);
        syncPosYearSelect();
        populateActiveReservationDropdown();
        renderCloudLedger();
        if (showToastMsg) toast(`Refreshed ${fmtInt(state.cloudRows.length)} POS rows!`);
      } catch (err) {
        setCloudBadge("err", "SQL Error");
        if (!silent) toast("SQL sync failed: " + err.message);
      } finally {
        state.isFetchingSql = false;
        $("ledgerSyncIcon")?.classList.remove("spin");
      }
    }

    async function load2026DeliveryCatalog(forceSheetRefresh = false) {
      $("catalogIcon")?.classList.add("spin");
      const imeiMap = {}, skuMap = {};

      const addDeliveryEntry = (exactCode, grouped, color, imeiRaw, unitCost, unitSrp, branch, drNo, sourceTab, isFocFlag = false, trackType = "SERIALIZED") => {
        const imeiKey = normalizeImeiKey(imeiRaw);
        let autoBrand = sourceTab === "MB REPORT" ? "MULTI-BRAND" : "SAMSUNG CLPHONES";
        if (trackType === "CARE_PLUS" || /CARE\+/i.test(exactCode + " " + grouped)) autoBrand = "SAMSUNG CARE+";
        else if (/^SM-X/i.test(exactCode)) autoBrand = "SAMSUNG TABLETS";
        else if (/^SM-[LR]/i.test(exactCode)) autoBrand = "SAMSUNG WEARABLES";
        else if (/^(EP-|EF-|EJ-|EB-|GP-)/i.test(exactCode)) autoBrand = "SAMSUNG ACCS";
        else if (/^F-/i.test(exactCode) || isFocFlag) autoBrand = "FREEBIE / FOC";

        if (exactCode && (!skuMap[exactCode] || unitCost > 0 || unitSrp > 0)) {
          skuMap[exactCode] = {
            exactCode, grouped, color, unitCost, srp: unitSrp, brand: autoBrand,
            trackType: trackType || (imeiKey ? "SERIALIZED" : "NON-SERIALIZED")
          };
        }
        if (imeiKey && (!imeiMap[imeiKey] || unitCost > 0)) {
          imeiMap[imeiKey] = { imei: imeiRaw, exactCode, grouped, color, unitCost, srp: unitSrp, branch, drNo, brand: autoBrand };
        }
      };

      try {
        const { data } = await supabaseRestFetch("pos_item_master?select=*&is_active=eq.true&order=exact_item_code.asc&limit=2000");
        if (Array.isArray(data)) {
          data.forEach(m => {
            const code = String(m.exact_item_code || "").trim().toUpperCase();
            if (!code) return;
            skuMap[code] = {
              exactCode: code,
              grouped: String(m.grouped_model_color || code).trim().toUpperCase(),
              color: "",
              unitCost: Number(m.default_cost) || 0,
              srp: Number(m.default_srp) || 0,
              brand: String(m.brand || "SAMSUNG ACCS").trim().toUpperCase(),
              trackType: String(m.track_type || "NON-SERIALIZED").trim().toUpperCase(),
              fromMaster: true
            };
          });
        }
      } catch (_) {}

      try {
        const url = forceSheetRefresh ? `${LOGISTICS_API_URL}?refresh=1` : LOGISTICS_API_URL;
        const res = await fetch(url, { method: "GET", redirect: "follow" });
        const logJson = await res.json();
        const delivRows = Array.isArray(logJson?.delivRows) ? logJson.delivRows : [];
        delivRows.forEach(r => {
          const qty = Number(r[7]) || 0;
          const lineSrp = Number(r[16]) || 0;
          const unitSrp = qty > 1 && lineSrp > 0 ? round2(lineSrp / qty) : lineSrp;
          const exactCode = String(r[18] || r[8] || "").toUpperCase();
          const grouped = String(r[19] || r[8] || exactCode).toUpperCase();
          const tType = String(r[12] || (qty <= 1 ? "SERIALIZED" : "NON-SERIALIZED")).toUpperCase();
          addDeliveryEntry(exactCode, grouped, String(r[10] || "").toUpperCase(), String(r[11] || "").trim(), Number(r[14]) || Number(r[15]) || 0, unitSrp, String(r[4] || "").toUpperCase(), String(r[5] || ""), String(r[2] || "SAMSUNG").toUpperCase(), Number(r[13]) === 1, tType);
        });
      } catch (_) {}

      try {
        const { data } = await supabaseRestFetch("deliveries_received?select=*&order=delivery_date.desc&limit=1000");
        if (Array.isArray(data)) {
          data.forEach(d => {
            const qty = Number(d.qty) || 1;
            const unitSrp = qty > 1 && Number(d.line_srp) > 0 ? round2(Number(d.line_srp) / qty) : (Number(d.line_srp) || 0);
            addDeliveryEntry(String(d.exact_item_code || d.model || "").toUpperCase(), String(d.grouped_model_color || d.model || "").toUpperCase(), String(d.color || "").toUpperCase(), String(d.imei || ""), Number(d.unit_cost) || Number(d.line_cost) || 0, unitSrp, String(d.branch || "").toUpperCase(), String(d.dr_no || ""), String(d.source_tab || "SAMSUNG").toUpperCase(), Boolean(d.is_foc), String(d.item_type || "SERIALIZED").toUpperCase());
          });
        }
      } catch (_) {}

      state.imeiCatalog = imeiMap;
      state.skuCatalog = skuMap;
      state.skuLookupList = Object.values(skuMap).sort((a, b) => {
        if (Boolean(a.fromMaster) !== Boolean(b.fromMaster)) return a.fromMaster ? -1 : 1;
        return a.exactCode.localeCompare(b.exactCode);
      });

      try {
        sessionStorage.setItem(CACHE_POS_CATALOG_KEY, JSON.stringify({
          ts: Date.now(),
          imeiCatalog: state.imeiCatalog,
          skuCatalog: state.skuCatalog,
          skuLookupList: state.skuLookupList
        }));
      } catch (_) {}

      $("drCatalogText").textContent = `${fmtInt(Object.keys(imeiMap).length)} IMEIs • ${fmtInt(state.skuLookupList.length)} SKUs`;
      if (forceSheetRefresh) toast(`Synced ${fmtInt(Object.keys(imeiMap).length)} DR IMEIs & ${fmtInt(state.skuLookupList.length)} SKUs!`);
      $("catalogIcon")?.classList.remove("spin");
    }

    function applyPickedPosSku(sku) {
      if (!sku) return;
      $("inModel").value = sku.exactCode;
      $("inGroupedModel").value = sku.grouped;
      if (sku.color) $("inColor").value = sku.color;
      if (!state.isFreebieMode && sku.brand && state.brands.includes(sku.brand)) {
        $("inBrand").value = sku.brand;
      }
      if (sku.unitCost > 0) $("inCost").value = sku.unitCost;
      if (sku.srp > 0) {
        state.lastNonFreebieSrp = sku.srp;
        if (!state.isFreebieMode) {
          $("inSrp").value = sku.srp;
          state.manualLineNetOverride = false;
        }
      }
      if (sku.trackType === "CARE_PLUS") {
        setTrackMode("CARE_PLUS");
      } else if (sku.trackType === "NON-SERIALIZED" && state.trackMode === "SERIALIZED") {
        setTrackMode("NON-SERIALIZED");
      }
      recalculateLineTotals();
    }

    function attachPosSkuDropdown() {
      const inp = $("inModel");
      const dd = $("posModelDropdown");
      if (!inp || !dd) return;

      const renderList = () => {
        const q = inp.value.trim().toUpperCase();
        const matches = (q
          ? state.skuLookupList.filter(s => s.exactCode.includes(q) || s.grouped.includes(q) || s.brand.includes(q))
          : state.skuLookupList
        ).slice(0, 40);

        if (!matches.length) {
          dd.innerHTML = `<div class="px-3 py-2.5 text-[11px] text-slate-400 italic">No matching SKU in Item Master — keep typing custom code.</div>`;
        } else {
          dd.innerHTML = matches.map(s => {
            const tBadge = s.trackType === "NON-SERIALIZED"
              ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[9px] font-extrabold">NON-SER</span>`
              : (s.trackType === "CARE_PLUS"
                ? `<span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[9px] font-extrabold">CARE+</span>`
                : `<span class="px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 text-[9px] font-bold">SER</span>`);
            return `<button type="button" data-possku="${esc(s.exactCode)}" class="pos-sku-opt w-full px-3 py-2 text-left hover:bg-indigo-50 flex items-center justify-between gap-2 cursor-pointer">
              <div class="min-w-0">
                <div class="font-mono font-extrabold text-indigo-700 truncate">${esc(s.exactCode)}</div>
                <div class="text-[10px] text-slate-600 truncate">${esc(s.grouped)} • ${esc(s.brand)}</div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                ${tBadge}
                ${s.srp > 0 ? `<span class="text-[10px] font-extrabold text-emerald-700">₱${fmtInt(s.srp)}</span>` : ""}
              </div>
            </button>`;
          }).join("");

          dd.querySelectorAll(".pos-sku-opt").forEach(btn => {
            btn.addEventListener("mousedown", e => e.preventDefault());
            btn.addEventListener("click", () => {
              const picked = state.skuCatalog[btn.dataset.possku];
              if (picked) applyPickedPosSku(picked);
              dd.classList.add("hidden");
            });
          });
        }
        dd.classList.remove("hidden");
      };

      inp.addEventListener("focus", renderList);
      inp.addEventListener("input", renderList);
      inp.addEventListener("blur", () => setTimeout(() => dd.classList.add("hidden"), 150));
    }

    // =========================================================================
    // END-OF-DAY (EOD) SHIFT CLOSE & CASH DRAWER Z-READING
    // =========================================================================
    function openEodModal() {
      if (!hasPermission(state.activeUser, "pos_eod")) { toast("You do not have permission to open EOD Summary."); return; }
      const locked = getLockedUserBranch(state.activeUser);
      const br = locked || $("inBranch")?.value || state.branches[0] || "SES MEGA";
      const dt = $("inDate")?.value || getManilaTodayStr();
      const ref = generateUniqueTxnRef("EOD", br, dt);
      $("eodRefBadge").textContent = ref;
      $("eodRefBadge").dataset.ref = ref;
      $("eodDate").value = dt;
      $("eodBranch").innerHTML = state.branches.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
      if (locked) {
        $("eodBranch").value = locked;
        $("eodBranch").disabled = true;
      } else {
        $("eodBranch").disabled = false;
        $("eodBranch").value = br;
      }
      $("eodNotes").value = "";
      computeAndRenderEodSummary(true);
      $("eodModal").classList.remove("hidden");
    }

    function computeAndRenderEodSummary(resetActualCash = false) {
      const dt = $("eodDate").value || getManilaTodayStr();
      const br = getLockedUserBranch(state.activeUser) || $("eodBranch").value;

      let siSales = 0, siUnits = 0, rsvAmt = 0, arAmt = 0, retAmt = 0, retUnits = 0, grossTotal = 0, netTotal = 0;
      const siSet = new Set(), rsvSet = new Set(), arSet = new Set(), retSet = new Set();
      const mopMap = {};

      state.cloudRows.forEach(r => {
        if (r.status === "VOIDED" || r.date !== dt || r.branch !== br) return;
        netTotal = round2(netTotal + r.tenderAmount);

        if (r.docType === "RESERVATION SLIP") {
          rsvAmt = round2(rsvAmt + r.tenderAmount);
          rsvSet.add(r.txnRef || r.si);
        } else if (r.docType === "COLLECTION / AR") {
          arAmt = round2(arAmt + r.tenderAmount);
          arSet.add(r.txnRef || r.si);
        } else if (r.docType === "SALES RETURN") {
          retAmt = round2(retAmt + r.tenderAmount);
          retUnits += Math.abs(r.qty);
          retSet.add(r.txnRef || r.si);
        } else {
          siSales = round2(siSales + r.tenderAmount);
          if (r.status !== "CONVERTED") {
            siUnits += r.qty;
            grossTotal = round2(grossTotal + r.total);
          }
          siSet.add(r.txnRef || r.si);
        }

        if (r.tenderAmount !== 0) {
          if (!mopMap[r.mop]) mopMap[r.mop] = { mop: r.mop, rows: 0, amount: 0 };
          mopMap[r.mop].rows++;
          mopMap[r.mop].amount = round2(mopMap[r.mop].amount + r.tenderAmount);
        }
      });

      const expectedCash = round2(mopMap["CASH"]?.amount || 0);
      $("eodSiSales").textContent = fmtPhp(siSales);
      $("eodSiSub").textContent = `${siSet.size} SI • ${fmtInt(siUnits)} units`;
      $("eodRsvAmt").textContent = fmtPhp(rsvAmt);
      $("eodRsvSub").textContent = `${rsvSet.size} slip(s)`;
      $("eodArAmt").textContent = fmtPhp(arAmt);
      $("eodArSub").textContent = `${arSet.size} receipt(s)`;
      $("eodRetAmt").textContent = fmtPhp(retAmt);
      $("eodRetSub").textContent = `${retSet.size} return(s) (${fmtInt(retUnits)}u)`;
      $("eodTotalNetBadge").textContent = `Total Net Tender: ${fmtPhp(netTotal)}`;
      $("eodExpectedCash").textContent = fmtPhp(expectedCash);

      if (resetActualCash) $("eodActualCash").value = expectedCash.toFixed(2);

      const mopList = Object.values(mopMap).sort((a, b) => b.amount - a.amount);
      $("tEodMopBody").innerHTML = mopList.length ? mopList.map(m => `
        <tr class="hover:bg-slate-50">
          <td class="p-2.5 font-bold text-slate-900">${esc(m.mop)}</td>
          <td class="p-2.5 text-right text-slate-500">${fmtInt(m.rows)}</td>
          <td class="p-2.5 text-right font-extrabold ${m.amount < 0 ? "text-rose-600" : "text-slate-900"}">${fmtPhp(m.amount)}</td>
        </tr>`).join("") : `<tr><td colspan="3" class="p-4 text-center text-slate-400 italic">No POS transactions recorded for ${esc(br)} on ${esc(dt)}.</td></tr>`;

      state.eodSnapshot = {
        date: dt, branch: br,
        siCount: siSet.size, rsvCount: rsvSet.size, arCount: arSet.size, retCount: retSet.size,
        unitsSold: siUnits, grossSales: grossTotal, netSales: siSales, arCollected: arAmt, returnsAmt: retAmt,
        totalNetTender: netTotal, expectedCash,
        mopBreakdown: Object.fromEntries(mopList.map(m => [m.mop, m.amount]))
      };
      recalcEodCashVariance();
    }

    function recalcEodCashVariance() {
      const exp = state.eodSnapshot?.expectedCash || 0;
      const act = round2(Number($("eodActualCash").value) || 0);
      const diff = round2(act - exp);
      const el = $("eodCashVariance");
      if (Math.abs(diff) <= 0.01) {
        el.className = "w-full bg-emerald-100 border border-emerald-300 rounded-xl px-3 py-2 text-xs font-black text-emerald-900 text-right";
        el.textContent = "₱0.00 (EXACT)";
      } else if (diff > 0) {
        el.className = "w-full bg-sky-100 border border-sky-300 rounded-xl px-3 py-2 text-xs font-black text-sky-900 text-right";
        el.textContent = `+${fmtPhp(diff)} (OVER)`;
      } else {
        el.className = "w-full bg-rose-100 border border-rose-300 rounded-xl px-3 py-2 text-xs font-black text-rose-800 text-right";
        el.textContent = `-${fmtPhp(Math.abs(diff))} (SHORT)`;
      }
    }

    function copyEodSummaryForViber() {
      const s = state.eodSnapshot;
      if (!s) return;
      const act = round2(Number($("eodActualCash").value) || 0);
      const diff = round2(act - s.expectedCash);
      const lines = [
        `📊 EOD SHIFT CLOSE REPORT — ${s.branch}`,
        `Date: ${s.date} | Closed By: ${state.activeUser?.name || "STAFF"}`,
        `────────────────────`,
        `• Sales Invoices (${s.siCount}): ${fmtPhp(s.netSales)} (${fmtInt(s.unitsSold)} units)`,
        `• Collections / AR (${s.arCount}): ${fmtPhp(s.arCollected)}`,
        `• Sales Returns (${s.retCount}): ${fmtPhp(s.returnsAmt)}`,
        `• Total Net Tender: ${fmtPhp(s.totalNetTender)}`,
        `────────────────────`,
        `💵 MOP Breakdown:`
      ];
      Object.entries(s.mopBreakdown).forEach(([mop, amt]) => {
        lines.push(`  - ${mop}: ${fmtPhp(amt)}`);
      });
      lines.push(`• Expected Cash: ${fmtPhp(s.expectedCash)} | Actual: ${fmtPhp(act)} (${diff === 0 ? "EXACT" : (diff > 0 ? "+" + fmtPhp(diff) : fmtPhp(diff))})`);
      copyTextSafe(lines.join("\n"), "EOD Shift Close summary copied for Viber!");
    }

    async function submitEodReportToSupabase() {
      const s = state.eodSnapshot;
      if (!s) return;
      const txnRef = $("eodRefBadge").dataset.ref || `JCT-EOD-${Date.now()}`;
      const act = round2(Number($("eodActualCash").value) || 0);
      const diff = round2(act - s.expectedCash);
      const notes = $("eodNotes").value.trim();

      const btn = $("btnSubmitEod");
      btn.disabled = true; btn.textContent = "Submitting EOD...";
      try {
        await supabaseRestFetch("eod_reports", {
          method: "POST",
          headers: { "Prefer": "return=minimal" },
          body: [{
            id: `eod_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            txn_ref: txnRef,
            eod_date: s.date,
            branch: s.branch,
            closed_by: state.activeUser?.name || "STAFF",
            role: state.activeUser?.role || "STAFF",
            si_count: s.siCount,
            rsv_count: s.rsvCount,
            ar_count: s.arCount,
            ret_count: s.retCount,
            units_sold: s.unitsSold,
            gross_sales: s.grossSales,
            net_sales: s.netSales,
            ar_collected: s.arCollected,
            returns_amt: s.returnsAmt,
            mop_breakdown: s.mopBreakdown,
            expected_cash: s.expectedCash,
            actual_cash: act,
            cash_variance: diff,
            notes,
            status: "SUBMITTED",
            created_at_ms: Date.now()
          }]
        });
        $("eodModal").classList.add("hidden");
        toast(`✅ Official EOD Report (${txnRef}) submitted to Supabase!`);
      } catch (err) {
        toast("EOD submit failed (Run Query 08 in Supabase first): " + (err.message || "SQL Error"));
      } finally {
        btn.disabled = false; btn.textContent = "Submit Official EOD";
      }
    }

    // =========================================================================
    // CART, TOTALS & SPLIT-MOP RENDERERS
    // =========================================================================
    function recalculateLineTotals() {
      const qty = Math.max(1, Number($("inQty").value) || 1);
      if (state.isFreebieMode) {
        $("inTotal").value = "0.00"; $("inLineNet").value = "0.00";
        $("lineDiscPreview").classList.add("hidden");
        return;
      }
      const gross = round2(qty * (Number($("inSrp").value) || 0) + (Number($("inCrossSell").value) || 0) + (Number($("inOthers").value) || 0));
      $("inTotal").value = gross.toFixed(2);
      const ded = round2((Number($("inDiscount").value) || 0) + (Number($("inBankDscnt").value) || 0) + (Number($("inExtDscnt").value) || 0) + (Number($("inTituVal").value) || 0) + (Number($("inTituTok").value) || 0) + (Number($("inCompasia").value) || 0) + (Number($("inSrEwt").value) || 0));
      if (ded > 0) { $("lineDiscPreview").textContent = `Deductions: -${fmtPhp(ded)}`; $("lineDiscPreview").classList.remove("hidden"); }
      else $("lineDiscPreview").classList.add("hidden");
      if (!state.manualLineNetOverride) $("inLineNet").value = Math.max(0, round2(gross - ded)).toFixed(2);
    }

    function buildItemFromForm() {
      const model = $("inModel").value.trim().toUpperCase();
      if (!model) { toast("Enter an Exact Item Code (MODEL)."); $("inModel").focus(); return null; }
      const qty = state.trackMode === "SERIALIZED" ? 1 : Math.max(1, Number($("inQty").value) || 1);
      const imei = state.trackMode === "SERIALIZED" ? $("inImei").value.trim().toUpperCase() : "";
      const imeiKey = normalizeImeiKey(imei);
      if (state.trackMode === "SERIALIZED" && !imeiKey) { toast("Enter a valid IMEI / Serial."); $("inImei").focus(); return null; }

      if (imeiKey) {
        const dup = findActiveSoldOrReservedImei(imeiKey);
        if (dup) {
          $("dupSaleDesc").textContent = `Serial / IMEI "${imei}" is currently ${dup.source} at ${dup.branch} (Ref/SI# ${dup.si}).`;
          $("dupSaleModal").classList.remove("hidden");
          return null;
        }
      }

      const drMatch = imeiKey ? state.imeiCatalog[imeiKey] : null;
      const isFreebie = state.isFreebieMode;
      const unitCost = Number($("inCost").value) || 0;
      const lineNet = isFreebie ? 0 : Math.max(0, round2(Number($("inLineNet").value) || 0));
      return {
        cid: `ci_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        trackMode: state.trackMode, isFreebie,
        brand: isFreebie ? "FREEBIE / FOC" : $("inBrand").value.trim().toUpperCase(),
        model, groupedModel: $("inGroupedModel").value.trim().toUpperCase() || model,
        color: $("inColor").value.trim().toUpperCase(), imei, imeiKey, qty,
        cost: state.trackMode === "SERIALIZED" ? unitCost : round2(unitCost * qty),
        srp: isFreebie ? 0 : (Number($("inSrp").value) || 0),
        total: isFreebie ? 0 : round2(Number($("inTotal").value) || lineNet),
        lineNet,
        discount: isFreebie ? 0 : (Number($("inDiscount").value) || 0),
        bankDiscount: isFreebie ? 0 : (Number($("inBankDscnt").value) || 0),
        externalDscnt: isFreebie ? 0 : (Number($("inExtDscnt").value) || 0),
        tituValue: isFreebie ? 0 : (Number($("inTituVal").value) || 0),
        tituToken: isFreebie ? 0 : (Number($("inTituTok").value) || 0),
        compasiaToken: isFreebie ? 0 : (Number($("inCompasia").value) || 0),
        srPlus: isFreebie ? 0 : (Number($("inSrEwt").value) || 0),
        crossSell: isFreebie ? 0 : (Number($("inCrossSell").value) || 0),
        others: isFreebie ? 0 : (Number($("inOthers").value) || 0),
        promo: $("inPromo").value.trim(), notes: $("inNotes").value.trim(),
        drLinkStatus: state.trackMode === "SERIALIZED" ? (drMatch ? "DR_VERIFIED" : "UNMATCHED_IMEI") : "NON_SERIALIZED"
      };
    }

    function addCurrentItemToCart() {
      const item = buildItemFromForm();
      if (!item) return false;
      state.cartItems.push(item);
      clearItemBuilderOnly();
      renderCartAndSyncPayments(true);
      toast(`Added ${item.model} to cart!`);
      return true;
    }

    function clearItemBuilderOnly() {
      ["inImei","inModel","inGroupedModel","inColor","inPromo","inNotes"].forEach(id => { $(id).value = ""; });
      $("inQty").value = 1; $("inSrp").value = 0; $("inCost").value = 0;
      $("inTotal").value = "0.00"; $("inLineNet").value = "0.00";
      ["inDiscount","inBankDscnt","inExtDscnt","inTituVal","inTituTok","inCompasia","inCrossSell","inSrEwt","inOthers"].forEach(id => { $(id).value = 0; });
      state.lastNonFreebieSrp = 0; state.manualLineNetOverride = false;
      if (state.isFreebieMode) setFreebieMode(false);
      handleImeiInput();
    }

    function getCartTotals() {
      if (state.docType === "SALES RETURN") {
        if (!state.matchedReturnSale) return { units: 0, gross: 0, due: 0 };
        const paid = getTotalPaidForSaleRow(state.matchedReturnSale);
        return {
          units: Math.abs(state.matchedReturnSale.qty) || 1,
          gross: Math.abs(state.matchedReturnSale.total) || paid,
          due: paid
        };
      }
      if (state.docType === "COLLECTION / AR") {
        const amt = Math.max(0, round2(Number($("inArAmount").value) || 0));
        return { units: 0, gross: amt, due: amt };
      }
      let units = 0, gross = 0, due = 0;
      state.cartItems.forEach(it => { units += it.qty; gross = round2(gross + it.total); due = round2(due + it.lineNet); });
      return { units, gross, due };
    }

    function createDefaultPayment(amount = 0, mop = "") {
      return { pid: `pay_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, mop: mop || (state.mops[0]?.name || "CASH"), amount: round2(amount), bank: "", term: "", refNo: "", cardLast4: "", downPayment: 0 };
    }

    function renderCartAndSyncPayments(autoFill = false) {
      const totals = getCartTotals();
      $("cartCountPill").textContent = `${state.cartItems.length} item${state.cartItems.length === 1 ? "" : "s"}`;
      $("cartTotalDueHeader").textContent = fmtPhp(totals.due);

      if (!state.cartItems.length) {
        $("cartItemsList").innerHTML = `<div class="p-4 text-center text-xs text-slate-400 italic">Cart is empty. Add items above or pull a saved Reservation Slip.</div>`;
        $("cartTotalsFooter").classList.add("hidden");
      } else {
        $("cartTotalsFooter").classList.remove("hidden");
        $("cartUnitsSummary").textContent = `${fmtInt(totals.units)} unit(s)`;
        $("cartGrossSummary").textContent = `Contract Gross: ${fmtPhp(totals.gross)}`;
        $("cartNetSummary").textContent = `Due Today: ${fmtPhp(totals.due)}`;
        $("cartItemsList").innerHTML = state.cartItems.map((it, idx) => `
          <div class="px-3 py-2 flex items-start justify-between gap-2 hover:bg-slate-50">
            <div class="min-w-0">
              <div class="text-xs font-mono font-bold text-indigo-700">#${idx + 1} ${esc(it.model)} &times;${fmtInt(it.qty)} ${it.isFreebie ? '<span class="px-1 py-0.5 rounded bg-sky-100 text-sky-800 text-[9px]">FREEBIE</span>' : ""}</div>
              <div class="text-[10px] text-slate-500">${esc(it.groupedModel)}${it.imei ? ` • ${esc(it.imei)}` : ""}</div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span class="text-xs font-extrabold">${fmtPhp(it.lineNet)}</span>
              <button type="button" data-rmcid="${esc(it.cid)}" class="rm-cart-btn p-1 text-slate-400 hover:text-rose-600 cursor-pointer">&times;</button>
            </div>
          </div>`).join("");
        $("cartItemsList").querySelectorAll(".rm-cart-btn").forEach(b => b.addEventListener("click", () => {
          state.cartItems = state.cartItems.filter(it => it.cid !== b.dataset.rmcid);
          renderCartAndSyncPayments(true);
        }));
      }
      if (!state.payments.length) state.payments.push(createDefaultPayment(totals.due));
      if (autoFill && state.payments.length === 1) state.payments[0].amount = totals.due;
      renderPaymentsList();
    }

    function renderPaymentsList() {
      const isSplit = state.payments.length > 1;
      const mopNames = state.mops.map(m => m.name);
      const termChoices = ["", ...state.terms];
      $("paymentsList").innerHTML = state.payments.map((p, idx) => {
        const showExtra = mopRequiresDetails(p.mop) || p.bank || p.term || p.refNo || p.cardLast4 || p.downPayment > 0;
        const rowMops = mopNames.includes(p.mop) ? mopNames : [p.mop, ...mopNames];
        return `<div class="bg-white border border-slate-200 rounded-xl p-2.5 space-y-2">
          <div class="grid grid-cols-12 gap-2 items-end">
            <div class="col-span-6 sm:col-span-5">
              <label class="block text-[9px] font-bold uppercase text-slate-500 mb-0.5">MOP #${idx + 1}</label>
              <select data-pfield="mop" data-pid="${esc(p.pid)}" class="pay-inp w-full bg-slate-50 border border-slate-300 rounded-lg px-2 py-1.5 text-xs font-bold">
                ${rowMops.map(m => `<option value="${esc(m)}" ${p.mop === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
              </select>
            </div>
            <div class="col-span-4 sm:col-span-5">
              <label class="block text-[9px] font-bold uppercase text-emerald-700 mb-0.5">Amount (₱)</label>
              <input type="number" step="0.01" min="0" data-pfield="amount" data-pid="${esc(p.pid)}" value="${Number(p.amount || 0).toFixed(2)}" class="pay-inp w-full bg-emerald-50/60 border border-emerald-300 rounded-lg px-2 py-1.5 text-xs font-extrabold text-emerald-900 text-right" />
            </div>
            <div class="col-span-2 flex items-center justify-end gap-1">
              <button type="button" data-fillpid="${esc(p.pid)}" class="fill-bal-btn px-1.5 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-[10px] font-bold cursor-pointer">Bal</button>
              ${isSplit ? `<button type="button" data-rmpid="${esc(p.pid)}" class="rm-pay-btn px-1.5 py-1.5 rounded-lg bg-rose-50 text-rose-600 text-xs font-bold cursor-pointer">&times;</button>` : ""}
            </div>
          </div>
          <div class="${showExtra ? "grid" : "hidden"} grid-cols-2 sm:grid-cols-5 gap-1.5 pt-1 border-t border-slate-100">
            <input type="text" list="bankCatalogList" data-pfield="bank" data-pid="${esc(p.pid)}" value="${esc(p.bank)}" placeholder="Bank" class="pay-inp bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-[11px] font-semibold uppercase" />
            <select data-pfield="term" data-pid="${esc(p.pid)}" class="pay-inp bg-slate-50 border border-slate-200 rounded-lg px-1.5 py-1 text-[11px] font-semibold">
              ${termChoices.map(t => `<option value="${esc(t)}" ${p.term === t ? "selected" : ""}>${t || "Term"}</option>`).join("")}
            </select>
            <input type="text" data-pfield="refNo" data-pid="${esc(p.pid)}" value="${esc(p.refNo)}" placeholder="Ref#" class="pay-inp bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-[11px] font-mono" />
            <input type="text" maxlength="4" data-pfield="cardLast4" data-pid="${esc(p.pid)}" value="${esc(p.cardLast4)}" placeholder="Last 4" class="pay-inp bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-[11px] font-mono" />
            <input type="number" step="0.01" min="0" data-pfield="downPayment" data-pid="${esc(p.pid)}" value="${p.downPayment || ""}" placeholder="DP" class="pay-inp col-span-2 sm:col-span-1 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-[11px] text-right" />
          </div>
        </div>`;
      }).join("");

      $("paymentsList").querySelectorAll(".pay-inp").forEach(el => {
        el.addEventListener(el.tagName === "SELECT" ? "change" : "input", () => {
          const p = state.payments.find(x => x.pid === el.dataset.pid);
          if (!p) return;
          const f = el.dataset.pfield;
          p[f] = (f === "amount" || f === "downPayment") ? round2(Number(el.value) || 0) : String(el.value || "").trim().toUpperCase();
          if (f === "mop") renderPaymentsList(); else updatePaymentBalanceBar();
        });
      });
      $("paymentsList").querySelectorAll(".fill-bal-btn").forEach(btn => btn.addEventListener("click", () => {
        const pid = btn.dataset.fillpid;
        const other = state.payments.filter(x => x.pid !== pid).reduce((s, x) => s + (Number(x.amount) || 0), 0);
        const target = state.payments.find(x => x.pid === pid);
        if (target) { target.amount = Math.max(0, round2(getCartTotals().due - other)); renderPaymentsList(); }
      }));
      $("paymentsList").querySelectorAll(".rm-pay-btn").forEach(btn => btn.addEventListener("click", () => {
        state.payments = state.payments.filter(x => x.pid !== btn.dataset.rmpid);
        if (!state.payments.length) state.payments.push(createDefaultPayment(getCartTotals().due));
        renderPaymentsList();
      }));
      updatePaymentBalanceBar();
    }

    function updatePaymentBalanceBar() {
      const due = getCartTotals().due;
      const tendered = round2(state.payments.reduce((s, p) => s + (Number(p.amount) || 0), 0));
      const diff = round2(due - tendered);
      $("balDueText").textContent = fmtPhp(due);
      $("balTenderedText").textContent = fmtPhp(tendered);
      const bar = $("paymentBalanceBar"), st = $("balStatusText");
      if (Math.abs(diff) <= 0.01) {
        bar.className = "rounded-xl px-3 py-2 border flex flex-wrap items-center justify-between gap-2 text-xs bg-emerald-50 border-emerald-200";
        st.className = "font-extrabold text-emerald-700"; st.textContent = "✅ Exact Match (Ready)";
      } else if (diff > 0) {
        bar.className = "rounded-xl px-3 py-2 border flex flex-wrap items-center justify-between gap-2 text-xs bg-amber-50 border-amber-200";
        st.className = "font-extrabold text-amber-800"; st.textContent = `Remaining: ${fmtPhp(diff)}`;
      } else {
        bar.className = "rounded-xl px-3 py-2 border flex flex-wrap items-center justify-between gap-2 text-xs bg-rose-50 border-rose-200";
        st.className = "font-extrabold text-rose-700"; st.textContent = `Overpaid by ${fmtPhp(Math.abs(diff))}`;
      }
    }

    // =========================================================================
    // SAVE TO SUPABASE (WITH SALES RETURN + AUTO-DEFECTIVE ROUTING)
    // =========================================================================
    function buildDbPayloads(header) {
      const baseTs = Date.now();
      const rows = [];
      let seq = 0;
      const isReturn = header.docType === "SALES RETURN";
      const isCollection = header.docType === "COLLECTION / AR";
      const sign = isReturn ? -1 : 1;

      const payBuckets = state.payments.filter(p => (Number(p.amount) || 0) > 0).map((p, i) => ({ ...p, remaining: round2(p.amount), idx: i + 1 }));
      const totalPayMethods = payBuckets.length;
      const firstPayFallback = state.payments[0] || createDefaultPayment(0);

      if (isCollection) {
        const particulars = $("inArParticulars").value.trim().toUpperCase() || "COLLECTION / AR PAYMENT";
        const arNotes = $("inArNotes").value.trim();
        (payBuckets.length ? payBuckets : [{ ...firstPayFallback, remaining: 0, idx: 1 }]).forEach(p => {
          seq++;
          rows.push({
            id: `cdsr_${baseTs}_${seq}_${Math.random().toString(36).slice(2, 6)}`,
            txn_ref: header.txnRef,
            sale_date: header.date, month: header.month, doc_type: header.docType, ref_si: header.refSi,
            qty: 0, brand: "COLLECTION / AR", model: particulars, grouped_model: particulars, color: "", imei: "", imei_key: "",
            cost: 0, branch: header.branch, si: header.si, tender_amount: round2(p.remaining),
            mop: p.mop, bank: p.bank || "", term: p.term || "", ref_no: p.refNo || "", card_last4: p.cardLast4 || "", down_payment: round2(p.downPayment || 0),
            titu_value: 0, titu_token: 0, compasia_token: 0, external_dscnt: 0, discount: 0, cross_sell: 0, others: 0, bank_discount: 0, sr_plus: 0,
            total: round2(p.remaining), srp: 0, promo: "COLLECTION / AR",
            customer: header.customer, fl: header.fl, notes: arNotes,
            status: "ACTIVE", void_reason: "", track_mode: "COLLECTION_AR", dr_link_status: "COLLECTION_AR",
            encoded_by_uid: `${state.activeUser?.name || "STAFF"} (${state.activeUser?.role || "STAFF"})`,
            created_at_ms: baseTs + seq
          });
        });
        return rows;
      }

      const sourceItems = isReturn
        ? [{
            trackMode: state.matchedReturnSale.trackMode || (state.matchedReturnSale.imeiKey ? "SERIALIZED" : "NON-SERIALIZED"),
            isFreebie: false,
            brand: state.matchedReturnSale.brand,
            model: state.matchedReturnSale.model,
            groupedModel: state.matchedReturnSale.groupedModel || state.matchedReturnSale.model,
            color: state.matchedReturnSale.color || "",
            imei: state.matchedReturnSale.imei || "",
            imeiKey: state.matchedReturnSale.imeiKey || "",
            qty: Math.abs(state.matchedReturnSale.qty) || 1,
            cost: Math.abs(state.matchedReturnSale.cost) || 0,
            srp: Math.abs(state.matchedReturnSale.srp) || 0,
            total: Math.abs(state.matchedReturnSale.total) || getTotalPaidForSaleRow(state.matchedReturnSale),
            lineNet: getTotalPaidForSaleRow(state.matchedReturnSale),
            discount: 0, bankDiscount: 0, externalDscnt: 0, tituValue: 0, tituToken: 0, compasiaToken: 0, srPlus: 0, crossSell: 0, others: 0,
            promo: isReasonDefective(header.returnReason) ? "SALES RETURN (DEFECTIVE)" : "SALES RETURN",
            notes: `RETURN REASON: ${header.returnReason}${isReasonDefective(header.returnReason) ? " [AUTO-ROUTED TO DEFECTIVE/RMA]" : ""}`,
            drLinkStatus: state.matchedReturnSale.drLinkStatus || (state.matchedReturnSale.imeiKey ? "DR_VERIFIED" : "NON_SERIALIZED")
          }]
        : state.cartItems;

      const paidItems = sourceItems.filter(it => !it.isFreebie && it.lineNet > 0);
      const zeroItems = sourceItems.filter(it => it.isFreebie || it.lineNet <= 0);
      let pIdx = 0;

      const makeRow = (item, o) => {
        seq++;
        return {
          id: `cdsr_${baseTs}_${seq}_${Math.random().toString(36).slice(2, 6)}`,
          txn_ref: header.txnRef,
          sale_date: header.date, month: header.month, doc_type: header.docType, ref_si: header.refSi,
          qty: o.qty * sign, brand: item.brand, model: item.model, grouped_model: item.groupedModel, color: item.color,
          imei: o.imei, imei_key: o.imeiKey, cost: round2(o.cost * sign),
          branch: header.branch, si: header.si, tender_amount: round2(o.tender * sign),
          mop: o.mop, bank: o.bank || "", term: o.term || "", ref_no: o.refNo || "", card_last4: o.cardLast4 || "", down_payment: round2(o.dp || 0),
          titu_value: o.isPrimary ? item.tituValue : 0, titu_token: o.isPrimary ? item.tituToken : 0, compasia_token: o.isPrimary ? item.compasiaToken : 0,
          external_dscnt: o.isPrimary ? item.externalDscnt : 0, discount: o.isPrimary ? item.discount : 0,
          cross_sell: o.isPrimary ? item.crossSell : 0, others: o.isPrimary ? item.others : 0,
          bank_discount: o.isPrimary ? item.bankDiscount : 0, sr_plus: o.isPrimary ? item.srPlus : 0,
          total: o.isPrimary ? round2(item.total * sign) : 0, srp: o.isPrimary ? item.srp : 0,
          promo: o.isPrimary ? item.promo : (o.splitTag || ""),
          customer: header.customer, fl: header.fl, notes: o.notes || "",
          status: "ACTIVE", void_reason: "", track_mode: o.trackMode, dr_link_status: o.drLinkStatus,
          encoded_by_uid: `${state.activeUser?.name || "STAFF"} (${state.activeUser?.role || "STAFF"})`,
          created_at_ms: baseTs + seq
        };
      };

      paidItems.forEach(item => {
        let itemRem = round2(item.lineNet);
        let first = true;
        while (itemRem > 0.005 && pIdx < payBuckets.length) {
          const pay = payBuckets[pIdx];
          if (pay.remaining <= 0.005) { pIdx++; continue; }
          const take = round2(Math.min(itemRem, pay.remaining));
          pay.remaining = round2(pay.remaining - take);
          itemRem = round2(itemRem - take);
          const tag = totalPayMethods > 1 ? `[SPLIT ${pay.idx}/${totalPayMethods}]` : "";
          if (first) {
            rows.push(makeRow(item, { isPrimary: true, qty: item.qty, imei: item.imei, imeiKey: item.imeiKey, cost: item.cost, tender: take, mop: pay.mop, bank: pay.bank, term: pay.term, refNo: pay.refNo, cardLast4: pay.cardLast4, dp: pay.downPayment, trackMode: item.trackMode, drLinkStatus: item.drLinkStatus, notes: [tag, item.notes].filter(Boolean).join(" ") }));
            first = false;
          } else {
            rows.push(makeRow(item, { isPrimary: false, qty: 0, imei: "", imeiKey: "", cost: 0, tender: take, mop: pay.mop, bank: pay.bank, term: pay.term, refNo: pay.refNo, cardLast4: pay.cardLast4, dp: 0, trackMode: "SPLIT_PAYMENT", drLinkStatus: "SPLIT_MOP", splitTag: `SPLIT (${pay.mop})`, notes: `${tag} Split balance for ${item.model}` }));
          }
          if (pay.remaining <= 0.005) pIdx++;
        }
      });

      zeroItems.forEach(item => {
        rows.push(makeRow(item, { isPrimary: true, qty: item.qty, imei: item.imei, imeiKey: item.imeiKey, cost: item.cost, tender: 0, mop: item.isFreebie ? "FREEBIE / 0 TENDER" : (firstPayFallback.mop || "CASH"), trackMode: item.trackMode, drLinkStatus: item.drLinkStatus, notes: [item.isFreebie ? "[FREEBIE]" : "[₱0 DUE]", item.notes].filter(Boolean).join(" ") }));
      });
      return rows;
    }

    async function saveDocumentToSupabase() {
      const date = $("inDate").value;
      const branch = getLockedUserBranch(state.activeUser) || $("inBranch").value.trim().toUpperCase();
      const si = $("inSi").value.trim().toUpperCase();
      const fl = registerFrontlinerName($("inFl").value, false);
      const customer = $("inCustomer").value.trim();
      let refSi = $("inRefSi").value.trim().toUpperCase();
      let returnReason = "";

      if (!date) { toast("Select Transaction Date."); return; }
      if (!si) { toast("Enter Document / Slip / SI #."); $("inSi").focus(); return; }
      if (!fl) { toast("Enter Frontliner (FL) name."); $("inFl").focus(); return; }
      if (state.docType === "RESERVATION SLIP" && !customer) { toast("Enter Customer Name for Reservation Slip."); $("inCustomer").focus(); return; }

      if (state.docType === "SALES RETURN") {
        if (!state.matchedReturnSale) {
          const found = lookupSoldTransactionForReturn();
          if (!found || !state.matchedReturnSale) {
            toast("⚠️ Look up and select a valid issued Sales Invoice # or Serial/IMEI first.");
            return;
          }
        }
        returnReason = $("inReturnReason").value.trim();
        if (!returnReason) {
          toast("⚠️ Return Reason / Remarks is REQUIRED before saving a Sales Return!");
          $("inReturnReason").focus();
          return;
        }
        refSi = state.matchedReturnSale.si || state.matchedReturnSale.txnRef;
      } else if (state.docType === "COLLECTION / AR") {
        if ((Number($("inArAmount").value) || 0) <= 0) { toast("Enter Amount Collected > ₱0.00."); return; }
      } else {
        const pendingModel = $("inModel").value.trim();
        if (!state.cartItems.length) {
          if (!pendingModel) { toast("Add at least 1 unit/item to cart or pull a Reservation Slip."); return; }
          if (!addCurrentItemToCart()) return;
        } else if (pendingModel) {
          toast("Click 'Add Item to Cart' (or Clear Item) for the item in Section 2 first.");
          return;
        }
      }

      const totals = getCartTotals();
      const tendered = round2(state.payments.reduce((s, p) => s + (Number(p.amount) || 0), 0));
      if (Math.abs(round2(totals.due - tendered)) > 0.01) {
        toast(`Payment mismatch! Due Today: ${fmtPhp(totals.due)}, Tendered: ${fmtPhp(tendered)}.`);
        return;
      }

      const txnRef = state.currentTxnRef || generateUniqueTxnRef(state.docType, branch, date);
      const month = monthFromYmd(date);
      const payloads = buildDbPayloads({ txnRef, date, month, docType: state.docType, refSi, branch, si, fl, customer, returnReason });
      if (!payloads.length) { toast("No rows to save."); return; }

      const btn = $("btnSaveReceipt"), lbl = $("btnSaveReceiptText");
      const origLbl = lbl.textContent;
      btn.disabled = true; lbl.textContent = `Saving (${txnRef})...`;

      const convertedReservationIds = [];

      try {
        if (state.docType === "SALES INVOICE" && state.pulledReservation) {
          const rsv = state.pulledReservation;
          const rsvIds = rsv.rows.map(r => r.id).filter(Boolean);
          for (const rid of rsvIds) {
            await supabaseRestFetch(`${SUPABASE_TABLE}?id=eq.${encodeURIComponent(rid)}`, {
              method: "PATCH",
              headers: { "Prefer": "return=minimal" },
              body: { status: "CONVERTED", ref_si: `${si} (${txnRef})` }
            });
            convertedReservationIds.push(rid);
          }
        }

        await supabaseRestFetch(SUPABASE_TABLE, {
          method: "POST",
          headers: { "Prefer": "return=minimal" },
          body: payloads
        });

        // Auto-route to Module 2 (Defective / RMA) if Sales Return reason contains "defective"
        let autoDefectiveRef = "";
        if (state.docType === "SALES RETURN" && state.matchedReturnSale && isReasonDefective(returnReason)) {
          const sold = state.matchedReturnSale;
          autoDefectiveRef = generateUniqueTxnRef("DEF", branch, date);
          await supabaseRestFetch("defective_units", {
            method: "POST",
            headers: { "Prefer": "return=minimal" },
            body: [{
              id: `def_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              txn_ref: autoDefectiveRef,
              reported_date: date,
              branch,
              exact_item_code: sold.model,
              grouped_model: sold.groupedModel || sold.model,
              imei: sold.imei || "",
              imei_key: sold.imeiKey || "",
              qty: Math.abs(sold.qty) || 1,
              issue_desc: `[Sales Return ${txnRef} / SI# ${sold.si}] ${returnReason}`,
              status: "DEFECTIVE - ON HAND",
              rma_ref: sold.si || txnRef,
              reported_by: state.activeUser?.name || fl,
              created_at_ms: Date.now()
            }]
          });
        }

        state.lastSavedRef = txnRef;
        state.lastSavedDocType = state.docType;
        $("lastSavedRefText").textContent = autoDefectiveRef ? `${txnRef} (Auto-logged Defective: ${autoDefectiveRef})` : txnRef;
        $("lastSavedBanner").classList.remove("hidden");
        $("lastSavedQuickActions").classList.toggle("hidden", state.docType !== "RESERVATION SLIP");

        await fetchSupabaseRows(false, true);
        if (autoDefectiveRef) {
          toast(`✅ Saved Sales Return (${txnRef}) & automatically sent unit to Defective/RMA (${autoDefectiveRef})!`);
        } else {
          toast(`✅ Saved ${state.docType} — Ref: ${txnRef}!`);
        }
        resetFormAfterSave();
      } catch (err) {
        if (convertedReservationIds.length) {
          for (const rid of convertedReservationIds) {
            await supabaseRestFetch(`${SUPABASE_TABLE}?id=eq.${encodeURIComponent(rid)}`, {
              method: "PATCH",
              headers: { "Prefer": "return=minimal" },
              body: { status: "ACTIVE", ref_si: "" }
            }).catch(() => {});
          }
          await fetchSupabaseRows(false, true);
        }

        if (err.status === 409 || err.code === "23505") {
          $("dupSaleDesc").textContent = "PostgreSQL Hardware Lock: One serialized IMEI in this cart is already active/sold. Any pulled reservation was safely restored to ACTIVE.";
          $("dupSaleModal").classList.remove("hidden");
        } else {
          toast("Save failed: " + (err.message || "SQL Error"));
        }
      } finally {
        btn.disabled = false; lbl.textContent = origLbl;
      }
    }

    function resetFormAfterSave() {
      clearPulledReservation();
      clearSalesReturnLookup();
      $("inCustomer").value = ""; $("inRefSi").value = "";
      $("inArParticulars").value = ""; $("inArAmount").value = "0.00"; $("inArNotes").value = "";
      state.cartItems = [];
      state.payments = [createDefaultPayment(0)];
      clearItemBuilderOnly();
      refreshCurrentTxnRef(state.docType !== "SALES INVOICE");
      if (state.docType === "SALES INVOICE") $("inSi").value = "";
      renderCartAndSyncPayments(true);
    }

    // =========================================================================
    // LIVE SUPABASE LEDGER + PULL BUTTONS + VOID / DELETE
    // =========================================================================
    function getFilteredRows() {
      const q = state.filterSearch.trim().toLowerCase();
      const effBr = getLockedUserBranch(state.activeUser) || state.filterBranch;
      return state.cloudRows.filter(r => {
        if (effBr !== "ALL" && r.branch !== effBr) return false;
        if (state.filterYear && rowYear(r) !== Number(state.filterYear)) return false;
        if (state.filterMonth !== "ALL" && r.month !== state.filterMonth) return false;
        if (state.filterDocType !== "ALL" && r.docType !== state.filterDocType) return false;
        if (state.filterStatus === "ACTIVE" && r.status === "VOIDED") return false;
        if (state.filterStatus === "OPEN_ONLY" && r.status !== "ACTIVE") return false;
        if (state.filterStatus === "VOIDED" && r.status !== "VOIDED") return false;
        if (q && !`${r.txnRef} ${r.date} ${r.branch} ${r.si} ${r.refSi} ${r.docType} ${r.model} ${r.imei} ${r.customer} ${r.fl} ${r.mop} ${r.notes}`.toLowerCase().includes(q)) return false;
        return true;
      });
    }

    function syncPosYearSelect() {
      const sel = $("fYear");
      if (!sel) return;
      const years = availableYears(state.cloudRows);
      const cur = Number(state.filterYear) || (window.JCT_YEAR || new Date().getFullYear());
      if (!years.includes(cur)) years.unshift(cur);
      sel.innerHTML = years.map(y => `<option value="${y}">${esc(y)}</option>`).join("");
      sel.value = String(cur);
    }

    function syncPosMonthSelect() {
      const sel = $("fMonth");
      if (!sel) return;
      state.filterYear = Number(state.filterYear) || (window.JCT_YEAR || new Date().getFullYear());
      MONTHS = monthLabels(state.filterYear);
      sel.innerHTML = `<option value="ALL">All Months (${esc(state.filterYear)})</option>` + MONTHS.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join("");
      sel.value = state.filterMonth;
    }

    function renderCloudLedger() {
      const visible = getFilteredRows();
      const effBr = getLockedUserBranch(state.activeUser) || state.filterBranch;
      const canVoid = hasPermission(state.activeUser, "pos_void");
      const canAr = hasPermission(state.activeUser, "pos_collection");
      const canSi = hasPermission(state.activeUser, "pos_invoice");
      $("ledgerCountBadge").textContent = `${fmtInt(visible.length)} rows`;

      let net = 0, gross = 0, units = 0, collections = 0, returnUnits = 0;
      const activeRsvRefs = new Set();

      state.cloudRows.forEach(r => {
        if (effBr !== "ALL" && r.branch !== effBr) return;
        if (state.filterYear && rowYear(r) !== Number(state.filterYear)) return;
        if (state.filterMonth !== "ALL" && r.month !== state.filterMonth) return;
        if (r.status === "VOIDED") return;
        net = round2(net + r.tenderAmount);
        if (r.status !== "CONVERTED" && r.docType !== "COLLECTION / AR") {
          gross = round2(gross + r.total);
          units += r.qty;
        }
        if (r.docType === "RESERVATION SLIP" && r.status === "ACTIVE") activeRsvRefs.add(r.txnRef || r.si);
        if (r.docType === "COLLECTION / AR") collections = round2(collections + r.tenderAmount);
        if (r.docType === "SALES RETURN") returnUnits += Math.abs(r.qty);
      });

      $("kpiNet").textContent = fmtPhp(net);
      $("kpiGrossSub").textContent = `Gross: ${fmtPhp(gross)}`;
      $("kpiUnits").textContent = fmtInt(units);
      $("kpiRowsSub").textContent = `${fmtInt(visible.length)} shown`;
      $("kpiReservations").textContent = fmtInt(activeRsvRefs.size);
      $("kpiCollections").textContent = fmtPhp(collections);
      $("kpiReturns").textContent = fmtInt(returnUnits);

      const docBadge = (dt, status) => {
        if (status === "CONVERTED") return `<span class="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[9px] font-extrabold">CONVERTED &rarr; SI</span>`;
        if (dt === "RESERVATION SLIP") return `<span class="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[9px] font-extrabold">📌 RESERVATION</span>`;
        if (dt === "COLLECTION / AR")  return `<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[9px] font-extrabold">💵 COLLECTION / AR</span>`;
        if (dt === "SALES RETURN")     return `<span class="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[9px] font-extrabold">↩️ RETURN</span>`;
        return `<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[9px] font-extrabold">🧾 INVOICE</span>`;
      };

      $("tCloudRows").innerHTML = visible.length ? visible.slice(0, 250).map(r => {
        const isVoid = r.status === "VOIDED";
        const isOpenRsv = r.status === "ACTIVE" && r.docType === "RESERVATION SLIP" && r.trackMode !== "SPLIT_PAYMENT";
        return `<tr class="${isVoid ? "bg-rose-50/50 line-through text-slate-400" : (r.status === "CONVERTED" ? "bg-slate-50 text-slate-500" : "hover:bg-slate-50")}">
          <td class="p-2.5">${esc(r.date)}</td>
          <td class="p-2.5">
            <div class="font-mono text-[10px] font-extrabold text-teal-800 select-all">${esc(r.txnRef || "—")}</div>
            <div class="mt-0.5">${docBadge(r.docType, r.status)}</div>
          </td>
          <td class="p-2.5 font-bold">${esc(r.branch)}</td>
          <td class="p-2.5 font-mono font-semibold">${esc(r.si)}${r.refSi ? `<div class="text-[9px] text-indigo-600">Ref: ${esc(r.refSi)}</div>` : ""}</td>
          <td class="p-2.5">
            <div class="font-mono font-bold text-indigo-700">${esc(r.model)}</div>
            ${r.docType === "SALES RETURN" && r.notes ? `<div class="text-[10px] text-rose-700 font-semibold truncate max-w-[200px]">${esc(r.notes)}</div>` : ""}
          </td>
          <td class="p-2.5 font-mono text-slate-600">${esc(r.imei || "—")}</td>
          <td class="p-2.5 text-right font-bold ${r.qty < 0 ? "text-rose-600" : ""}">${fmtInt(r.qty)}</td>
          <td class="p-2.5 text-right font-extrabold ${r.tenderAmount < 0 ? "text-rose-600" : "text-slate-900"}">${fmtPhp(r.tenderAmount)}</td>
          <td class="p-2.5">${esc(r.mop)}</td>
          <td class="p-2.5"><div>${esc(r.customer || "—")}</div><div class="text-[10px] text-slate-400">FL: ${esc(r.fl)}</div></td>
          <td class="p-2.5 text-right space-x-1">
            ${isOpenRsv && canAr ? `<button type="button" data-pullar="${esc(r.txnRef || r.si)}" class="pull-ar-btn px-2 py-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10px] font-extrabold cursor-pointer">&rarr; AR</button>` : ""}
            ${isOpenRsv && canSi ? `<button type="button" data-pullsi="${esc(r.txnRef || r.si)}" class="pull-si-btn px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[10px] font-extrabold cursor-pointer">&rarr; SI</button>` : ""}
            ${!isVoid && canVoid ? `<button type="button" data-voidid="${esc(r.id)}" class="void-btn px-2 py-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 text-[10px] font-bold cursor-pointer">Void</button>` : ""}
          </td>
        </tr>`;
      }).join("") : `<tr><td colspan="11" class="p-6 text-center text-slate-400 italic">No POS documents found.</td></tr>`;

      $("tCloudRows").querySelectorAll(".pull-ar-btn").forEach(b => b.addEventListener("click", () => {
        pullReservationByRef(b.dataset.pullar, "COLLECTION / AR");
        window.scrollTo({ top: 0, behavior: "smooth" });
      }));
      $("tCloudRows").querySelectorAll(".pull-si-btn").forEach(b => b.addEventListener("click", () => {
        pullReservationByRef(b.dataset.pullsi, "SALES INVOICE");
        window.scrollTo({ top: 0, behavior: "smooth" });
      }));
      $("tCloudRows").querySelectorAll(".void-btn").forEach(b => b.addEventListener("click", () => openVoidModal(b.dataset.voidid)));
    }

    function openVoidModal(id) {
      if (!hasPermission(state.activeUser, "pos_void")) { toast("You do not have permission to void POS entries."); return; }
      const row = state.cloudRows.find(r => r.id === id);
      if (!row) return;
      state.pendingVoidRow = row;
      $("voidModalDesc").textContent = `${row.txnRef || row.si} • ${row.docType} • ${row.branch} • ${row.model} (${fmtPhp(row.tenderAmount)})`;
      $("inVoidReason").value = "";
      const siblings = state.cloudRows.filter(r => r.status !== "VOIDED" && r.branch === row.branch && ((row.txnRef && r.txnRef === row.txnRef) || r.si === row.si));
      if (siblings.length > 1) {
        $("voidReceiptText").textContent = `Document ${row.txnRef || row.si} has ${siblings.length} rows.`;
        $("voidReceiptBanner").classList.remove("hidden");
      } else $("voidReceiptBanner").classList.add("hidden");
      $("voidModal").classList.remove("hidden");
    }

    async function confirmVoid(whole = false) {
      const r = state.pendingVoidRow;
      if (!r) return;
      const reason = $("inVoidReason").value.trim() || "Cancelled";
      const q = whole
        ? (r.txnRef
          ? `${SUPABASE_TABLE}?txn_ref=eq.${encodeURIComponent(r.txnRef)}&status=neq.VOIDED`
          : `${SUPABASE_TABLE}?branch=eq.${encodeURIComponent(r.branch)}&si=eq.${encodeURIComponent(r.si)}&status=neq.VOIDED`)
        : `${SUPABASE_TABLE}?id=eq.${encodeURIComponent(r.id)}`;
      try {
        await supabaseRestFetch(q, { method: "PATCH", headers: { "Prefer": "return=minimal" }, body: { status: "VOIDED", void_reason: reason, notes: "VOID: " + reason } });
        $("voidModal").classList.add("hidden");
        await fetchSupabaseRows(false, true);
        toast("Marked VOID & unlocked IMEI!");
      } catch (err) { toast("Void failed: " + err.message); }
    }

    async function confirmDeleteRow() {
      const r = state.pendingVoidRow;
      if (!r) return;
      try {
        await supabaseRestFetch(`${SUPABASE_TABLE}?id=eq.${encodeURIComponent(r.id)}`, { method: "DELETE" });
        $("voidModal").classList.add("hidden");
        await fetchSupabaseRows(false, true);
        toast("Row deleted from Supabase.");
      } catch (err) { toast("Delete failed: " + err.message); }
    }

    function exportCsv() {
      const rows = getFilteredRows().filter(r => r.status !== "VOIDED");
      if (!rows.length) { toast("No active rows to export."); return; }
      const csvCell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const lines = [MASTER_HEADERS.join(",")];
      rows.forEach(r => lines.push([
        r.txnRef, r.date, r.month, r.docType, r.status, r.qty, r.brand, r.model, r.color, r.imei, r.cost, r.branch, r.si, r.refSi,
        r.tenderAmount, r.mop, r.bank, r.term, r.refNo, r.cardLast4, r.downPayment, r.total, r.srp, r.promo, r.customer, r.fl, r.notes
      ].map(csvCell).join(",")));
      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `JCT_POS_${getManilaTodayStr()}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(`Exported ${fmtInt(rows.length)} POS rows!`);
    }

    // =========================================================================
    // BOOTSTRAP
    // =========================================================================
    async function initPosModule() {
      if (window.__JCT_POS_INIT__) return;
      window.__JCT_POS_INIT__ = true;
      refreshIcons();

      const ok = await initInheritedHomeSession();
      if (!ok) return;

      renderDynamicDropdowns();
      loadSavedFrontliners();

      const today = getManilaTodayStr();
      const currMonth = monthFromYmd(today);
      $("inDate").value = today;
      $("autoMonthBadge").textContent = currMonth;
      state.filterMonth = currMonth;
      state.filterYear = Number(String(today).slice(0, 4)) || state.filterYear;
      syncPosYearSelect();
      syncPosMonthSelect();

      state.payments = [createDefaultPayment(0)];
      if (hasPermission(state.activeUser, "pos_reservation")) setDocumentType("RESERVATION SLIP");
      else applyPosPermissions();

      // Hydrate from sessionStorage immediately (~0.2s), then sync fresh in background
      hydratePosFromSessionCache();

      window.addEventListener("pagehide", () => stampAccessTimeOut(true));
      window.addEventListener("beforeunload", () => stampAccessTimeOut(true));
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && state.accessSessionId) sendAccessHeartbeat(); });

      $("btnSignOut").addEventListener("click", handleSignOutToHome);
      document.querySelectorAll(".doc-type-btn").forEach(b => b.addEventListener("click", () => setDocumentType(b.dataset.doctype)));
      document.querySelectorAll(".track-btn").forEach(b => b.addEventListener("click", () => setTrackMode(b.dataset.track)));
      $("btnToggleFreebie").addEventListener("click", () => setFreebieMode(!state.isFreebieMode));
      $("inImei").addEventListener("input", handleImeiInput);
      $("btnClearImei").addEventListener("click", () => { $("inImei").value = ""; handleImeiInput(); $("inImei").focus(); });

      // Sales Return Lookup & Reason listeners
      $("btnLookupSoldTxn").addEventListener("click", lookupSoldTransactionForReturn);
      $("inRetLookupSi").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); lookupSoldTransactionForReturn(); } });
      $("inRetLookupImei").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); lookupSoldTransactionForReturn(); } });
      $("inRetLookupImei").addEventListener("input", () => {
        if (normalizeImeiKey($("inRetLookupImei").value).length >= 15) lookupSoldTransactionForReturn();
      });
      $("btnClearReturnLookup").addEventListener("click", clearSalesReturnLookup);
      $("inReturnReason").addEventListener("input", updateReturnDefectiveBadge);
      document.querySelectorAll(".ret-qreason-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          const prefix = btn.dataset.qreason || "";
          const cur = $("inReturnReason").value.trim();
          $("inReturnReason").value = cur && !cur.startsWith(prefix.trim()) ? `${prefix}${cur}` : prefix;
          updateReturnDefectiveBadge();
          $("inReturnReason").focus();
        });
      });

      $("btnCopyTxnRef").addEventListener("click", () => copyTextSafe(state.currentTxnRef, `Copied ${state.currentTxnRef}!`));
      $("btnRegenTxnRef").addEventListener("click", () => { refreshCurrentTxnRef(state.docType !== "SALES INVOICE"); toast(`Fresh Ref#: ${state.currentTxnRef}`); });
      $("btnAutoDocNo").addEventListener("click", () => {
        if (!state.currentTxnRef) refreshCurrentTxnRef(false);
        $("inSi").value = state.currentTxnRef.replace(/^JCT-/, "");
      });
      $("btnCopyLastRef").addEventListener("click", () => copyTextSafe(state.lastSavedRef, `Copied ${state.lastSavedRef}!`));
      $("btnQuickPullToAr").addEventListener("click", () => pullReservationByRef(state.lastSavedRef, "COLLECTION / AR"));
      $("btnQuickPullToSi").addEventListener("click", () => pullReservationByRef(state.lastSavedRef, "SALES INVOICE"));
      $("selActiveReservation").addEventListener("change", e => { if (e.target.value) pullReservationByRef(e.target.value); });
      $("btnPullRsvNow").addEventListener("click", () => pullReservationByRef($("inPullRsvRef").value || $("selActiveReservation").value));
      $("btnClearPulledRsv").addEventListener("click", clearPulledReservation);

      $("inDate").addEventListener("change", e => { $("autoMonthBadge").textContent = monthFromYmd(e.target.value); refreshCurrentTxnRef(state.docType !== "SALES INVOICE"); });
      $("inBranch").addEventListener("change", () => { try { localStorage.setItem("CLOUD_DSR_BRANCH", $("inBranch").value); } catch (_) {} refreshCurrentTxnRef(state.docType !== "SALES INVOICE"); });
      $("inArAmount").addEventListener("input", () => { if (state.payments.length === 1) state.payments[0].amount = round2(Number($("inArAmount").value) || 0); renderPaymentsList(); });

      $("inFl").addEventListener("focus", () => { renderFlDropdown(false); $("flDropdown").classList.remove("hidden"); });
      $("inFl").addEventListener("input", () => { renderFlDropdown(false); $("flDropdown").classList.remove("hidden"); });
      $("inFl").addEventListener("change", () => { if ($("inFl").value.trim()) registerFrontlinerName($("inFl").value, true); });
      $("btnToggleFlMenu").addEventListener("click", () => {
        if ($("flDropdown").classList.contains("hidden")) { renderFlDropdown(true); $("flDropdown").classList.remove("hidden"); }
        else $("flDropdown").classList.add("hidden");
      });
      document.addEventListener("click", e => { if ($("flFieldWrap") && !$("flFieldWrap").contains(e.target)) $("flDropdown").classList.add("hidden"); });
      $("btnClearAllFls").addEventListener("click", () => {
        const btn = $("btnClearAllFls");
        if (!btn.dataset.armed) {
          btn.dataset.armed = "1";
          btn.textContent = "Confirm Blank?";
          btn.className = "px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9px] font-bold uppercase cursor-pointer";
          setTimeout(() => {
            delete btn.dataset.armed;
            btn.textContent = "Clear List";
            btn.className = "px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[9px] font-bold uppercase cursor-pointer";
          }, 3500);
          return;
        }
        delete btn.dataset.armed;
        btn.textContent = "Clear List";
        btn.className = "px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[9px] font-bold uppercase cursor-pointer";
        state.localFls.clear();
        localStorage.removeItem(SAVED_FL_KEY);
        rebuildKnownFrontliners();
        renderFlDropdown(true);
        toast("Cleared local Frontliner list.");
      });

      $("btnOpenEod").addEventListener("click", openEodModal);
      $("btnCloseEod").addEventListener("click", () => $("eodModal").classList.add("hidden"));
      $("btnCancelEod").addEventListener("click", () => $("eodModal").classList.add("hidden"));
      $("eodDate").addEventListener("change", () => computeAndRenderEodSummary(true));
      $("eodBranch").addEventListener("change", () => computeAndRenderEodSummary(true));
      $("eodActualCash").addEventListener("input", recalcEodCashVariance);
      $("btnCopyEodViber").addEventListener("click", copyEodSummaryForViber);
      $("btnSubmitEod").addEventListener("click", submitEodReportToSupabase);

      attachPosSkuDropdown();
      document.querySelectorAll(".calc-field").forEach(i => i.addEventListener("input", recalculateLineTotals));
      $("inQty").addEventListener("input", recalculateLineTotals);
      $("inLineNet").addEventListener("input", () => { state.manualLineNetOverride = true; });
      $("btnToggleDiscounts").addEventListener("click", () => $("discountsDrawer").classList.toggle("hidden"));
      $("btnAddToCart").addEventListener("click", addCurrentItemToCart);
      $("btnClearItemBuilder").addEventListener("click", clearItemBuilderOnly);
      $("btnNewReceipt").addEventListener("click", resetFormAfterSave);

      $("btnAddPaymentRow").addEventListener("click", () => {
        const rem = Math.max(0, round2(getCartTotals().due - state.payments.reduce((s, p) => s + (Number(p.amount) || 0), 0)));
        const secondMop = state.mops[1]?.name || "CREDIT CARD";
        state.payments.push(createDefaultPayment(rem, secondMop));
        renderPaymentsList();
      });
      $("btnSaveReceipt").addEventListener("click", saveDocumentToSupabase);

      $("btnRefreshLedger").addEventListener("click", () => fetchSupabaseRows(true, false));
      $("btnReloadCatalog").addEventListener("click", () => load2026DeliveryCatalog(true));
      $("btnExportMasterCsv").addEventListener("click", exportCsv);

      $("fBranch").addEventListener("change", e => { if (!getLockedUserBranch(state.activeUser)) { state.filterBranch = e.target.value; renderCloudLedger(); } });
      $("fMonth").addEventListener("change", e => { state.filterMonth = e.target.value; renderCloudLedger(); });
      $("fYear").addEventListener("change", e => {
        state.filterYear = Number(e.target.value) || (window.JCT_YEAR || new Date().getFullYear());
        state.filterMonth = "ALL";
        syncPosMonthSelect();
        renderCloudLedger();
      });
      $("fDocType").addEventListener("change", e => { state.filterDocType = e.target.value; renderCloudLedger(); });
      $("fStatus").addEventListener("change", e => { state.filterStatus = e.target.value; renderCloudLedger(); });
      $("fSearch").addEventListener("input", debounce(e => { state.filterSearch = e.target.value; renderCloudLedger(); }, 180));

      $("btnCloseVoidModal").addEventListener("click", () => $("voidModal").classList.add("hidden"));
      $("btnCancelVoid").addEventListener("click", () => $("voidModal").classList.add("hidden"));
      $("btnConfirmVoid").addEventListener("click", () => confirmVoid(false));
      $("btnVoidWholeReceipt").addEventListener("click", () => confirmVoid(true));
      $("btnPermDelete").addEventListener("click", confirmDeleteRow);
      $("btnCloseDupSale").addEventListener("click", () => $("dupSaleModal").classList.add("hidden"));

      await Promise.all([fetchSupabaseRows(false, false), load2026DeliveryCatalog(false)]);
      refreshCurrentTxnRef(state.docType !== "SALES INVOICE");
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initPosModule);
    else initPosModule();
