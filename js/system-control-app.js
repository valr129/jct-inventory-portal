// =========================================================================
// CONFIG — MODULE 5: SYSTEM CONTROL (PHASE 1 HARDENED & MULTI-YEAR SAFE)
// =========================================================================
const CACHE_SYS_LOOKUPS_KEY = "JCT_CACHE_SYS_LOOKUPS_" + (window.JCT_YEAR || new Date().getFullYear());
const DEFAULT_BRANCHES = (window.JCT_DEFAULTS && window.JCT_DEFAULTS.BRANCHES) || ["SES MEGA","SES GC","AYALA","SES CALOOCAN","TMEI MEGA","TMEI GC","ONLINE","SPS SAN PEDRO"];
const DEFAULT_MOPS = (window.JCT_DEFAULTS && window.JCT_DEFAULTS.MOPS) || ["CASH","CREDIT CARD","DEBIT CARD","GCASH","MAYA","QRPH","HOME CREDIT","SALMON / BILLEASE","BANK TRANSFER","CHECK / VOUCHER","FREEBIE / 0 TENDER"];
const DEFAULT_BRANDS = (window.JCT_DEFAULTS && window.JCT_DEFAULTS.BRANDS) || ["SAMSUNG CLPHONES","SAMSUNG TABLETS","SAMSUNG WEARABLES","SAMSUNG ACCS","SAMSUNG CARE+","PRE-ORDER","MULTI-BRAND","FREEBIE / FOC","COLLECTION / AR"];

const ACCESS_TREE_MODULES = [
  {
    id: "mod_overview",
    label: "1. Overview",
    items: [
      { key: "ov_dashboard", label: "Executive Sales & Stockflow Dashboard" },
      { key: "ov_tracker",   label: "Live Unit & IMEI Lifecycle Tracker" }
    ]
  },
  {
    id: "mod_inventory",
    label: "2. Inventory Control",
    items: [
      { key: "inv_soh",              label: "SOH & All-Branch Matrix" },
      { key: "inv_req_transfer",     label: "Request Stock Transfer" },
      { key: "inv_approve_transfer", label: "Approve / Reject Stock Transfers (Broadcast Notif)" },
      { key: "inv_receive_transfer", label: "Confirm Receipt of In-Transit Transfers" },
      { key: "inv_pcount",           label: "P.Count (Excel Upload)" },
      { key: "inv_compare",          label: "P.Count vs. SOH Reconciliation" },
      { key: "inv_age",              label: "Age Tracker (FIFO & Near 6-Mo)" },
      { key: "inv_defective",        label: "Defective / RMA Units" },
      { key: "inv_item_upload",      label: "Batch Upload New Items (Excel)" }
    ]
  },
  {
    id: "mod_po",
    label: "3. Purchase Order",
    items: [
      { key: "po_view",    label: "View POs, Deliveries & SKU Cross-Check" },
      { key: "po_create",  label: "+ New PO (Manual & Excel/PDF Import)" },
      { key: "po_receive", label: "+ Receive Delivery" }
    ]
  },
  {
    id: "mod_pos",
    label: "4. POS",
    items: [
      { key: "pos_reservation", label: "1. Reservation Slip" },
      { key: "pos_collection",  label: "2. Collection / AR" },
      { key: "pos_invoice",     label: "3. Sales Invoice" },
      { key: "pos_return",      label: "4. Sales Return" },
      { key: "pos_eod",         label: "EOD Summary & Z-Reading" },
      { key: "pos_void",        label: "Void / Delete POS Entries" }
    ]
  },
  {
    id: "mod_home",
    label: "5. Home Dashboard",
    items: [
      { key: "home_bulletins", label: "Store Bulletins (Post / Edit / Archive)" },
      { key: "home_links",     label: "Portal Links Editor" }
    ]
  }
];

const ALL_TREE_PERMISSION_KEYS = ACCESS_TREE_MODULES.flatMap(m => m.items.map(i => i.key));
// Retired keys are kept out of the tree. A leftover value is stripped and can
// never grant access again.
const RETIRED_TREE_KEYS = Object.freeze(["sys_owner_tables", "sys_master_setup", "sys_admin"]);
const NORMAL_TREE_PERMISSION_KEYS = ALL_TREE_PERMISSION_KEYS.filter(
  k => !RETIRED_TREE_KEYS.includes(k)
);
// "ALL" now covers every normal module; the retired keys are no longer part of
// the tree, so the bulk toggle uses the same list.
const BULK_ALL_TREE_KEYS = NORMAL_TREE_PERMISSION_KEYS;

function formatAccessSummary(mods) {
  const arr = parseAllowedModules(mods);
  if (arr.includes("ALL")) return "ALL (Full Access)";
  const valid = arr.filter(k => NORMAL_TREE_PERMISSION_KEYS.includes(k));
  const hasAllNormal = NORMAL_TREE_PERMISSION_KEYS.every(k => valid.includes(k));
  if (hasAllNormal) return "ALL (Full Access)";
  return `${valid.length} permission${valid.length === 1 ? "" : "s"}`;
}

// Active POS ledger table resolved dynamically via window.jctYearReady
let DSR_KEY = window.JCT_DSR_TABLE || window.JCT_DSR_FALLBACK || "dsr";

const state = {
  activeUser: null,
  activeTableKey: DSR_KEY,
  rows: [],
  dirtyMap: Object.create(null),
  searchQuery: "",
  extraFilter: "ALL",
  branches: [...DEFAULT_BRANCHES],
  mops: [...DEFAULT_MOPS],
  brands: [...DEFAULT_BRANDS],
  modalMode: "CREATE",
  modalPk: null,
  armedDeletePk: "",
  armedBulkDelete: false,
  armedRestore: false,
  selectedPks: new Set()
};

// =========================================================================
// OWNER-ONLY VISIBILITY FOR GROUP 1 & GROUP 3
// =========================================================================
function isOwnerUserRow(u) {
  return isOwnerAccount(u);
}

function isPrimaryOwner() {
  return isOwnerUserRow(state.activeUser);
}

// The Owner edits every tree. An EXECUTIVE edits every tree except the Owner
// account. ADMIN/MANAGER/STAFF never open System Control.
function canEditAccessTreeFor(targetRow) {
  if (isPrimaryOwner()) return true;
  if (isOwnerUserRow(targetRow)) return false;
  return canManageUserAccessTrees(state.activeUser);
}

// Mirrors verify_user_admin_pin_internal: Owner and EXECUTIVE only.
function canReadUserAdminList(activeUser) {
  return canManageUserAccessTrees(activeUser);
}

function canAccessSystemControl() {
  return canAccessSystemControlUser(state.activeUser);
}

function getVisibleTableSchemas() {
  const all = getTableSchemas();
  const filtered = {};
  Object.entries(all).forEach(([k, cfg]) => {
    const group = String(cfg.group || "");
    const category = group.startsWith("2.") ? "master" : "owner";
    if (!hasSystemControlGroupAccess(state.activeUser, category)) return;
    // pos_users is served by an admin RPC, not a public table. Hide it from
    // accounts the RPC would reject so they never see a silent empty grid.
    if (k === "pos_users" && !canReadUserAdminList(state.activeUser)) return;
    filtered[k] = cfg;
  });
  return filtered;
}

// =========================================================================
// BRANCH SCOPE FOR SYSTEM CONTROL
// -------------------------------------------------------------------------
// A branch-locked user may only see/manage rows for their own branch. This
// mirrors getLockedUserBranch() in the other dashboards, where the same lock
// already applies to sales, inventory, PO and EOD screens.
// =========================================================================
const BRANCH_SCOPE_RULES = Object.freeze({
  stock_transfers:    { columns: ["from_branch", "to_branch"] },
  physical_counts:    { columns: ["branch"] },
  defective_units:    { columns: ["branch"] },
  purchase_orders:    { columns: ["branch"] },
  deliveries_received:{ columns: ["branch"] },
  eod_reports:        { columns: ["branch"] },
  pos_users:          { columns: ["branch"] },
  pos_frontliners:    { columns: ["primary_branch"] },
  pos_announcements:  { columns: ["target_branch"], includeAll: true },
  site_access_logs:   { columns: ["branch"] }
});

function getSystemControlLockedBranch() {
  return getLockedUserBranch(state.activeUser);
}

function getBranchScopeRule(tableKey) {
  if (tableKey === DSR_KEY) return { columns: ["branch"] };
  return BRANCH_SCOPE_RULES[tableKey] || null;
}

function isBranchScopedColumn(tableKey, colKey) {
  const rule = getBranchScopeRule(tableKey);
  return Boolean(rule && rule.columns.includes(colKey));
}

function rowMatchesLockedBranch(tableKey, row, locked) {
  if (!locked) return true;
  const rule = getBranchScopeRule(tableKey);
  if (!rule) return true;
  return rule.columns.some(col => {
    const v = String(row?.[col] || "").trim().toUpperCase();
    return v === locked || (rule.includeAll && v === "ALL");
  });
}

function buildScopedTableReadPath(tableKey, cfg) {
  const locked = getSystemControlLockedBranch();
  const rule = getBranchScopeRule(tableKey);
  let path = `${tableKey}?select=*&order=${cfg.orderBy}`;
  if (locked && rule && rule.columns.length === 1 && !rule.includeAll) {
    path += `&${rule.columns[0]}=eq.${encodeURIComponent(locked)}`;
  }
  return path;
}

// Returns the value a branch field must keep for this user/mode, or null when
// the field is editable. On create the locked branch is forced; on edit the
// existing branch is preserved so a branch admin cannot move a row out.
function getLockedBranchFieldValue(tableKey, colKey, mode, existingRow) {
  const locked = getSystemControlLockedBranch();
  if (!locked || !isBranchScopedColumn(tableKey, colKey)) return null;
  if (tableKey === "stock_transfers" && colKey === "to_branch" && mode === "CREATE") return null;
  if (mode === "EDIT" && existingRow) {
    const current = String(existingRow[colKey] ?? "").trim().toUpperCase();
    if (current) return current;
  }
  return locked;
}

function setDbStatus(mode, text) {
  const pill = $("dbStatusPill"), dot = $("dbStatusDot"), lbl = $("dbStatusText");
  if (!pill || !dot || !lbl) return;
  lbl.textContent = text;
  const map = {
    live: ["bg-emerald-500/20 text-emerald-200 border-emerald-400/30", "bg-emerald-400"],
    warn: ["bg-amber-500/20 text-amber-200 border-amber-400/30", "bg-amber-400 animate-pulse"],
    err:  ["bg-rose-500/20 text-rose-200 border-rose-400/30", "bg-rose-400"]
  };
  const [pCls, dCls] = map[mode] || map.warn;
  pill.className = "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold border " + pCls;
  dot.className = "w-1.5 h-1.5 rounded-full " + dCls;
}

// =========================================================================
// LOOKUP LIST CACHE & REFRESH
// =========================================================================
function hydrateLookupsFromCache() {
  try {
    const raw = sessionStorage.getItem(CACHE_SYS_LOOKUPS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.branches) && parsed.branches.length) state.branches = parsed.branches;
    if (Array.isArray(parsed.mops) && parsed.mops.length) state.mops = parsed.mops;
    if (Array.isArray(parsed.brands) && parsed.brands.length) state.brands = parsed.brands;
  } catch (_) {}
}

async function refreshLookupLists() {
  const safeGet = async (q) => { try { const { data } = await sbFetch(q); return Array.isArray(data) ? data : null; } catch (_) { return null; } };
  const [brData, mopData, brandData] = await Promise.all([
    safeGet("pos_branches?select=name&is_active=eq.true&order=sort_order.asc,name.asc"),
    safeGet("pos_mops?select=name&is_active=eq.true&order=sort_order.asc,name.asc"),
    safeGet("pos_brands?select=name&is_active=eq.true&order=sort_order.asc,name.asc")
  ]);
  if (brData?.length) state.branches = brData.map(r => String(r.name || "").trim().toUpperCase()).filter(Boolean);
  if (mopData?.length) state.mops = mopData.map(r => String(r.name || "").trim().toUpperCase()).filter(Boolean);
  if (brandData?.length) state.brands = brandData.map(r => String(r.name || "").trim().toUpperCase()).filter(Boolean);
  try {
    sessionStorage.setItem(CACHE_SYS_LOOKUPS_KEY, JSON.stringify({
      branches: state.branches,
      mops: state.mops,
      brands: state.brands
    }));
  } catch (_) {}
}

