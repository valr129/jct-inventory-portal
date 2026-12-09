// js/home-pin-reset.js — Standalone Staff PIN Reset Request Modal + Admin Approve/Cancel Modal
// Phase 1 Hardened: Generates 6-digit temporary PINs & works with PIN-less admin_list_users
window.JCTPinReset = (() => {
  const modState = {
    requests: [],
    adminUsers: [],
    activeRequest: null,
    lastApprovedInfo: null,
    autoReturnTimer: null,
    wired: false
  };

  function showInlineError(msg) {
    const el = $("prInlineError");
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("hidden", !msg);
  }

  function resetRequestModalUi() {
    if (modState.autoReturnTimer) {
      clearTimeout(modState.autoReturnTimer);
      modState.autoReturnTimer = null;
    }
    const btn = $("btnSubmitResetRequest");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Submit Request";
    }
    const statusEl = $("pinResetStatus");
    if (statusEl) {
      statusEl.innerHTML = "";
      statusEl.classList.add("hidden");
    }
    if ($("inResetName")) $("inResetName").value = "";
    if ($("inResetBranch")) $("inResetBranch").value = "ALL";
    if ($("inResetNote")) $("inResetNote").value = "";
  }

  function openRequestModal(branches = []) {
    resetRequestModalUi();
    const sel = $("inResetBranch");
    if (sel) {
      const names = (Array.isArray(branches) ? branches : [])
        .map(b => (typeof b === "string" ? b : b?.name))
        .filter(Boolean);
      sel.innerHTML = `<option value="ALL">All Branches</option>` +
        names.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
    }
    $("pinGateModal")?.classList.add("hidden");
    $("pinResetRequestModal")?.classList.remove("hidden");
    refreshIcons();
    setTimeout(() => $("inResetName")?.focus(), 60);
  }

  function closeRequestModal() {
    resetRequestModalUi();
    $("pinResetRequestModal")?.classList.add("hidden");
    $("pinGateModal")?.classList.remove("hidden");
    setTimeout(() => $("inStaffPin")?.focus(), 60);
  }

  function generateUniquePinCandidate() {
    const blocked = new Set(["123456", "000000", "111111", "222222", "654321"]);
    for (let i = 0; i < 40; i++) {
      const buf = new Uint32Array(1);
      if (window.crypto?.getRandomValues) window.crypto.getRandomValues(buf);
      else buf[0] = Math.floor(Math.random() * 900000);
      const pin = String(100000 + (buf[0] % 900000));
      if (!blocked.has(pin)) return pin;
    }
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  async function submitStaffRequest() {
    const name = ($("inResetName")?.value || "").trim().toUpperCase();
    const branch = $("inResetBranch")?.value || "ALL";
    const note = ($("inResetNote")?.value || "").trim();
    if (name.length < 2) {
      toast("Please enter your full name.");
      $("inResetName")?.focus();
      return;
    }

    const btn = $("btnSubmitResetRequest");
    if (btn) { btn.disabled = true; btn.textContent = "Submitting..."; }
    try {
      const { data } = await sbFetch("rpc/submit_pin_reset_request", {
        method: "POST",
        body: { p_staff_name: name, p_branch: branch, p_contact_note: note }
      });
      const ref = data?.txn_ref || "SUBMITTED";
      const statusEl = $("pinResetStatus");
      if (statusEl) {
        statusEl.innerHTML = `
          <div class="rounded-xl px-3 py-2.5 bg-emerald-50 border border-emerald-200 space-y-1.5">
            <p class="text-[11px] text-emerald-900 font-bold">✅ Request <span class="font-mono">${esc(ref)}</span> submitted! Returning to Sign In...</p>
            <button id="btnBackToSignInNow" type="button" class="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-extrabold cursor-pointer">
              Back to Sign In Now
            </button>
          </div>`;
        statusEl.classList.remove("hidden");
        $("btnBackToSignInNow")?.addEventListener("click", closeRequestModal);
      }
      if (btn) btn.textContent = "Submitted!";
      toast(`PIN reset request (${ref}) submitted!`);

      if (modState.autoReturnTimer) clearTimeout(modState.autoReturnTimer);
      modState.autoReturnTimer = setTimeout(() => {
        closeRequestModal();
      }, 2200);
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = "Submit Request"; }
      toast("Reset request failed: " + (err.message || "Run Query 10 in Supabase first"));
    }
  }

  async function loadPendingForAdmin(activeUser) {
    if (!isAdminOnly(activeUser) || !activeUser?.pin) { modState.requests = []; return []; }
    try {
      const { data } = await sbFetch("rpc/admin_list_pin_reset_requests", {
        method: "POST",
        body: { p_admin_pin: activeUser.pin, p_status: "PENDING" }
      });
      modState.requests = Array.isArray(data) ? data : [];
    } catch (_) { modState.requests = []; }
    return modState.requests;
  }

  function buildNotificationCards(activeUser) {
    if (!isAdminOnly(activeUser)) return [];
    const locked = getLockedUserBranch(activeUser);
    return modState.requests
      .filter(r => !locked || r.branch === "ALL" || r.branch === locked)
      .map(r => ({
        nid: `pin_req_${r.id}`,
        pinRequestId: r.id,
        category: "PIN_RESET",
        transferId: "",
        badge: "🔑 PIN RESET",
        badgeCls: "bg-indigo-600 text-white",
        cardCls: "bg-indigo-50/85 border-indigo-300 hover:border-indigo-500",
        title: `${r.txn_ref} • ${r.staff_name} (${r.branch})`,
        sub: `${r.matched_user_id ? `Matched: ${r.matched_user_name}` : "Select staff account"} • Click to Approve or Cancel`
      }));
  }

  function syncBranchMismatchHint() {
    const hint = $("prBranchMismatchHint"), sel = $("prTargetUserSelect"), req = modState.activeRequest;
    if (!hint || !sel || !req) return;
    const u = modState.adminUsers.find(x => Number(x.id) === Number(sel.value));
    if (u && req.branch !== "ALL" && u.branch !== "ALL" && u.branch !== req.branch) {
      hint.textContent = `⚠️ Request branch is "${req.branch}", while ${u.name} is assigned to "${u.branch}".`;
      hint.classList.remove("hidden");
    } else {
      hint.classList.add("hidden");
    }
  }

  async function openInspectModal(requestId, activeUser) {
    const req = modState.requests.find(r => String(r.id) === String(requestId));
    if (!req) { toast("PIN reset request not found or already resolved."); return; }
    modState.activeRequest = req;
    modState.lastApprovedInfo = null;
    showInlineError("");

    $("prFormView")?.classList.remove("hidden");
    $("prSuccessView")?.classList.add("hidden");
    $("btnPrCancelReq")?.classList.remove("hidden");
    $("btnPrApproveReq")?.classList.remove("hidden");
    if ($("btnPrCloseFooter")) $("btnPrCloseFooter").textContent = "Close";

    $("prModalRefBadge").textContent = req.txn_ref;
    $("prStaffName").textContent = req.staff_name;
    $("prBranch").textContent = req.branch;
    $("prCreatedAt").textContent = req.created_at
      ? new Date(req.created_at).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" })
      : "—";

    if (req.contact_note) { $("prNoteText").textContent = req.contact_note; $("prNoteBox").classList.remove("hidden"); }
    else $("prNoteBox").classList.add("hidden");

    $("prRemarksInput").value = "";
    $("prRemarksInput").classList.remove("ring-2", "ring-rose-500", "border-rose-500");
    $("pinResetInspectModal").classList.remove("hidden");
    refreshIcons();

    try {
      const { data } = await sbFetch("rpc/admin_list_users", { method: "POST", body: { p_admin_pin: activeUser.pin } });
      if (Array.isArray(data)) modState.adminUsers = data;
    } catch (_) {}

    const users = modState.adminUsers;
    let matchId = req.matched_user_id || 0;
    if (!matchId && users.length) {
      const f = users.find(u => String(u.name || "").toUpperCase() === req.staff_name) ||
                users.find(u => String(u.name || "").toUpperCase().includes(req.staff_name));
      if (f) matchId = f.id;
    }

    $("prMatchBadge").className = matchId ? "font-extrabold text-emerald-700" : "font-extrabold text-amber-700";
    $("prMatchBadge").textContent = matchId ? "✅ Matched Account" : "⚠️ Pick Account Below";

    $("prTargetUserSelect").innerHTML = `<option value="">-- Select Staff Account in pos_users --</option>` +
      users.map(u => `<option value="${esc(u.id)}" ${Number(u.id) === Number(matchId) ? "selected" : ""}>${esc(u.name)} • ${esc(u.branch)} (${esc(u.role)})${u.is_active ? "" : " [INACTIVE]"}</option>`).join("");

    const pinInp = $("prNewPinInput");
    if (pinInp) {
      pinInp.maxLength = 8;
      pinInp.placeholder = "6-8 digits";
      pinInp.value = generateUniquePinCandidate();
    }
    syncBranchMismatchHint();
  }

  async function resolveActiveRequest(action, activeUser, onResolved) {
    const req = modState.activeRequest;
    if (!req || !activeUser?.pin) return;
    showInlineError("");

    const remEl = $("prRemarksInput");
    const remarks = (remEl?.value || "").trim();
    const targetUserId = Number($("prTargetUserSelect")?.value) || 0;
    const newPin = ($("prNewPinInput")?.value || "").trim();

    if (action === "CANCEL" && !remarks) {
      remEl?.classList.add("ring-2", "ring-rose-500", "border-rose-500");
      remEl?.focus();
      showInlineError("⚠️ Please enter a reason in the Remarks box before cancelling.");
      return;
    }
    if (action === "APPROVE") {
      if (!targetUserId) { showInlineError("⚠️ Select a staff account in pos_users."); $("prTargetUserSelect")?.focus(); return; }
      if (!/^[0-9]{6,8}$/.test(newPin)) { showInlineError("⚠️ Temporary PIN must be 6 to 8 numeric digits."); $("prNewPinInput")?.focus(); return; }
    }

    const btnAppr = $("btnPrApproveReq"), btnCanc = $("btnPrCancelReq");
    if (btnAppr) btnAppr.disabled = true;
    if (btnCanc) btnCanc.disabled = true;

    try {
      const { data } = await sbFetch("rpc/admin_resolve_pin_reset_request", {
        method: "POST",
        body: {
          p_admin_pin: activeUser.pin,
          p_request_id: req.id,
          p_action: action,
          p_target_user_id: action === "APPROVE" ? targetUserId : null,
          p_new_pin: action === "APPROVE" ? newPin : null,
          p_remarks: remarks
        }
      });

      if (action === "APPROVE" && data?.updated_self) {
        activeUser.pin = newPin;
        writeCachedPinUser(newPin, activeUser);
        try {
          const updatedSess = JSON.stringify({ ...activeUser, verifiedAt: Date.now() });
          if (localStorage.getItem(SESSION_STORAGE_KEY)) localStorage.setItem(SESSION_STORAGE_KEY, updatedSess);
          else sessionStorage.setItem(SESSION_STORAGE_KEY, updatedSess);
        } catch (_) {}
      }

      modState.requests = modState.requests.filter(r => String(r.id) !== String(req.id));
      if (typeof onResolved === "function") onResolved();

      if (action === "CANCEL") {
        $("pinResetInspectModal").classList.add("hidden");
        toast(`❌ PIN reset request (${req.txn_ref}) cancelled.`);
        return;
      }

      modState.lastApprovedInfo = {
        name: data?.user_name || req.staff_name,
        branch: data?.user_branch || req.branch,
        pin: newPin,
        ref: req.txn_ref
      };
      $("prSuccessSub").textContent = `${modState.lastApprovedInfo.name} (${modState.lastApprovedInfo.branch}) • Ref ${req.txn_ref}`;
      $("prSuccessPinDisplay").textContent = newPin;
      $("prFormView")?.classList.add("hidden");
      $("prSuccessView")?.classList.remove("hidden");
      btnCanc?.classList.add("hidden");
      btnAppr?.classList.add("hidden");
      if ($("btnPrCloseFooter")) $("btnPrCloseFooter").textContent = "Done";
      copyTextSafe(newPin, `✅ Approved! Temporary PIN ${newPin} copied to clipboard.`);
    } catch (err) {
      showInlineError("❌ " + (err.message || "Could not resolve request"));
    } finally {
      if (btnAppr) btnAppr.disabled = false;
      if (btnCanc) btnCanc.disabled = false;
    }
  }

  function wireEvents(getActiveUser, onResolved) {
    if (modState.wired) return;
    modState.wired = true;

    $("btnCloseResetModal")?.addEventListener("click", closeRequestModal);
    $("btnCancelReset")?.addEventListener("click", closeRequestModal);
    $("btnSubmitResetRequest")?.addEventListener("click", submitStaffRequest);
    $("inResetName")?.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); submitStaffRequest(); }
    });

    const closeInspect = () => $("pinResetInspectModal")?.classList.add("hidden");
    $("btnClosePinResetModal")?.addEventListener("click", closeInspect);
    $("btnPrCloseFooter")?.addEventListener("click", closeInspect);
    $("prTargetUserSelect")?.addEventListener("change", syncBranchMismatchHint);
    $("btnPrGeneratePin")?.addEventListener("click", () => { $("prNewPinInput").value = generateUniquePinCandidate(); });
    $("prRemarksInput")?.addEventListener("input", e => {
      e.target.classList.remove("ring-2", "ring-rose-500", "border-rose-500");
      showInlineError("");
    });
    document.querySelectorAll(".pr-chip-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        if ($("prRemarksInput")) {
          $("prRemarksInput").value = btn.dataset.prchip || "";
          $("prRemarksInput").classList.remove("ring-2", "ring-rose-500", "border-rose-500");
          showInlineError("");
        }
      });
    });
    $("btnPrCancelReq")?.addEventListener("click", () => resolveActiveRequest("CANCEL", getActiveUser(), onResolved));
    $("btnPrApproveReq")?.addEventListener("click", () => resolveActiveRequest("APPROVE", getActiveUser(), onResolved));
    $("btnPrCopyPinOnly")?.addEventListener("click", () => {
      if (modState.lastApprovedInfo) copyTextSafe(modState.lastApprovedInfo.pin, "PIN copied!");
    });
    $("btnPrCopyViberMsg")?.addEventListener("click", () => {
      const info = modState.lastApprovedInfo;
      if (!info) return;
      copyTextSafe(
        `🔑 JCT Portal Temporary PIN\nStaff: ${info.name} (${info.branch})\nNew PIN: ${info.pin}\nRef: ${info.ref}\nPlease sign in at the JCT Command Hub.`,
        "Viber handover message copied!"
      );
    });
  }

  return {
    openRequestModal,
    closeRequestModal,
    submitStaffRequest,
    loadPendingForAdmin,
    buildNotificationCards,
    openInspectModal,
    wireEvents
  };
})();