// =========================================================================
// ALL 18 SUPABASE TABLE SCHEMAS
// =========================================================================
function getTableSchemas() {
  const branchOpts = () => state.branches;
  const branchAllOpts = () => ["ALL", ...state.branches];
  const mopOpts = () => state.mops;
  const brandOpts = () => state.brands;

  return {
    [DSR_KEY]: {
      group: "1. Live Transaction Tables",
      label: `POS Transactions (${DSR_KEY})`,
      desc: "All Sales Invoices, Reservation Slips, Collections / AR, and Sales Returns.",
      pk: "id", pkType: "text", idPrefix: "cdsr",
      orderBy: "sale_date.desc,created_at_ms.desc,id.desc",
      allowCreate: true, allowDelete: true,
      extraFilterField: "doc_type",
      extraFilterOptions: ["ALL", "RESERVATION SLIP", "COLLECTION / AR", "SALES INVOICE", "SALES RETURN"],
      columns: [
        { key: "txn_ref",       label: "Txn Ref #",    type: "text",   upper: true, required: true, defaultVal: () => generateUniqueRef("SI"), width: "w-44" },
        { key: "sale_date",     label: "Date",         type: "date",   required: true, defaultVal: () => getManilaTodayStr(), width: "w-32" },
        { key: "doc_type",      label: "Doc Type",     type: "select", options: () => ["RESERVATION SLIP", "COLLECTION / AR", "SALES INVOICE", "SALES RETURN"], defaultVal: () => "SALES INVOICE", width: "w-40" },
        { key: "branch",        label: "Branch",       type: "select", options: branchOpts, defaultVal: () => state.branches[0] || "SES MEGA", width: "w-32" },
        { key: "si",            label: "Doc / SI #",   type: "text",   upper: true, required: true, width: "w-28" },
        { key: "ref_si",        label: "Linked Ref#",  type: "text",   upper: true, width: "w-36" },
        { key: "brand",         label: "Brand",        type: "select", options: brandOpts, defaultVal: () => "SAMSUNG CLPHONES", width: "w-36" },
        { key: "model",         label: "Exact Code",   type: "text",   upper: true, required: true, width: "w-36" },
        { key: "imei",          label: "IMEI/Serial",  type: "text",   upper: true, width: "w-36" },
        { key: "qty",           label: "Qty",          type: "number", step: "1", defaultVal: () => 1, width: "w-20" },
        { key: "tender_amount", label: "Tender (₱)",   type: "number", step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "total",         label: "Gross (₱)",    type: "number", step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "cost",          label: "Cost (₱)",     type: "number", step: "0.01", defaultVal: () => 0, width: "w-24" },
        { key: "mop",           label: "MOP",          type: "select", options: mopOpts, defaultVal: () => "CASH", width: "w-32" },
        { key: "customer",      label: "Customer",     type: "text",   width: "w-36" },
        { key: "fl",            label: "Frontliner",   type: "text",   upper: true, width: "w-32" },
        { key: "status",        label: "Status",       type: "select", options: () => ["ACTIVE", "CONVERTED", "VOIDED"], defaultVal: () => "ACTIVE", width: "w-28" },
        { key: "notes",         label: "Notes",        type: "text",   width: "w-44" }
      ]
    },
    stock_transfers: {
      group: "1. Live Transaction Tables",
      label: "Stock Transfers (3-Step)",
      desc: "Inter-branch stock transfers (PENDING_APPROVAL → IN_TRANSIT → COMPLETED / REJECTED).",
      pk: "id", pkType: "text", idPrefix: "tr",
      orderBy: "transfer_date.desc,created_at_ms.desc,id.desc",
      allowCreate: true, allowDelete: true,
      extraFilterField: "status",
      extraFilterOptions: ["ALL", "PENDING_APPROVAL", "IN_TRANSIT", "COMPLETED", "REJECTED"],
      columns: [
        { key: "txn_ref",         label: "Txn Ref #",    type: "text",   upper: true, required: true, defaultVal: () => generateUniqueRef("TRF"), width: "w-44" },
        { key: "transfer_date",   label: "Date",         type: "date",   required: true, defaultVal: () => getManilaTodayStr(), width: "w-32" },
        { key: "from_branch",     label: "From Branch",  type: "select", options: branchOpts, defaultVal: () => state.branches[0] || "SES MEGA", width: "w-32" },
        { key: "to_branch",       label: "To Branch",    type: "select", options: branchOpts, defaultVal: () => state.branches[1] || "SES GC", width: "w-32" },
        { key: "exact_item_code", label: "Exact Code",   type: "text",   upper: true, required: true, width: "w-36" },
        { key: "grouped_model",   label: "Model",        type: "text",   upper: true, width: "w-36" },
        { key: "imei",            label: "IMEI/Serial",  type: "text",   upper: true, width: "w-36" },
        { key: "qty",             label: "Qty",          type: "number", step: "1", defaultVal: () => 1, width: "w-20" },
        { key: "status",          label: "Status",       type: "select", options: () => ["PENDING_APPROVAL", "IN_TRANSIT", "COMPLETED", "REJECTED"], defaultVal: () => "PENDING_APPROVAL", width: "w-40" },
        { key: "requested_by",    label: "Requested By", type: "text",   upper: true, defaultVal: () => state.activeUser?.name || "ADMIN", width: "w-32" },
        { key: "approver_name",   label: "Approver",     type: "text",   upper: true, width: "w-32" },
        { key: "approved_by",     label: "Approved By",  type: "text",   upper: true, width: "w-32" },
        { key: "received_by",     label: "Received By",  type: "text",   upper: true, width: "w-32" },
        { key: "reject_reason",   label: "Reject Reason",type: "text",   width: "w-40" },
        { key: "notes",           label: "Notes",        type: "text",   width: "w-44" }
      ]
    },
    physical_counts: {
      group: "1. Live Transaction Tables",
      label: "Physical Counts (P.Count)",
      desc: "Physical count entries used for P.Count vs. SOH reconciliation.",
      pk: "id", pkType: "text", idPrefix: "pc",
      orderBy: "count_date.desc,created_at_ms.desc,id.desc",
      allowCreate: true, allowDelete: true,
      extraFilterField: "branch",
      extraFilterOptions: () => ["ALL", ...state.branches],
      columns: [
        { key: "txn_ref",         label: "Batch Ref #",  type: "text",   upper: true, required: true, defaultVal: () => generateUniqueRef("PC"), width: "w-44" },
        { key: "file_name",       label: "Excel File",   type: "text",   width: "w-40" },
        { key: "count_date",      label: "Count Date",   type: "date",   required: true, defaultVal: () => getManilaTodayStr(), width: "w-32" },
        { key: "branch",          label: "Branch",       type: "select", options: branchOpts, defaultVal: () => state.branches[0] || "SES MEGA", width: "w-32" },
        { key: "exact_item_code", label: "Exact Code",   type: "text",   upper: true, required: true, width: "w-36" },
        { key: "grouped_model",   label: "Model",        type: "text",   upper: true, width: "w-36" },
        { key: "imei",            label: "IMEI/Serial",  type: "text",   upper: true, width: "w-36" },
        { key: "counted_qty",     label: "Counted Qty",  type: "number", step: "1", defaultVal: () => 1, width: "w-24" },
        { key: "counted_by",      label: "Counted By",   type: "text",   upper: true, defaultVal: () => state.activeUser?.name || "ADMIN", width: "w-32" },
        { key: "remarks",         label: "Remarks",      type: "text",   width: "w-44" }
      ]
    },
    defective_units: {
      group: "1. Live Transaction Tables",
      label: "Defective / RMA Units",
      desc: "Defective and RMA units isolated from sellable SOH.",
      pk: "id", pkType: "text", idPrefix: "def",
      orderBy: "reported_date.desc,created_at_ms.desc,id.desc",
      allowCreate: true, allowDelete: true,
      extraFilterField: "status",
      extraFilterOptions: ["ALL", "DEFECTIVE - ON HAND", "SENT TO SERVICE / RMA", "RESOLVED"],
      columns: [
        { key: "txn_ref",         label: "Txn Ref #",    type: "text",   upper: true, required: true, defaultVal: () => generateUniqueRef("DEF"), width: "w-44" },
        { key: "reported_date",   label: "Date",         type: "date",   required: true, defaultVal: () => getManilaTodayStr(), width: "w-32" },
        { key: "branch",          label: "Branch",       type: "select", options: branchOpts, defaultVal: () => state.branches[0] || "SES MEGA", width: "w-32" },
        { key: "exact_item_code", label: "Exact Code",   type: "text",   upper: true, required: true, width: "w-36" },
        { key: "grouped_model",   label: "Model",        type: "text",   upper: true, width: "w-36" },
        { key: "imei",            label: "IMEI/Serial",  type: "text",   upper: true, width: "w-36" },
        { key: "qty",             label: "Qty",          type: "number", step: "1", defaultVal: () => 1, width: "w-20" },
        { key: "issue_desc",      label: "Issue Desc",   type: "text",   required: true, width: "w-44" },
        { key: "status",          label: "Status",       type: "select", options: () => ["DEFECTIVE - ON HAND", "SENT TO SERVICE / RMA", "RESOLVED"], defaultVal: () => "DEFECTIVE - ON HAND", width: "w-44" },
        { key: "rma_ref",         label: "RMA Ref #",    type: "text",   upper: true, width: "w-32" }
      ]
    },
    purchase_orders: {
      group: "1. Live Transaction Tables",
      label: "Purchase Orders (SQL)",
      desc: "Purchase orders encoded directly in the portal (auto-recalculates balances).",
      pk: "id", pkType: "text", idPrefix: "po",
      orderBy: "po_date.desc,created_at_ms.desc,id.desc",
      allowCreate: true, allowDelete: true,
      extraFilterField: "status",
      extraFilterOptions: ["ALL", "UNSERVED", "PARTIALLY SERVED", "FULLY SERVED", "DISCONTINUED"],
      columns: [
        { key: "txn_ref",      label: "Txn Ref #",   type: "text",     upper: true, required: true, defaultVal: () => generateUniqueRef("PO"), width: "w-44" },
        { key: "po_date",      label: "PO Date",     type: "date",     required: true, defaultVal: () => getManilaTodayStr(), width: "w-32" },
        { key: "month",        label: "Month",       type: "readonly", width: "w-28" },
        { key: "branch",       label: "Branch",      type: "select",   options: branchOpts, defaultVal: () => state.branches[0] || "SES MEGA", width: "w-32" },
        { key: "po_no",        label: "PO #",        type: "text",     upper: true, required: true, defaultVal: () => generateNextPoNo(getSystemControlLockedBranch() || state.branches[0] || "SES MEGA", state.rows || []), width: "w-32" },
        { key: "supplier",     label: "Supplier",    type: "text",     upper: true, defaultVal: () => "SAMSUNG", width: "w-32" },
        { key: "model_code",   label: "Exact Code",  type: "text",     upper: true, required: true, width: "w-36" },
        { key: "variant",      label: "Variant",     type: "text",     upper: true, width: "w-36" },
        { key: "model",        label: "Model",       type: "text",     upper: true, width: "w-44" },
        { key: "color",        label: "Color",       type: "text",     upper: true, width: "w-28" },
        { key: "category",     label: "Category",    type: "text",     upper: true, width: "w-36" },
        { key: "line_type",    label: "Line Type",   type: "text",     upper: true, width: "w-36" },
        { key: "srp",          label: "SRP",         type: "number",   step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "qty",          label: "PO Qty",      type: "number",   step: "1", defaultVal: () => 1, width: "w-20" },
        { key: "unit_cost",    label: "Unit Cost",   type: "number",   step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "total_amt",    label: "Total Amt",   type: "number",   step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "served_qty",   label: "Served",      type: "number",   step: "1", defaultVal: () => 0, width: "w-20" },
        { key: "bal_qty",      label: "Bal Qty",     type: "number",   step: "1", defaultVal: () => 1, width: "w-20" },
        { key: "served_amt",   label: "Served Amt",  type: "number",   step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "bal_amt",      label: "Bal Amt",     type: "number",   step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "status",       label: "Status",      type: "select",   options: () => ["UNSERVED", "PARTIALLY SERVED", "FULLY SERVED", "DISCONTINUED"], defaultVal: () => "UNSERVED", width: "w-36" },
        { key: "remarks",      label: "Remarks",     type: "text",     width: "w-44" },
        { key: "extra_status", label: "Extra Status",type: "text",     upper: true, width: "w-28" }
      ]
    },
    deliveries_received: {
      group: "1. Live Transaction Tables",
      label: "Deliveries Received (SQL)",
      desc: "Supplier deliveries received via portal Module 3.",
      pk: "id", pkType: "text", idPrefix: "dr",
      orderBy: "delivery_date.desc,created_at_ms.desc,id.desc",
      allowCreate: true, allowDelete: true,
      extraFilterField: "branch",
      extraFilterOptions: () => ["ALL", ...state.branches],
      columns: [
        { key: "txn_ref",             label: "Txn Ref #",   type: "text",     upper: true, required: true, defaultVal: () => generateUniqueRef("DR"), width: "w-44" },
        { key: "delivery_date",       label: "DR Date",     type: "date",     required: true, defaultVal: () => getManilaTodayStr(), width: "w-32" },
        { key: "month",               label: "Month",       type: "readonly", width: "w-28" },
        { key: "source_tab",          label: "Source Tab",  type: "text",     upper: true, defaultVal: () => "SAMSUNG", width: "w-32" },
        { key: "supplier",            label: "Supplier",    type: "text",     upper: true, defaultVal: () => "SAMSUNG", width: "w-32" },
        { key: "branch",              label: "Branch",      type: "select",   options: branchOpts, defaultVal: () => state.branches[0] || "SES MEGA", width: "w-32" },
        { key: "dr_no",               label: "DR #",        type: "text",     upper: true, required: true, width: "w-32" },
        { key: "po_no",               label: "PO #",        type: "text",     upper: true, width: "w-32" },
        { key: "qty",                 label: "Qty",         type: "number",   step: "1", defaultVal: () => 1, width: "w-20" },
        { key: "model",               label: "Model",       type: "text",     upper: true, width: "w-44" },
        { key: "variant",             label: "Variant",     type: "text",     upper: true, width: "w-36" },
        { key: "color",               label: "Color",       type: "text",     upper: true, width: "w-28" },
        { key: "imei",                label: "IMEI/Serial", type: "text",     upper: true, width: "w-36" },
        { key: "item_type",           label: "Type",        type: "select",   options: () => ["SERIALIZED", "NON-SERIALIZED"], defaultVal: () => "SERIALIZED", width: "w-36" },
        { key: "is_foc",              label: "FOC",         type: "boolean",  defaultVal: () => false, width: "w-20" },
        { key: "unit_cost",           label: "Unit Cost",   type: "number",   step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "line_cost",           label: "Line Cost",   type: "number",   step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "line_srp",            label: "Line SRP",    type: "number",   step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "remarks",             label: "Remarks",     type: "text",     width: "w-44" },
        { key: "exact_item_code",     label: "Exact Code",  type: "text",     upper: true, required: true, width: "w-36" },
        { key: "grouped_model_color", label: "Model+Color", type: "text",     upper: true, width: "w-40" }
      ]
    },
    eod_reports: {
      group: "1. Live Transaction Tables",
      label: "EOD Shift Close (eod_reports)",
      desc: "End-of-Day shift close & cash drawer Z-Reading submissions across branches.",
      pk: "id", pkType: "text", idPrefix: "eod",
      orderBy: "eod_date.desc,created_at_ms.desc,id.desc",
      allowCreate: false, allowDelete: true,
      extraFilterField: "branch",
      extraFilterOptions: () => ["ALL", ...state.branches],
      columns: [
        { key: "txn_ref",       label: "EOD Ref #",     type: "text",   upper: true, defaultVal: () => generateUniqueRef("EOD"), width: "w-44" },
        { key: "eod_date",      label: "EOD Date",      type: "date",   width: "w-32" },
        { key: "branch",        label: "Branch",        type: "select", options: branchOpts, width: "w-32" },
        { key: "closed_by",     label: "Closed By",     type: "text",   upper: true, width: "w-32" },
        { key: "si_count",      label: "SI #",          type: "number", step: "1", width: "w-16" },
        { key: "rsv_count",     label: "RSV #",         type: "number", step: "1", width: "w-16" },
        { key: "ar_count",      label: "AR #",          type: "number", step: "1", width: "w-16" },
        { key: "ret_count",     label: "RET #",         type: "number", step: "1", width: "w-16" },
        { key: "units_sold",    label: "Units",         type: "number", step: "1", width: "w-20" },
        { key: "net_sales",     label: "SI Net (₱)",    type: "number", step: "0.01", width: "w-28" },
        { key: "ar_collected",  label: "AR (₱)",        type: "number", step: "0.01", width: "w-24" },
        { key: "returns_amt",   label: "Returns (₱)",   type: "number", step: "0.01", width: "w-24" },
        { key: "expected_cash", label: "Exp. Cash (₱)", type: "number", step: "0.01", width: "w-28" },
        { key: "actual_cash",   label: "Act. Cash (₱)", type: "number", step: "0.01", width: "w-28" },
        { key: "cash_variance", label: "Variance (₱)",  type: "number", step: "0.01", width: "w-24" },
        { key: "notes",         label: "Remarks",       type: "text",   width: "w-44" },
        { key: "status",        label: "Status",        type: "select", options: () => ["SUBMITTED", "VERIFIED"], width: "w-28" }
      ]
    },
    pos_users: {
      group: "2. Users, Branches & Dropdowns",
      label: "Staff PINs & Access Tree",
      desc: "Manage Staff/Manager/Admin/Executive 6-digit PINs, Roles, Store Locks & Granular Module Access Control Tree.",
      pk: "id", pkType: "serial", orderBy: "id.asc",
      allowCreate: true, allowDelete: true,
      columns: [
        { key: "name",            label: "Staff / User Name",  type: "text",        upper: true, required: true, placeholder: "MARIA SANTOS", width: "w-44" },
        { key: "pin",             label: "New 6-Digit PIN",    type: "text",        required: false, placeholder: "6 digits (blank = keep)", width: "w-36" },
        { key: "role",            label: "Role",               type: "select",      options: () => ["STAFF", "MANAGER", "ADMIN", "EXECUTIVE"], defaultVal: () => "STAFF", width: "w-32" },
        { key: "branch",          label: "Assigned Branch",    type: "select",      options: branchAllOpts, defaultVal: () => "ALL", width: "w-36" },
        { key: "allowed_modules", label: "Access Control Tree",type: "access_tree", width: "w-44" },
        { key: "is_active",       label: "Active",             type: "boolean",     defaultVal: () => true, width: "w-20" }
      ]
    },
    pos_item_master: {
      group: "2. Users, Branches & Dropdowns",
      label: "Item Master (Non-Ser SKUs)",
      desc: "Non-serialized units, freebies, accessories & Care+ plans for the searchable Exact Item Code dropdown.",
      pk: "id", pkType: "serial", orderBy: "exact_item_code.asc,id.asc",
      allowCreate: true, allowDelete: true,
      extraFilterField: "track_type",
      extraFilterOptions: ["ALL", "NON-SERIALIZED", "SERIALIZED", "CARE_PLUS"],
      columns: [
        { key: "exact_item_code",     label: "Exact Item Code",     type: "text",    upper: true, required: true, placeholder: "F-SSCTT25", width: "w-40" },
        { key: "grouped_model_color", label: "Model / Description", type: "text",    upper: true, required: true, placeholder: "25W TRAVEL ADAPTER", width: "w-52" },
        { key: "brand",               label: "Brand Category",      type: "select",  options: brandOpts, defaultVal: () => "SAMSUNG ACCS", width: "w-40" },
        { key: "track_type",          label: "Track Type",          type: "select",  options: () => ["NON-SERIALIZED", "SERIALIZED", "CARE_PLUS"], defaultVal: () => "NON-SERIALIZED", width: "w-36" },
        { key: "default_srp",         label: "Default SRP (₱)",     type: "number",  step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "default_cost",        label: "Default Cost (₱)",    type: "number",  step: "0.01", defaultVal: () => 0, width: "w-28" },
        { key: "is_active",           label: "Active",              type: "boolean", defaultVal: () => true, width: "w-20" }
      ]
    },
    pos_branches: {
      group: "2. Users, Branches & Dropdowns",
      label: "Store Branches (pos_branches)",
      desc: "Manage store locations and column order across all modules.",
      pk: "id", pkType: "serial", orderBy: "sort_order.asc,id.asc",
      allowCreate: true, allowDelete: true,
      columns: [
        { key: "name",        label: "Full Branch Name", type: "text",    upper: true, required: true, placeholder: "SES BGC", width: "w-44" },
        { key: "short_label", label: "Matrix Short Label",type: "text",   upper: true, required: true, placeholder: "SES BGC", width: "w-36" },
        { key: "sort_order",  label: "Sort Order",       type: "number",  step: "1", defaultVal: () => 90, width: "w-24" },
        { key: "is_active",   label: "Active",           type: "boolean", defaultVal: () => true, width: "w-20" }
      ]
    },
    pos_mops: {
      group: "2. Users, Branches & Dropdowns",
      label: "Modes of Payment (pos_mops)",
      desc: "Configure POS payment methods and whether Bank/Term/Ref# details are prompted.",
      pk: "id", pkType: "serial", orderBy: "sort_order.asc,id.asc",
      allowCreate: true, allowDelete: true,
      columns: [
        { key: "name",             label: "MOP Name",        type: "text",    upper: true, required: true, placeholder: "SKYRO", width: "w-44" },
        { key: "requires_details", label: "Show Bank/Ref#",  type: "boolean", defaultVal: () => true, width: "w-28" },
        { key: "sort_order",       label: "Sort Order",      type: "number",  step: "1", defaultVal: () => 85, width: "w-24" },
        { key: "is_active",        label: "Active",          type: "boolean", defaultVal: () => true, width: "w-20" }
      ]
    },
    pos_brands: {
      group: "2. Users, Branches & Dropdowns",
      label: "Brand Categories (pos_brands)",
      desc: "Product brand categories in POS & Overview.",
      pk: "id", pkType: "serial", orderBy: "sort_order.asc,id.asc",
      allowCreate: true, allowDelete: true,
      columns: [
        { key: "name",       label: "Brand Category", type: "text",    upper: true, required: true, placeholder: "HONOR", width: "w-48" },
        { key: "sort_order", label: "Sort Order",     type: "number",  step: "1", defaultVal: () => 75, width: "w-24" },
        { key: "is_active",  label: "Active",         type: "boolean", defaultVal: () => true, width: "w-20" }
      ]
    },
    pos_banks: {
      group: "2. Users, Branches & Dropdowns",
      label: "Issuing Banks & Partners",
      desc: "Standardized bank and installment partner list.",
      pk: "id", pkType: "serial", orderBy: "sort_order.asc,id.asc",
      allowCreate: true, allowDelete: true,
      columns: [
        { key: "name",       label: "Bank / Partner", type: "text",    upper: true, required: true, placeholder: "SKYRO", width: "w-48" },
        { key: "sort_order", label: "Sort Order",     type: "number",  step: "1", defaultVal: () => 150, width: "w-24" },
        { key: "is_active",  label: "Active",         type: "boolean", defaultVal: () => true, width: "w-20" }
      ]
    },
    pos_terms: {
      group: "2. Users, Branches & Dropdowns",
      label: "Installment Terms (pos_terms)",
      desc: "Payment terms (STRAIGHT, 3 MOS, 6 MOS, 12 MOS, 24 MOS...).",
      pk: "id", pkType: "serial", orderBy: "sort_order.asc,id.asc",
      allowCreate: true, allowDelete: true,
      columns: [
        { key: "name",       label: "Term Label", type: "text",    upper: true, required: true, placeholder: "15 MOS", width: "w-40" },
        { key: "sort_order", label: "Sort Order", type: "number",  step: "1", defaultVal: () => 55, width: "w-24" },
        { key: "is_active",  label: "Active",     type: "boolean", defaultVal: () => true, width: "w-20" }
      ]
    },
    pos_frontliners: {
      group: "2. Users, Branches & Dropdowns",
      label: "Frontliners Directory",
      desc: "Auto-populated & editable directory of store frontliners.",
      pk: "id", pkType: "serial", orderBy: "name.asc",
      allowCreate: true, allowDelete: true,
      columns: [
        { key: "name",           label: "Frontliner Name", type: "text",    upper: true, required: true, width: "w-48" },
        { key: "primary_branch", label: "Primary Branch",  type: "select",  options: branchAllOpts, defaultVal: () => "SES MEGA", width: "w-36" },
        { key: "is_active",      label: "Active",          type: "boolean", defaultVal: () => true, width: "w-20" }
      ]
    },
    pos_announcements: {
      group: "3. Portal Content & Audit Logs",
      label: "Store Bulletins & Promos",
      desc: "Pinned announcements, promo posters & PDF attachments displayed on the Home Command Hub.",
      pk: "id", pkType: "serial", orderBy: "created_at.desc",
      allowCreate: true, allowDelete: true,
      columns: [
        { key: "title",           label: "Headline",      type: "text",    required: true, width: "w-48" },
        { key: "priority",        label: "Priority",      type: "select",  options: () => ["PROMO", "URGENT", "INFO"], defaultVal: () => "PROMO", width: "w-28" },
        { key: "target_branch",   label: "Target Branch", type: "select",  options: branchAllOpts, defaultVal: () => "ALL", width: "w-32" },
        { key: "message",         label: "Message",       type: "text",    required: true, width: "w-56" },
        { key: "attachment_name", label: "Attachment",    type: "text",    width: "w-36" },
        { key: "attachment_url",  label: "File URL",      type: "text",    width: "w-44" },
        { key: "posted_by",       label: "Posted By",     type: "text",    upper: true, defaultVal: () => state.activeUser?.name || "ADMIN", width: "w-32" },
        { key: "is_active",       label: "Active",        type: "boolean", defaultVal: () => true, width: "w-20" }
      ]
    },
    pos_portal_links: {
      group: "3. Portal Content & Audit Logs",
      label: "Portal Modules & SOP Links",
      desc: "Manage the 5 Quick Launch Modules and Store SOP Quick-Links.",
      pk: "id", pkType: "serial", orderBy: "category.asc,sort_order.asc",
      allowCreate: true, allowDelete: true,
      columns: [
        { key: "slug",       label: "Slug Key",   type: "text",    required: true, width: "w-36" },
        { key: "category",   label: "Category",   type: "select",  options: () => ["APP", "SOP"], defaultVal: () => "SOP", width: "w-24" },
        { key: "title",      label: "Title",      type: "text",    required: true, width: "w-44" },
        { key: "subtitle",   label: "Subtitle",   type: "text",    width: "w-52" },
        { key: "url",        label: "URL / Path", type: "text",    width: "w-48" },
        { key: "min_role",   label: "Min Role",   type: "select",  options: () => ["STAFF", "MANAGER", "ADMIN", "EXECUTIVE"], defaultVal: () => "STAFF", width: "w-28" },
        { key: "sort_order", label: "Sort",       type: "number",  step: "1", defaultVal: () => 50, width: "w-20" },
        { key: "is_active",  label: "Active",     type: "boolean", defaultVal: () => true, width: "w-20" }
      ]
    },
    site_access_logs: {
      group: "3. Portal Content & Audit Logs",
      label: "Access Logsheet (Audit Trail)",
      desc: "Read-only Time-In / Time-Out audit log across all 5 portal modules.",
      pk: "id", pkType: "text", orderBy: "time_in.desc",
      allowCreate: false, allowDelete: false, readOnly: true,
      columns: [
        { key: "viewer_name",   label: "Viewer Name", type: "readonly" },
        { key: "role",          label: "Role",        type: "readonly" },
        { key: "branch",        label: "Branch",      type: "readonly" },
        { key: "page_name",     label: "Module",      type: "readonly" },
        { key: "device_type",   label: "Device",      type: "readonly" },
        { key: "time_in",       label: "Time In",     type: "readonly" },
        { key: "time_out",      label: "Time Out",    type: "readonly" },
        { key: "duration_mins", label: "Duration (m)",type: "readonly" },
        { key: "status",        label: "Status",      type: "readonly" }
      ]
    }
  };
}

// =========================================================================
// RENDER LEFT SIDEBAR DIRECTORY & LOAD ACTIVE TABLE
// =========================================================================
function renderTableDirectory() {
  const schemas = getVisibleTableSchemas();
  const entries = Object.entries(schemas);
  $("tableCountBadge").textContent = `${entries.length} table${entries.length === 1 ? "" : "s"}`;

  if (!schemas[state.activeTableKey] && entries.length) {
    state.activeTableKey = entries[0][0];
  }

  const groups = Object.create(null);
  entries.forEach(([key, cfg]) => {
    if (!groups[cfg.group]) groups[cfg.group] = [];
    groups[cfg.group].push({ key, ...cfg });
  });

  $("tableNavContainer").innerHTML = Object.entries(groups).map(([grpName, items]) => `
    <div class="space-y-1">
      <div class="px-2 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">${esc(grpName)}</div>
      <div class="space-y-1">
        ${items.map(it => {
          const active = state.activeTableKey === it.key;
          return `<button type="button" data-tkey="${esc(it.key)}" class="tbl-nav-btn w-full text-left px-3 py-2 rounded-xl text-xs transition flex items-center justify-between gap-2 cursor-pointer ${
            active ? "bg-slate-900 text-white font-extrabold shadow-2xs" : "text-slate-700 hover:bg-slate-100 font-semibold"
          }">
            <span class="truncate">${esc(it.label)}</span>
            ${it.readOnly ? `<span class="text-[9px] px-1.5 py-0.5 rounded ${active ? "bg-white/15 text-slate-200" : "bg-slate-100 text-slate-500"}">Audit</span>` : ""}
          </button>`;
        }).join("")}
      </div>
    </div>`).join("");

  $("tableNavContainer").querySelectorAll(".tbl-nav-btn").forEach(btn => {
    btn.addEventListener("click", () => selectTable(btn.dataset.tkey));
  });
}

function resetBulkArmState() {
  state.armedBulkDelete = false;
  const delBtn = $("bulkDeleteBtn");
  if (delBtn) {
    delBtn.textContent = "Delete Selected";
    delBtn.className = "px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-extrabold cursor-pointer" + (state.selectedPks.size === 0 ? " hidden" : "");
  }
}

async function selectTable(tableKey) {
  const schemas = getVisibleTableSchemas();
  const allSchemas = getTableSchemas();
  if (!schemas[tableKey]) {
    if (allSchemas[tableKey] && !isPrimaryOwner()) {
      toast("That System Control category is not enabled on your account.");
    } else {
      toast("Table not found or not visible to your role.");
    }
    return;
  }
  state.activeTableKey = tableKey;
  state.dirtyMap = Object.create(null);
  state.selectedPks.clear();
  state.searchQuery = "";
  state.extraFilter = "ALL";
  state.armedDeletePk = "";
  resetBulkArmState();
  if ($("inTableSearch")) $("inTableSearch").value = "";
  updateSaveAllDirtyBtn();
  updateBulkActionBar();
  renderTableDirectory();
  await loadActiveTable(false);
}

async function loadActiveTable(showToastMsg = false) {
  const schemas = getVisibleTableSchemas();
  const cfg = schemas[state.activeTableKey];
  if (!cfg) return;

  $("activeGroupTag").textContent = cfg.group;
  $("activeSqlName").textContent = state.activeTableKey;
  $("activeTableTitle").textContent = cfg.label;
  $("activeTableDesc").textContent = cfg.desc;
  $("btnOpenNewRow").classList.toggle("hidden", !cfg.allowCreate);
  $("btnNewRowLabel").textContent = `+ New ${cfg.label.split("(")[0].trim()}`;

  if (cfg.extraFilterField) {
    const opts = typeof cfg.extraFilterOptions === "function" ? cfg.extraFilterOptions() : cfg.extraFilterOptions;
    $("selExtraFilter").innerHTML = opts.map(o => `<option value="${esc(o)}">${o === "ALL" ? `Filter: All (${cfg.extraFilterField})` : esc(o)}</option>`).join("");
    $("selExtraFilter").value = state.extraFilter;
    $("extraFilterWrap").classList.remove("hidden");
  } else {
    $("extraFilterWrap").classList.add("hidden");
  }

  $("reloadIcon")?.classList.add("spin");
  setDbStatus("warn", `Loading ${state.activeTableKey}...`);

  try {
    let rows = [];
    const lockedBranch = getSystemControlLockedBranch();
    if (state.activeTableKey === "pos_users") {
      try {
        rows = await sbAdminListUsers(state.activeUser?.pin || "");
      } catch (err) {
        // pos_users is RLS-protected; the RPC is the only supported read path.
        rows = [];
        if (showToastMsg) toast("Users list: " + (err.message || "Active ADMIN PIN required"));
      }
    } else if (state.activeTableKey === "site_access_logs") {
      try {
        const secureLogs = await sbListAccessLogs(2000);
        rows = secureLogs || await sbFetchAllPages(`${state.activeTableKey}?select=*&order=${cfg.orderBy}`, 20);
      } catch (err) {
        rows = [];
        if (showToastMsg) toast("Access logs: " + (err.message || "Active ADMIN or EXECUTIVE PIN required"));
      }
    } else {
      rows = await sbFetchAllPages(buildScopedTableReadPath(state.activeTableKey, cfg));
    }

    if (state.activeTableKey === "pos_users" && !isPrimaryOwner()) {
      // admin_list_users already hides Owner rows server-side; this is the
      // client backstop so an older RPC build cannot leak the row either.
      rows = rows.filter(r => !isOwnerUserRow(r));
    }

    if (lockedBranch) {
      rows = rows.filter(r => rowMatchesLockedBranch(state.activeTableKey, r, lockedBranch));
    }

    state.rows = rows;
    state.dirtyMap = Object.create(null);
    state.selectedPks.clear();
    resetBulkArmState();
    updateSaveAllDirtyBtn();
    $("tableMissingNotice").classList.add("hidden");
    $("gridScrollWrap").classList.remove("hidden");
    renderEditableGrid();
    setDbStatus("live", `PostgreSQL Live • ${rows.length} rows`);
    if (showToastMsg) toast(`Reloaded ${rows.length} rows from ${state.activeTableKey}!`);
  } catch (err) {
    state.rows = [];
    $("gridScrollWrap").classList.add("hidden");
    $("tableMissingDesc").textContent = `Could not query '${state.activeTableKey}': ${err.message || "Table not created yet"}. Please run Queries 07–11 in Supabase SQL Editor.`;
    $("tableMissingNotice").classList.remove("hidden");
    setDbStatus("err", "Table Notice");
  } finally {
    $("reloadIcon")?.classList.remove("spin");
  }
}

// =========================================================================
// INLINE GRID RENDERER & EVENT DELEGATION (ZERO UI FREEZE)
// =========================================================================
function getFilteredRows() {
  const cfg = getVisibleTableSchemas()[state.activeTableKey];
  if (!cfg) return [];
  const q = state.searchQuery.trim().toLowerCase();
  return state.rows.filter(r => {
    if (cfg.extraFilterField && state.extraFilter !== "ALL") {
      const v = String(r[cfg.extraFilterField] || "").trim().toUpperCase();
      if (v !== state.extraFilter) return false;
    }
    if (q) {
      const blob = Object.values(r).map(v => (typeof v === "object" && v !== null) ? JSON.stringify(v) : String(v ?? "")).join(" ").toLowerCase();
      if (!blob.includes(q)) return false;
    }
    return true;
  });
}

function markCellDirty(pkStr, key, val) {
  if (!state.dirtyMap[pkStr]) state.dirtyMap[pkStr] = {};
  state.dirtyMap[pkStr][key] = val;
  updateSaveAllDirtyBtn();
  const tr = $("tBody").querySelector(`tr[data-pk="${CSS.escape(pkStr)}"]`);
  if (tr) {
    tr.classList.add("bg-amber-50/70");
    const saveBtn = tr.querySelector(".row-save-btn");
    if (saveBtn) saveBtn.classList.remove("hidden");
  }
}

function updateSaveAllDirtyBtn() {
  const count = Object.keys(state.dirtyMap).length;
  const btn = $("btnSaveAllDirty");
  if (!btn) return;
  if (count > 0) {
    $("btnSaveAllDirtyText").textContent = `Save Modified (${count})`;
    btn.classList.remove("hidden");
  } else {
    btn.classList.add("hidden");
  }
}

function renderEditableGrid() {
  const cfg = getVisibleTableSchemas()[state.activeTableKey];
  if (!cfg) return;
  const visible = getFilteredRows();
  const pageRows = visible.slice(0, 250);
  $("activeRowCountPill").textContent = `${visible.length.toLocaleString("en-PH")} rows`;

  const showCheckbox = !cfg.readOnly;
  $("tHead").innerHTML = `<tr>
    ${showCheckbox ? `<th class="p-2.5 text-center w-10">
      <input type="checkbox" id="gridSelectAll" class="w-4 h-4 rounded border-slate-300 text-teal-600 cursor-pointer" title="Select all visible rows" />
    </th>` : ""}
    ${cfg.columns.map(c => `<th class="p-2.5">${esc(c.label)}</th>`).join("")}
    ${!cfg.readOnly ? `<th class="p-2.5 text-right sticky right-0 bg-slate-900 z-20">Actions</th>` : ""}
  </tr>`;

  const selectAllChk = $("gridSelectAll");
  if (selectAllChk) {
    selectAllChk.checked = pageRows.length > 0 && pageRows.every(r => state.selectedPks.has(String(r[cfg.pk])));
    selectAllChk.onchange = () => {
      pageRows.forEach(r => {
        const pk = String(r[cfg.pk]);
        if (selectAllChk.checked) state.selectedPks.add(pk);
        else state.selectedPks.delete(pk);
      });
      resetBulkArmState();
      renderEditableGrid();
      updateBulkActionBar();
    };
  }

  if (!pageRows.length) {
    const span = cfg.columns.length + (showCheckbox ? 1 : 0) + (cfg.readOnly ? 0 : 1);
    $("tBody").innerHTML = `<tr><td colspan="${span}" class="p-8 text-center text-slate-400 italic">No records found in <strong>${esc(state.activeTableKey)}</strong> for the active filter.</td></tr>`;
    updateBulkActionBar();
    return;
  }

  $("tBody").innerHTML = pageRows.map(row => {
    const pkStr = String(row[cfg.pk]);
    const dirtyObj = state.dirtyMap[pkStr] || {};
    const isDirty = Object.keys(dirtyObj).length > 0;
    const selected = showCheckbox && state.selectedPks.has(pkStr);

    const cells = cfg.columns.map(col => {
      const curVal = dirtyObj[col.key] !== undefined ? dirtyObj[col.key] : row[col.key];
      if (col.type === "access_tree") {
        const summary = formatAccessSummary(curVal);
        const isAll = summary.startsWith("ALL");
        return `<td class="p-1.5">
          <button type="button" data-editpk="${esc(pkStr)}" class="tree-badge-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold cursor-pointer ${
            isAll ? "bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100" : "bg-indigo-50 text-indigo-800 border-indigo-200 hover:bg-indigo-100"
          }">
            <span>🌳</span>
            <span>${esc(summary)}</span>
          </button>
        </td>`;
      }
      if (cfg.readOnly || col.type === "readonly") {
        return `<td class="p-2 text-slate-700 font-medium">${esc(curVal ?? "—")}</td>`;
      }
      const branchLockedValue = getLockedBranchFieldValue(state.activeTableKey, col.key, "EDIT", row);
      if (branchLockedValue !== null) {
        return `<td class="p-2 text-slate-700 font-medium" title="Locked to your assigned branch">🔒 ${esc(curVal ?? branchLockedValue)}</td>`;
      }
      if (col.type === "boolean") {
        return `<td class="p-2 text-center">
          <input type="checkbox" data-pk="${esc(pkStr)}" data-key="${esc(col.key)}" ${Boolean(curVal) ? "checked" : ""} class="grid-chk w-4 h-4 rounded border-slate-300 text-teal-600 cursor-pointer" />
        </td>`;
      }
      if (col.type === "select") {
        const opts = typeof col.options === "function" ? col.options() : col.options;
        const curStr = String(curVal ?? "").toUpperCase();
        const fullOpts = opts.includes(curStr) ? opts : (curStr ? [curStr, ...opts] : opts);
        return `<td class="p-1.5">
          <select data-pk="${esc(pkStr)}" data-key="${esc(col.key)}" class="grid-sel ${col.width || "w-32"} bg-white border border-slate-200 focus:border-teal-500 rounded-lg px-2 py-1 text-xs font-bold text-slate-800">
            ${fullOpts.map(o => `<option value="${esc(o)}" ${o === curStr ? "selected" : ""}>${esc(o)}</option>`).join("")}
          </select>
        </td>`;
      }
      const isPinCol = state.activeTableKey === "pos_users" && col.key === "pin";
      const inputType = col.type === "number" ? "number" : (col.type === "date" ? "date" : "text");
      const ph = isPinCol ? (row.has_pin ? "•••••• (keep)" : "6-digit PIN") : (col.placeholder || "");
      return `<td class="p-1.5">
        <input type="${inputType}" ${col.step ? `step="${esc(col.step)}"` : ""} ${isPinCol ? 'inputmode="numeric" maxlength="8"' : ""} data-pk="${esc(pkStr)}" data-key="${esc(col.key)}" data-upper="${col.upper ? "1" : "0"}" value="${esc(curVal ?? "")}" placeholder="${esc(ph)}" class="grid-inp ${col.width || "w-32"} bg-white border border-slate-200 focus:border-teal-500 rounded-lg px-2 py-1 text-xs font-semibold ${col.upper ? "uppercase" : ""} ${col.type === "number" ? "text-right" : ""} text-slate-900" />
      </td>`;
    }).join("");

    const chkCell = showCheckbox
      ? `<td class="p-1.5 text-center"><input type="checkbox" data-rowpk="${esc(pkStr)}" class="row-select-chk w-4 h-4 rounded border-slate-300 text-teal-600 cursor-pointer" ${selected ? "checked" : ""} /></td>`
      : "";

    const actionCell = cfg.readOnly ? "" : `
      <td class="p-1.5 text-right sticky right-0 bg-white/95 border-l border-slate-100 space-x-1">
        <button type="button" data-savepk="${esc(pkStr)}" class="row-save-btn ${isDirty ? "" : "hidden"} px-2 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[10px] font-extrabold cursor-pointer">Save</button>
        <button type="button" data-editpk="${esc(pkStr)}" class="row-edit-btn px-2 py-1 rounded-lg bg-slate-100 hover:bg-indigo-100 text-slate-700 hover:text-indigo-800 text-[10px] font-bold cursor-pointer">Edit</button>
        ${cfg.allowDelete ? `<button type="button" data-delpk="${esc(pkStr)}" class="row-del-btn px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-[10px] font-bold cursor-pointer">Del</button>` : ""}
      </td>`;

    return `<tr data-pk="${esc(pkStr)}" class="${isDirty ? "bg-amber-50/70" : (selected ? "bg-indigo-50/50" : "hover:bg-slate-50")}">${chkCell}${cells}${actionCell}</tr>`;
  }).join("");
  updateBulkActionBar();
}

function wireGridEventDelegation() {
  const tbody = $("tBody");
  if (!tbody) return;

  tbody.addEventListener("input", e => {
    const inp = e.target.closest(".grid-inp");
    if (!inp) return;
    const v = inp.type === "number"
      ? (inp.value === "" ? 0 : Number(inp.value))
      : (inp.dataset.upper === "1" ? inp.value.toUpperCase() : inp.value);
    markCellDirty(inp.dataset.pk, inp.dataset.key, v);
  });

  tbody.addEventListener("change", e => {
    const sel = e.target.closest(".grid-sel");
    if (sel) { markCellDirty(sel.dataset.pk, sel.dataset.key, sel.value); return; }
    const chk = e.target.closest(".grid-chk");
    if (chk) { markCellDirty(chk.dataset.pk, chk.dataset.key, chk.checked); }
  });

  tbody.addEventListener("click", e => {
    const rowChk = e.target.closest(".row-select-chk");
    if (rowChk) {
      const pkStr = rowChk.dataset.rowpk;
      if (state.selectedPks.has(pkStr)) state.selectedPks.delete(pkStr);
      else state.selectedPks.add(pkStr);
      resetBulkArmState();
      renderEditableGrid();
      updateBulkActionBar();
      return;
    }

    const saveBtn = e.target.closest(".row-save-btn");
    if (saveBtn) { saveSingleDirtyRow(saveBtn.dataset.savepk); return; }

    const editBtn = e.target.closest(".row-edit-btn, .tree-badge-btn");
    if (editBtn) { openFullRowModal("EDIT", editBtn.dataset.editpk); return; }

    const delBtn = e.target.closest(".row-del-btn");
    if (delBtn) {
      const pkStr = delBtn.dataset.delpk;
      if (state.armedDeletePk !== pkStr) {
        state.armedDeletePk = pkStr;
        delBtn.textContent = "Confirm?";
        delBtn.className = "row-del-btn px-2 py-1 rounded-lg bg-rose-600 text-white text-[10px] font-extrabold cursor-pointer";
        setTimeout(() => { if (state.armedDeletePk === pkStr) { state.armedDeletePk = ""; renderEditableGrid(); } }, 3500);
        return;
      }
      deleteSingleRow(pkStr);
    }
  });
}

async function saveSingleDirtyRow(pkStr) {
  const cfg = getVisibleTableSchemas()[state.activeTableKey];
  const patch = state.dirtyMap[pkStr];
  if (!cfg || !patch) return;

  try {
    if (state.activeTableKey === "pos_users") {
      const localRow = state.rows.find(r => String(r[cfg.pk]) === pkStr) || {};
      if (isOwnerUserRow(localRow) && !isPrimaryOwner()) {
        toast("Owner access required for that account.");
        delete state.dirtyMap[pkStr];
        renderEditableGrid();
        return;
      }
      const merged = { ...localRow, ...patch };
      const mods = parseAllowedModules(merged.allowed_modules);
      const newPin = String(merged.pin || "").trim();
      await sbAdminSaveUser(
        state.activeUser?.pin || "",
        Number(pkStr),
        String(merged.name || "").toUpperCase(),
        newPin,
        String(merged.role || "STAFF").toUpperCase(),
        String(merged.branch || "ALL").toUpperCase(),
        Boolean(merged.is_active),
        mods
      );
      if (Number(pkStr) === Number(state.activeUser?.id) && newPin) {
        // Phase 3a: swap the stored credential for a fresh session token.
        const relog = await sbLoginSession(newPin).catch(() => null);
        if (relog && relog.ok) {
          state.activeUser.pin = relog.secret;
          state.activeUser.token = relog.user.token;
          state.activeUser.expires_at = relog.user.expires_at;
          writeCachedPinUser(relog.secret, state.activeUser);
        } else {
          state.activeUser.pin = newPin;
          writeCachedPinUser(newPin, state.activeUser);
        }
        try {
          const updatedSess = JSON.stringify({ ...state.activeUser, verifiedAt: Date.now() });
          if (localStorage.getItem(SESSION_STORAGE_KEY)) localStorage.setItem(SESSION_STORAGE_KEY, updatedSess);
          else sessionStorage.setItem(SESSION_STORAGE_KEY, updatedSess);
        } catch (_) {}
      }
      delete patch.pin;
    } else if (LOCKED_CONFIG_TABLES.has(state.activeTableKey)) {
      await sbUpsertConfigRow(state.activeUser?.pin || "", state.activeTableKey, pkStr, patch);
    } else {
      if (state.activeTableKey === "purchase_orders") {
        const localRow = state.rows.find(r => String(r[cfg.pk]) === pkStr) || {};
        const merged = { ...localRow, ...patch };
        const qty = Math.max(0, Number(merged.qty) || 0);
        const served = Math.min(Math.max(0, Number(merged.served_qty) || 0), qty);
        const cost = Math.max(0, Number(merged.unit_cost) || 0);
        const bal = Math.max(0, qty - served);
        patch.bal_qty = bal;
        patch.total_amt = round2(qty * cost);
        patch.served_amt = round2(served * cost);
        patch.bal_amt = round2(bal * cost);
        if (!patch.status) {
          patch.status = bal <= 0 && served > 0 ? "FULLY SERVED" : (served > 0 ? "PARTIALLY SERVED" : "UNSERVED");
        }
      }
      await sbWriteRow(state.activeTableKey, pkStr, patch);
    }
    const localRow = state.rows.find(r => String(r[cfg.pk]) === pkStr);
    if (localRow) Object.assign(localRow, patch);
    delete state.dirtyMap[pkStr];
    updateSaveAllDirtyBtn();
    renderEditableGrid();
    await refreshLookupLists();
    toast(`✅ Saved changes to ${state.activeTableKey}!`);
  } catch (err) {
    toast("Save failed: " + (err.message || "SQL Error"));
  }
}

async function saveAllDirtyRows() {
  const pks = Object.keys(state.dirtyMap);
  if (!pks.length) return;
  const btn = $("btnSaveAllDirty");
  if (btn) btn.disabled = true;
  try {
    for (const pk of pks) {
      await saveSingleDirtyRow(pk);
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function deleteSingleRow(pkStr) {
  const cfg = getVisibleTableSchemas()[state.activeTableKey];
  if (!cfg) return;
  if (state.activeTableKey === "pos_users") {
    const targetRow = state.rows.find(r => String(r[cfg.pk]) === pkStr);
    if (isOwnerUserRow(targetRow) && !isPrimaryOwner()) {
      toast("Owner access required to delete that account.");
      return;
    }
  }
  try {
    if (state.activeTableKey === "pos_users") {
      await sbAdminDeleteUser(state.activeUser?.pin || "", Number(pkStr));
    } else if (LOCKED_CONFIG_TABLES.has(state.activeTableKey)) {
      await sbDeleteConfigRow(state.activeUser?.pin || "", state.activeTableKey, pkStr);
    } else {
      await sbDeleteById(state.activeTableKey, pkStr);
    }
    state.rows = state.rows.filter(r => String(r[cfg.pk]) !== pkStr);
    delete state.dirtyMap[pkStr];
    state.selectedPks.delete(pkStr);
    state.armedDeletePk = "";
    updateSaveAllDirtyBtn();
    renderEditableGrid();
    await refreshLookupLists();
    toast(`Deleted record from ${state.activeTableKey}.`);
  } catch (err) {
    toast("Delete failed: " + (err.message || "SQL Error"));
  }
}

// =========================================================================
// FULL-ROW ADD / EDIT MODAL (WITH INTERACTIVE ACCESS CONTROL TREE)
// =========================================================================
function renderAccessControlTreeEditor(currentMods, options = {}) {
  const mods = parseAllowedModules(currentMods);
  const isAll = mods.includes("ALL");
  // "ALL" covers every operational module. Retired System Control keys have no
  // checkbox and are never rendered or granted.
  const activeSet = new Set(isAll ? BULK_ALL_TREE_KEYS : mods);
  // po_create / po_receive imply po_view, so the tree always shows it ticked
  // whenever the account can raise or receive a PO.
  PO_VIEW_IMPLIED_BY.forEach(k => {
    if (activeSet.has(k)) activeSet.add("po_view");
  });
  const canEditTree = Boolean(options.canEditTree);
  const allNormalChecked = BULK_ALL_TREE_KEYS.every(k => activeSet.has(k));

  return `<div class="sm:col-span-2 rounded-2xl border-2 border-indigo-200 bg-indigo-50/40 p-3.5 space-y-3" id="accessTreeEditorWrap">
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 pb-2">
      <div>
        <div class="text-xs font-extrabold text-indigo-950">🌳 Module &amp; Sub-Feature Access Control Tree</div>
        <p class="text-[11px] text-indigo-800">${canEditTree
          ? "Check the modules and tabs this account can use. \"ALL (Full Access)\" covers every operational module. System Control is reserved for the Owner and EXECUTIVE accounts and is not granted from this tree."
          : "Only the Owner or an EXECUTIVE can change this tree. The permissions shown here are preserved exactly as they are."}</p>
      </div>
      <label class="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-extrabold cursor-pointer select-none shadow-2xs ${canEditTree ? "" : "opacity-60 cursor-not-allowed"}">
        <input id="chkTreeAll" type="checkbox" ${allNormalChecked ? "checked" : ""} ${canEditTree ? "" : "disabled"} class="w-4 h-4 rounded border-white/40 text-emerald-900" />
        <span>ALL (Full Access)</span>
      </label>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
      ${ACCESS_TREE_MODULES.map(mod => {
        const allChecked = mod.items.every(i => activeSet.has(i.key));
        return `<div class="rounded-xl border border-slate-200 bg-white p-2.5 space-y-1.5">
          <label class="flex items-center gap-2 font-extrabold text-xs text-slate-900 border-b border-slate-100 pb-1.5 cursor-pointer select-none">
            <input type="checkbox" data-treemod="${esc(mod.id)}" ${allChecked ? "checked" : ""} ${canEditTree ? "" : "disabled"} class="tree-mod-chk w-4 h-4 rounded border-slate-300 text-indigo-600" />
            <span>${esc(mod.label)}</span>
          </label>
          <div class="pl-5 space-y-1">
            ${mod.items.map(item => {
              return `
              <label class="flex items-center gap-2 text-[11px] font-medium text-slate-700 hover:text-slate-950 cursor-pointer select-none ${!canEditTree ? "opacity-70 cursor-not-allowed hover:text-slate-700" : ""}">
                <input type="checkbox" data-treekey="${esc(item.key)}" data-parentmod="${esc(mod.id)}" ${activeSet.has(item.key) ? "checked" : ""} ${canEditTree ? "" : "disabled"} class="tree-item-chk w-3.5 h-3.5 rounded border-slate-300 text-teal-600" />
                <span>${esc(item.label)}</span>
              </label>`;
            }).join("")}
          </div>
        </div>`;
      }).join("")}
    </div>
  </div>`;
}

function wireAccessTreeEvents() {
  const wrap = $("accessTreeEditorWrap");
  if (!wrap) return;
  const chkAll = $("chkTreeAll");
  const modChks = [...wrap.querySelectorAll(".tree-mod-chk")];
  const itemChks = [...wrap.querySelectorAll(".tree-item-chk")];

  const syncParentStates = () => {
    modChks.forEach(mc => {
      const children = itemChks.filter(ic => ic.dataset.parentmod === mc.dataset.treemod && !ic.disabled);
      mc.checked = children.length > 0 && children.every(c => c.checked);
    });
    if (chkAll) {
      const bulkChks = itemChks.filter(ic => BULK_ALL_TREE_KEYS.includes(ic.dataset.treekey));
      chkAll.checked = bulkChks.length > 0 && bulkChks.every(ic => ic.checked);
    }
  };

  if (chkAll) chkAll.addEventListener("change", () => {
    // ALL toggles every operational module in the tree.
    itemChks
      .filter(ic => !ic.disabled && BULK_ALL_TREE_KEYS.includes(ic.dataset.treekey))
      .forEach(ic => { ic.checked = chkAll.checked; });
    modChks.forEach(mc => {
      const children = itemChks.filter(ic => ic.dataset.parentmod === mc.dataset.treemod && !ic.disabled);
      mc.checked = children.length > 0 && children.every(c => c.checked);
    });
  });

  modChks.forEach(mc => {
    mc.addEventListener("change", () => {
      itemChks.filter(ic => ic.dataset.parentmod === mc.dataset.treemod && !ic.disabled).forEach(ic => { ic.checked = mc.checked; });
      syncParentStates();
    });
  });

  itemChks.forEach(ic => {
    ic.addEventListener("change", () => {
      // Granting create or receive must also grant the list they act on.
      if (PO_VIEW_IMPLIED_BY.includes(ic.dataset.treekey) && ic.checked) {
        const viewChk = itemChks.find(x => x.dataset.treekey === "po_view");
        if (viewChk && !viewChk.disabled) viewChk.checked = true;
      }
      syncParentStates();
    });
  });
}

function readAccessTreeSelections() {
  const wrap = $("accessTreeEditorWrap");
  if (!wrap) return ["ALL"];
  const itemChks = [...wrap.querySelectorAll(".tree-item-chk")];
  const editable = itemChks.filter(ic => !ic.disabled);
  const preserved = itemChks.filter(ic => ic.disabled && ic.checked).map(ic => ic.dataset.treekey);
  const checked = editable.filter(ic => ic.checked).map(ic => ic.dataset.treekey);
  const result = [...new Set([...preserved, ...checked])];
  // po_view is never stored alone when the account can create or receive.
  PO_VIEW_IMPLIED_BY.forEach(k => {
    if (result.includes(k) && !result.includes("po_view")) result.push("po_view");
  });
  const bulkChks = itemChks.filter(ic => BULK_ALL_TREE_KEYS.includes(ic.dataset.treekey));
  const allBulkChecked = bulkChks.length > 0 && bulkChks.every(ic => ic.checked);

  // "ALL" is the operational-module wildcard. System Control is role-based
  // (Owner/EXECUTIVE only) and is never stored in the tree.
  if (allBulkChecked) return ["ALL"];
  return result;
}

function openFullRowModal(mode, pkStr = null) {
  const cfg = getVisibleTableSchemas()[state.activeTableKey];
  if (!cfg) return;
  state.modalMode = mode;
  state.modalPk = pkStr;
  $("modalTableBadge").textContent = state.activeTableKey;
  $("modalTitle").textContent = mode === "CREATE" ? `Add New Record to ${state.activeTableKey}` : `Edit Record (${pkStr})`;

  const existing = mode === "EDIT" ? state.rows.find(r => String(r[cfg.pk]) === String(pkStr)) : null;
  const dirty = (mode === "EDIT" && state.dirtyMap[pkStr]) ? state.dirtyMap[pkStr] : {};

  $("rowEditorForm").innerHTML = cfg.columns.map(col => {
    if (col.type === "readonly") return "";
    const val = existing
      ? (dirty[col.key] !== undefined ? dirty[col.key] : existing[col.key])
      : (col.defaultVal ? col.defaultVal() : "");

    if (col.type === "access_tree") {
      return renderAccessControlTreeEditor(val, {
        canEditTree: canEditAccessTreeFor(existing)
      });
    }

    if (col.type === "boolean") {
      return `<div class="flex items-center gap-2.5 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5">
        <input id="mfield_${esc(col.key)}" type="checkbox" data-mkey="${esc(col.key)}" ${Boolean(val) ? "checked" : ""} class="w-4 h-4 rounded border-slate-300 text-teal-600" />
        <label for="mfield_${esc(col.key)}" class="text-xs font-bold text-slate-800 cursor-pointer">${esc(col.label)}</label>
      </div>`;
    }

    if (col.type === "select") {
      const opts = typeof col.options === "function" ? col.options() : col.options;
      const branchLock = getLockedBranchFieldValue(state.activeTableKey, col.key, mode, existing);
      if (branchLock !== null) {
        const lockVal = String(branchLock).toUpperCase();
        const lockOpts = opts.includes(lockVal) ? opts : [lockVal, ...opts];
        return `<div>
          <label for="mfield_${esc(col.key)}" class="block text-[10px] font-bold uppercase text-slate-500 mb-1">${esc(col.label)}${col.required ? " *" : ""} <span class="text-[9px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">Branch lock</span></label>
          <select id="mfield_${esc(col.key)}" data-mkey="${esc(col.key)}" disabled class="w-full bg-slate-100 border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold text-slate-600 cursor-not-allowed">
            ${lockOpts.map(o => `<option value="${esc(o)}" ${o === lockVal ? "selected" : ""}>${esc(o)}</option>`).join("")}
          </select>
        </div>`;
      }
      const curStr = String(val ?? "").toUpperCase();
      const fullOpts = opts.includes(curStr) ? opts : (curStr ? [curStr, ...opts] : opts);
      return `<div>
        <label for="mfield_${esc(col.key)}" class="block text-[10px] font-bold uppercase text-slate-500 mb-1">${esc(col.label)}${col.required ? " *" : ""}</label>
        <select id="mfield_${esc(col.key)}" data-mkey="${esc(col.key)}" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold text-slate-900">
          ${fullOpts.map(o => `<option value="${esc(o)}" ${o === curStr ? "selected" : ""}>${esc(o)}</option>`).join("")}
        </select>
      </div>`;
    }

    const isPinCol = state.activeTableKey === "pos_users" && col.key === "pin";
    const isReq = isPinCol ? (mode === "CREATE") : Boolean(col.required);
    const ph = isPinCol
      ? (mode === "CREATE" ? "Enter 6–8 digit PIN" : "Leave blank to keep current PIN")
      : (col.placeholder || "");
    const inputType = col.type === "number" ? "number" : (col.type === "date" ? "date" : "text");
    return `<div>
      <label for="mfield_${esc(col.key)}" class="block text-[10px] font-bold uppercase text-slate-500 mb-1">${esc(col.label)}${isReq ? " *" : ""}</label>
      <input id="mfield_${esc(col.key)}" type="${inputType}" ${col.step ? `step="${esc(col.step)}"` : ""} ${isPinCol ? 'inputmode="numeric" maxlength="8"' : ""} data-mkey="${esc(col.key)}" value="${esc(val ?? "")}" placeholder="${esc(ph)}" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-semibold ${col.key === "txn_ref" ? "font-mono text-teal-800" : ""} ${col.upper ? "uppercase" : ""} text-slate-900" />
    </div>`;
  }).join("");

  if (state.activeTableKey === "purchase_orders" && mode === "CREATE") {
    const branchSel = $("rowEditorForm").querySelector('[data-mkey="branch"]');
    const poInput = $("rowEditorForm").querySelector('[data-mkey="po_no"]');
    if (branchSel && poInput) {
      const syncPoNo = () => {
        const cur = String(poInput.value || "").trim().toUpperCase();
        const auto = String(poInput.dataset.autoPo || "").trim().toUpperCase();
        if (cur && auto && cur !== auto) return;
        const next = generateNextPoNo(branchSel.value, state.rows || []);
        poInput.value = next;
        if (next) poInput.dataset.autoPo = next;
        else delete poInput.dataset.autoPo;
      };
      poInput.dataset.autoPo = poInput.value || "";
      branchSel.addEventListener("change", syncPoNo);
    }
  }

  wireAccessTreeEvents();
  $("rowEditorModal").classList.remove("hidden");
}

async function submitRowModal() {
  const cfg = getVisibleTableSchemas()[state.activeTableKey];
  if (!cfg) return;
  const payload = {};
  const existingRow = state.modalMode === "EDIT"
    ? state.rows.find(r => String(r[cfg.pk]) === String(state.modalPk))
    : null;

  for (const col of cfg.columns) {
    if (col.type === "readonly") continue;
    if (col.type === "access_tree") {
      if (!canEditAccessTreeFor(existingRow)) {
        // No delegation (or an Owner/self target): preserve the target's
        // current tree, and start a new account with no access. The server
        // enforces the same rule.
        payload[col.key] = state.modalMode === "EDIT" && existingRow
          ? parseAllowedModules(existingRow[col.key])
          : [];
      } else {
        payload[col.key] = readAccessTreeSelections();
      }
      continue;
    }
    const el = $("rowEditorForm").querySelector(`[data-mkey="${col.key}"]`);
    if (!el) continue;

    let val;
    if (col.type === "boolean") val = el.checked;
    else if (col.type === "number") val = el.value === "" ? 0 : Number(el.value);
    else val = col.upper ? el.value.trim().toUpperCase() : el.value.trim();

    // Backstop: a branch-locked user can never submit another branch, even if
    // the disabled control is tampered with in devtools.
    const branchLock = getLockedBranchFieldValue(state.activeTableKey, col.key, state.modalMode, existingRow);
    if (branchLock !== null) val = branchLock;

    const isPinCol = state.activeTableKey === "pos_users" && col.key === "pin";
    const isReq = isPinCol ? (state.modalMode === "CREATE") : Boolean(col.required);

    if (isReq && (val === "" || val === null || val === undefined)) {
      toast(`Please enter ${col.label}.`);
      el.focus();
      return;
    }
    payload[col.key] = val;
  }

  const btn = $("btnSubmitRowModal");
  btn.disabled = true;
  btn.textContent = "Saving...";

  try {
    if (state.activeTableKey === "pos_users") {
      const editTarget = existingRow;
      if (isOwnerUserRow(editTarget) && !isPrimaryOwner()) {
        toast("Owner access required for that account.");
        return;
      }
      await sbAdminSaveUser(
        state.activeUser?.pin || "",
        state.modalMode === "EDIT" ? Number(state.modalPk) : 0,
        payload.name,
        payload.pin || "",
        payload.role,
        payload.branch,
        Boolean(payload.is_active),
        payload.allowed_modules || ["ALL"]
      );
      if (state.modalMode === "EDIT" && Number(state.modalPk) === Number(state.activeUser?.id) && payload.pin) {
        state.activeUser.pin = payload.pin;
        writeCachedPinUser(payload.pin, state.activeUser);
        try {
          const updatedSess = JSON.stringify({ ...state.activeUser, verifiedAt: Date.now() });
          if (localStorage.getItem(SESSION_STORAGE_KEY)) localStorage.setItem(SESSION_STORAGE_KEY, updatedSess);
          else sessionStorage.setItem(SESSION_STORAGE_KEY, updatedSess);
        } catch (_) {}
      }
    } else if (LOCKED_CONFIG_TABLES.has(state.activeTableKey)) {
      const pkVal = state.modalMode === "EDIT" ? String(state.modalPk) : "";
      await sbUpsertConfigRow(state.activeUser?.pin || "", state.activeTableKey, pkVal, payload);
    } else if (state.modalMode === "CREATE") {
      if (cfg.pkType === "text") {
        payload.id = `${cfg.idPrefix || "rec"}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        payload.created_at_ms = Date.now();
      }
      if (state.activeTableKey === DSR_KEY) {
        payload.month = monthFromYmd(payload.sale_date);
        payload.grouped_model = payload.model;
        payload.track_mode = payload.imei ? "SERIALIZED" : "NON-SERIALIZED";
        payload.imei_key = String(payload.imei || "").replace(/[^A-Z0-9]/g, "");
        payload.encoded_by_uid = `${state.activeUser?.name || "ADMIN"} (ADMIN)`;
      } else if (state.activeTableKey === "stock_transfers") {
        payload.imei_key = String(payload.imei || "").replace(/[^A-Z0-9]/g, "");
        payload.created_by = state.activeUser?.name || "ADMIN";
      } else if (state.activeTableKey === "physical_counts") {
        payload.imei_key = String(payload.imei || "").replace(/[^A-Z0-9]/g, "");
      } else if (state.activeTableKey === "defective_units") {
        payload.imei_key = String(payload.imei || "").replace(/[^A-Z0-9]/g, "");
        payload.reported_by = state.activeUser?.name || "ADMIN";
      } else if (state.activeTableKey === "purchase_orders") {
        payload.month = monthFromYmd(payload.po_date);
        const qty = Math.max(0, Number(payload.qty) || 0);
        const served = Math.min(Math.max(0, Number(payload.served_qty) || 0), qty);
        const cost = Math.max(0, Number(payload.unit_cost) || 0);
        const bal = Math.max(0, qty - served);
        payload.bal_qty = bal;
        payload.total_amt = round2(qty * cost);
        payload.served_amt = round2(served * cost);
        payload.bal_amt = round2(bal * cost);
        payload.created_by = state.activeUser?.name || "ADMIN";
      } else if (state.activeTableKey === "deliveries_received") {
        payload.month = monthFromYmd(payload.delivery_date);
        payload.imei_key = String(payload.imei || "").replace(/[^A-Z0-9]/g, "");
        payload.model = payload.model || payload.exact_item_code;
        payload.received_by = state.activeUser?.name || "ADMIN";
      }
      await sbInsertRows(state.activeTableKey, [payload]);
    } else {
      if (state.activeTableKey === "purchase_orders") {
        if (payload.po_date) payload.month = monthFromYmd(payload.po_date);
        const qty = Math.max(0, Number(payload.qty) || 0);
        const served = Math.min(Math.max(0, Number(payload.served_qty) || 0), qty);
        const cost = Math.max(0, Number(payload.unit_cost) || 0);
        const bal = Math.max(0, qty - served);
        payload.bal_qty = bal;
        payload.total_amt = round2(qty * cost);
        payload.served_amt = round2(served * cost);
        payload.bal_amt = round2(bal * cost);
      } else if (state.activeTableKey === "deliveries_received") {
        if (payload.delivery_date) payload.month = monthFromYmd(payload.delivery_date);
        if ("imei" in payload) payload.imei_key = String(payload.imei || "").replace(/[^A-Z0-9]/g, "");
        if ("model" in payload && !payload.model) payload.model = payload.exact_item_code || "";
      }
      await sbWriteRow(state.activeTableKey, state.modalPk, payload);
    }

    $("rowEditorModal").classList.add("hidden");
    await refreshLookupLists();
    await loadActiveTable(false);
    toast(`✅ Saved record in ${state.activeTableKey}!`);
  } catch (err) {
    toast("Save failed: " + (err.message || "SQL Error"));
  } finally {
    btn.disabled = false;
    btn.textContent = "Save to Supabase";
  }
}

// =========================================================================
// BULK ACTIONS (SAFE TWO-STEP CONFIRMATION, NO confirm() POPUPS)
// =========================================================================
function updateBulkActionBar() {
  const cfg = getVisibleTableSchemas()[state.activeTableKey];
  const count = (cfg && !cfg.readOnly) ? state.selectedPks.size : 0;
  const bar = $("bulkActionBar");
  const countEl = $("bulkSelectedCount");
  const delBtn = $("bulkDeleteBtn");
  const applyBtn = $("bulkApplyBtn");
  const statusSel = $("bulkStatusAction");

  if (!bar) return;
  if (count === 0) {
    bar.classList.add("hidden");
    return;
  }

  bar.classList.remove("hidden");
  countEl.textContent = String(count);
  delBtn.classList.toggle("hidden", !cfg.allowDelete);

  const hasStatusCol = Boolean(cfg && cfg.columns.some(c => c.key === "status"));
  statusSel.classList.toggle("hidden", !hasStatusCol);
  applyBtn.classList.toggle("hidden", !hasStatusCol);
}

async function bulkDeleteSelected() {
  const cfg = getVisibleTableSchemas()[state.activeTableKey];
  const pks = [...state.selectedPks];
  if (!cfg || !cfg.allowDelete || pks.length === 0) return;

  const delBtn = $("bulkDeleteBtn");
  if (!state.armedBulkDelete) {
    state.armedBulkDelete = true;
    delBtn.textContent = `Confirm Delete (${pks.length})?`;
    delBtn.className = "px-3 py-1.5 rounded-xl bg-rose-700 ring-2 ring-rose-300 text-white text-xs font-extrabold cursor-pointer";
    setTimeout(() => { if (state.armedBulkDelete) resetBulkArmState(); }, 4000);
    return;
  }

  delBtn.disabled = true;
  delBtn.textContent = "Deleting...";
  let okCount = 0;
  let errCount = 0;

  try {
    for (const pk of pks) {
      try {
        if (state.activeTableKey === "pos_users") {
          await sbAdminDeleteUser(state.activeUser?.pin || "", Number(pk));
        } else if (LOCKED_CONFIG_TABLES.has(state.activeTableKey)) {
          await sbDeleteConfigRow(state.activeUser?.pin || "", state.activeTableKey, pk);
        } else {
          await sbDeleteById(state.activeTableKey, pk);
        }
        okCount++;
      } catch (_) {
        errCount++;
      }
    }
    state.selectedPks.clear();
    await refreshLookupLists();
    await loadActiveTable(false);
    toast(`Deleted ${okCount} record(s)${errCount > 0 ? ` (${errCount} failed)` : ""}.`);
  } finally {
    delBtn.disabled = false;
    resetBulkArmState();
    updateBulkActionBar();
  }
}

async function bulkChangeStatus() {
  const newStatus = $("bulkStatusAction").value;
  const pks = [...state.selectedPks];
  const cfg = getVisibleTableSchemas()[state.activeTableKey];
  if (!newStatus || pks.length === 0 || !cfg || !cfg.columns.some(c => c.key === "status")) return;

  const btn = $("bulkApplyBtn");
  btn.disabled = true;
  btn.textContent = "Updating...";
  let okCount = 0;
  let errCount = 0;

  try {
    for (const pk of pks) {
      try {
        if (LOCKED_CONFIG_TABLES.has(state.activeTableKey)) {
          await sbUpsertConfigRow(state.activeUser?.pin || "", state.activeTableKey, pk, { status: newStatus });
        } else {
          await sbWriteRow(state.activeTableKey, pk, { status: newStatus });
        }
        okCount++;
      } catch (_) {
        errCount++;
      }
    }
    state.selectedPks.clear();
    $("bulkStatusAction").value = "";
    await loadActiveTable(false);
    toast(`Updated ${okCount} record(s) to ${newStatus}${errCount > 0 ? ` (${errCount} failed)` : ""}.`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Apply";
    updateBulkActionBar();
  }
}

function exportActiveTableCsv() {
  const visible = getFilteredRows();
  if (!visible.length) { toast("No rows to export."); return; }
  const keys = Object.keys(visible[0]);
  const csvCell = v => `"${String((typeof v === "object" && v !== null) ? JSON.stringify(v) : (v ?? "")).replace(/"/g, '""')}"`;
  const lines = [keys.join(","), ...visible.map(r => keys.map(k => csvCell(r[k])).join(","))];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Supabase_${state.activeTableKey}_${getManilaTodayStr()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`Exported ${visible.length} rows from ${state.activeTableKey}!`);
}

// =========================================================================
// DATA BACKUP & RESTORE (PHASE 1 RPC SAFE + POSTGREST UPSERT)
// =========================================================================
const getBackupTables = () => [
  DSR_KEY, "stock_transfers", "physical_counts", "defective_units",
  "purchase_orders", "deliveries_received", "eod_reports",
  "pos_users", "pos_item_master", "pos_branches", "pos_mops",
  "pos_brands", "pos_banks", "pos_terms", "pos_frontliners",
  "pos_announcements", "pos_portal_links", "site_access_logs"
];

let backupRestoreData = null;

async function createFullBackup() {
  if (!isPrimaryOwner()) { toast("Owner access required for backup."); return; }
  const btn = $("btnCreateBackup");
  const status = $("backupStatusText");
  btn.disabled = true;
  btn.textContent = "Preparing...";
  status.classList.remove("hidden");

  try {
    const backup = {
      exportedAt: new Date().toISOString(),
      exportedBy: state.activeUser?.name || "ADMIN",
      version: "1.2",
      tables: {}
    };

    for (const table of getBackupTables()) {
      try {
        let rows = [];
        if (table === "pos_users") {
          rows = await sbAdminListUsers(state.activeUser?.pin || "");
        } else {
          rows = await sbFetchAllPages(`${table}?select=*&order=id.asc`);
        }
        backup.tables[table] = rows;
      } catch (err) {
        backup.tables[table] = { _error: err.message || "Failed to fetch" };
      }
    }

    const tableList = $("backupTableList");
    const tableNames = Object.keys(backup.tables).filter(t => !backup.tables[t]?._error);
    tableList.innerHTML = tableNames.map(t => `<span class="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 text-[10px] font-bold">${esc(t)} (${backup.tables[t].length})</span>`).join("");
    $("backupPreview")?.classList.remove("hidden");

    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `JCT_Backup_${getManilaTodayStr()}_${Date.now().toString().slice(-6)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    toast(`Backup downloaded (${tableNames.length} tables)!`);
  } catch (err) {
    toast("Backup failed: " + (err.message || "Unknown error"));
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i data-lucide="download" class="w-4 h-4"></i><span>Create &amp; Download Backup</span>`;
    status.classList.add("hidden");
    refreshIcons();
  }
}

function resetRestoreArmState() {
  state.armedRestore = false;
  const btn = $("btnRestoreBackup");
  if (btn) {
    btn.innerHTML = `<i data-lucide="upload" class="w-4 h-4"></i><span>Restore Backup</span>`;
    btn.className = "inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-extrabold shadow-xs transition cursor-pointer" + (backupRestoreData ? "" : " hidden");
    refreshIcons();
  }
}

function handleBackupFileSelect(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const data = JSON.parse(ev.target.result);
      if (!data.tables || typeof data.tables !== "object") {
        throw new Error("Invalid backup format: missing 'tables' object");
      }
      backupRestoreData = data;
      const tableList = $("restoreTableList");
      const tableNames = Object.keys(data.tables).filter(t => Array.isArray(data.tables[t]));
      tableList.innerHTML = tableNames.map(t => `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">${esc(t)} (${data.tables[t].length})</span>`).join("");
      $("restorePreview")?.classList.remove("hidden");
      $("backupFileLabel").textContent = file.name;
      resetRestoreArmState();
      toast(`Backup loaded: ${tableNames.length} tables ready.`);
    } catch (err) {
      toast("Invalid backup file: " + err.message);
      backupRestoreData = null;
      resetRestoreArmState();
    }
  };
  reader.readAsText(file);
}

async function restoreFromBackup() {
  if (!isPrimaryOwner()) { toast("Owner access required for restore."); return; }
  if (!backupRestoreData) { toast("No backup data loaded."); return; }

  const btn = $("btnRestoreBackup");
  const tableCount = Object.keys(backupRestoreData.tables).filter(t => Array.isArray(backupRestoreData.tables[t])).length;

  if (!state.armedRestore) {
    state.armedRestore = true;
    btn.textContent = `Confirm Restore (${tableCount} tables)?`;
    btn.className = "inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 ring-2 ring-rose-300 text-white text-xs font-extrabold shadow-xs transition cursor-pointer";
    setTimeout(() => { if (state.armedRestore) resetRestoreArmState(); }, 4500);
    return;
  }

  btn.disabled = true;
  btn.textContent = "Restoring...";
  const adminPin = state.activeUser?.pin || "";

  try {
    let restored = 0;
    let errors = 0;

    for (const [tableName, rows] of Object.entries(backupRestoreData.tables)) {
      // site_access_logs is append-only by policy; it cannot be restored/upserted.
      if (tableName === "site_access_logs") continue;
      if (!getBackupTables().includes(tableName) || !Array.isArray(rows) || rows.length === 0) continue;

      if (tableName === "pos_users") {
        for (const row of rows) {
          try {
            const rawPin = String(row.pin || "").trim();
            const safePin = /^[0-9]{6,8}$/.test(rawPin) ? rawPin : "";
            await sbAdminSaveUser(
              adminPin,
              Number(row.id) || 0,
              String(row.name || "").toUpperCase(),
              safePin,
              String(row.role || "STAFF").toUpperCase(),
              String(row.branch || "ALL").toUpperCase(),
              row.is_active !== false,
              parseAllowedModules(row.allowed_modules)
            );
            restored++;
          } catch (_) {
            errors++;
          }
        }
        continue;
      }

      if (LOCKED_CONFIG_TABLES.has(tableName)) {
        for (const row of rows) {
          try {
            await sbUpsertConfigRow(adminPin, tableName, row.id ? String(row.id) : "", row);
            restored++;
          } catch (_) {
            errors++;
          }
        }
        continue;
      }

      const pk = getTablePk(tableName);
      const CHUNK_SIZE = 100;
      for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
        const chunk = rows.slice(i, i + CHUNK_SIZE);
        try {
          // Phase 2: PIN-checked admin restore RPC (falls back to the legacy
          // PostgREST upsert until 13_phase2_write_guard.sql is applied).
          const viaRpc = await sbRestoreRows(tableName, chunk);
          if (viaRpc) {
            restored += chunk.length;
            continue;
          }
          await sbFetch(`${tableName}?on_conflict=${encodeURIComponent(pk)}`, {
            method: "POST",
            headers: { "Prefer": "resolution=merge-duplicates,return=minimal" },
            body: chunk
          });
          restored += chunk.length;
        } catch (err) {
          // A rejected PIN / locked scope must stop the restore, not silently
          // retry every row through the legacy path.
          if (err && err.rpcRejected) throw err;
          for (const row of chunk) {
            try {
              await sbFetch(`${tableName}?on_conflict=${encodeURIComponent(pk)}`, {
                method: "POST",
                headers: { "Prefer": "resolution=merge-duplicates,return=minimal" },
                body: [row]
              });
              restored++;
            } catch (_) {
              errors++;
            }
          }
        }
      }
    }

    backupRestoreData = null;
    $("backupRestoreFile").value = "";
    $("backupFileLabel").textContent = "Choose Backup File";
    $("restorePreview")?.classList.add("hidden");
    await refreshLookupLists();
    await loadActiveTable(false);
    toast(`Restore complete: ${restored} record(s) upserted${errors > 0 ? `, ${errors} skipped` : ""}.`);
  } catch (err) {
    toast("Restore failed: " + (err.message || "Unknown error"));
  } finally {
    btn.disabled = false;
    resetRestoreArmState();
  }
}

function getTablePk(tableName) {
  const pks = {
    [DSR_KEY]: "id", stock_transfers: "id", physical_counts: "id", defective_units: "id",
    purchase_orders: "id", deliveries_received: "id", eod_reports: "id",
    pos_users: "id", pos_item_master: "id", pos_branches: "id", pos_mops: "id",
    pos_brands: "id", pos_banks: "id", pos_terms: "id", pos_frontliners: "id",
    pos_announcements: "id", pos_portal_links: "id", site_access_logs: "id"
  };
  return pks[tableName] || "id";
}

// =========================================================================
// ADMIN AUTHENTICATION & FAST SESSION HANDLERS (PHASE 1 BCRYPT + LOCKOUT)
// =========================================================================
async function verifyAdminPin(pin) {
  const res = await verifyPin(pin);
  if (!res || !res.ok) {
    return { ok: false, error: res?.error || "Invalid or inactive PIN." };
  }
  return { ok: true, user: res.user };
}

async function unlockSystemControlForUser(user) {
  if (!user) return false;
  user.allowed_modules = parseAllowedModules(user.allowed_modules);
  state.activeUser = user;

  if (!canAccessSystemControl()) {
    $("roleGuardDesc").innerHTML = `Signed in as <strong>${esc(user.name)} (${esc(user.role)})</strong>. System Control is restricted to the <strong>OWNER</strong> and <strong>EXECUTIVE</strong> accounts.`;
    $("authGuardOverlay").classList.add("hidden");
    $("roleGuardOverlay").classList.remove("hidden");
    return false;
  }

  const ownerFlag = isPrimaryOwner();
  $("ownerScopeBadge")?.classList.toggle("hidden", !ownerFlag);
  $("btnBackupRestore")?.classList.toggle("hidden", !ownerFlag);
  if (!ownerFlag) {
    // EXECUTIVE can read the users list; the RPC hides the Owner row and
    // applies branch scoping. Everyone else never reaches this page.
    const visible = getVisibleTableSchemas();
    const canSeeUsers = canReadUserAdminList(user);
    const preferred = canSeeUsers ? "pos_users" : "pos_branches";
    state.activeTableKey = visible[preferred] ? preferred : (Object.keys(visible)[0] || preferred);
  }

  $("userUidLabel").textContent = `${user.name} • ${user.role}`;
  $("btnSignOut").classList.remove("hidden");
  $("authGuardOverlay").classList.add("hidden");
  $("roleGuardOverlay").classList.add("hidden");

  renderTableDirectory();
  await Promise.all([refreshLookupLists(), loadActiveTable(false)]);
  renderTableDirectory();
  return true;
}

async function initAdminSession() {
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
      await unlockSystemControlForUser(cachedUser);
      verifyAdminPin(saved.pin).then(res => {
        if (res.ok) unlockSystemControlForUser(res.user);
        else handleSignOut();
      }).catch(() => {});
      return;
    }

    const res = await verifyAdminPin(saved.pin);
    if (res.ok) {
      await unlockSystemControlForUser(res.user);
      return;
    }
  }

  $("authGuardOverlay").classList.remove("hidden");
  setTimeout(() => $("inlineAdminPin")?.focus(), 100);
}

async function handleInlineAdminLogin() {
  const pin = $("inlineAdminPin").value.trim();
  const errEl = $("inlinePinErr");
  const btn = $("btnInlineAdminLogin");
  errEl.classList.add("hidden");
  if (!pin) {
    errEl.textContent = "Please enter your ADMIN PIN.";
    errEl.classList.remove("hidden");
    return;
  }
  btn.disabled = true;
  btn.textContent = "Verifying...";
  try {
    const res = await verifyAdminPin(pin);
    if (!res.ok) {
      errEl.textContent = res.error;
      errEl.classList.remove("hidden");
      return;
    }
    const user = res.user;
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
        id: user.id,
        name: user.name,
        role: user.role,
        branch: user.branch,
        allowed_modules: parseAllowedModules(user.allowed_modules),
        pin: user.pin,
        verifiedAt: Date.now()
      }));
    } catch (_) {}
    await unlockSystemControlForUser(user);
  } finally {
    btn.disabled = false;
    btn.textContent = "Unlock System Control";
  }
}

function handleSignOut() {
  // Phase 3a: revoke the server-side session before dropping local state.
  try { sbRevokeSession(getActivePin()); } catch (_) {}
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(CACHE_PIN_VERIFY_KEY);
  } catch (_) {}
  window.location.href = "./index.html";
}

// =========================================================================
// BOOTSTRAP
// =========================================================================
async function initSystemControl() {
  if (window.__SYS_CONTROL_INIT__) return;
  window.__SYS_CONTROL_INIT__ = true;
  if (typeof refreshIcons !== "function" || typeof sbFetch !== "function") {
    const dbEl = document.getElementById("dbStatusText");
    if (dbEl) dbEl.textContent = "Missing jct-shared.js — open via local server inside titanium-portal-2026";
    return;
  }
  try { await window.jctYearReady; } catch (_) {}
  const resolvedTable = window.JCT_DSR_TABLE || DSR_KEY;
  if (resolvedTable !== DSR_KEY) {
    DSR_KEY = resolvedTable;
    state.activeTableKey = resolvedTable;
  }
  const el = document.getElementById("activeSqlName");
  if (el) el.textContent = resolvedTable;

  refreshIcons();
  hydrateLookupsFromCache();
  wireGridEventDelegation();

  $("btnReloadTable").addEventListener("click", () => loadActiveTable(true));
  $("btnExportCsv").addEventListener("click", exportActiveTableCsv);
  $("btnSignOut").addEventListener("click", handleSignOut);

  // Bulk actions
  $("bulkDeleteBtn").addEventListener("click", bulkDeleteSelected);
  $("bulkApplyBtn").addEventListener("click", bulkChangeStatus);
  $("bulkClearBtn").addEventListener("click", () => {
    state.selectedPks.clear();
    resetBulkArmState();
    renderEditableGrid();
    updateBulkActionBar();
  });

  // Backup & Restore
  $("btnBackupRestore").addEventListener("click", () => {
    if (!isPrimaryOwner()) { toast("Owner access required."); return; }
    $("backupRestoreModal")?.classList.remove("hidden");
    refreshIcons();
  });
  $("btnCloseBackupRestore").addEventListener("click", () => {
    resetRestoreArmState();
    $("backupRestoreModal")?.classList.add("hidden");
  });
  $("btnCreateBackup").addEventListener("click", createFullBackup);
  $("btnPickBackupFile").addEventListener("click", () => $("backupRestoreFile")?.click());
  $("backupRestoreFile").addEventListener("change", handleBackupFileSelect);
  $("btnRestoreBackup").addEventListener("click", restoreFromBackup);
  $("btnCancelBackupRestore").addEventListener("click", () => {
    resetRestoreArmState();
    $("backupRestoreModal")?.classList.add("hidden");
  });

  $("btnOpenNewRow").addEventListener("click", () => openFullRowModal("CREATE", null));
  $("btnSaveAllDirty").addEventListener("click", saveAllDirtyRows);

  $("inTableSearch").addEventListener("input", debounce(e => {
    state.searchQuery = e.target.value;
    renderEditableGrid();
  }, 150));

  $("selExtraFilter").addEventListener("change", e => {
    state.extraFilter = e.target.value;
    renderEditableGrid();
  });

  $("btnCloseRowModal").addEventListener("click", () => $("rowEditorModal").classList.add("hidden"));
  $("btnCancelRowModal").addEventListener("click", () => $("rowEditorModal").classList.add("hidden"));
  $("btnSubmitRowModal").addEventListener("click", submitRowModal);

  $("btnInlineAdminLogin").addEventListener("click", handleInlineAdminLogin);
  $("inlineAdminPin").addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); handleInlineAdminLogin(); }
  });

  renderTableDirectory();
  initAdminSession();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initSystemControl);
} else {
  initSystemControl();
}