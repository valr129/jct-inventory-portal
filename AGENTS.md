# Project Rules for OpenCode (CRITICAL)

1. **Architecture Check First:** Before editing any `.html` or `.js` file, verify how scripts are loaded (`defer`, global scope vs ES modules, `_headers` CSP rules) so you never break page initialization or `lucide` / `Chart` / `XLSX` globals.
2. **Zero Truncation:** NEVER output `// ... existing code ...` or omit existing functions.
3. **Prototype-Safe Maps:** Always use `Object.create(null)` or `Map`/`Set` for dynamic SKU, item code, branch, or IMEI keys—never plain `{}`.
4. **Preserve Exact Business Logic:**
   - Do not alter Supabase RPC names (`verify_staff_pin`, `admin_list_users`, `admin_save_user`, `admin_delete_user`, `list_transfer_approvers`).
   - Wrap all peso calculations in `round2()`.
   - Keep button double-tap locks (`disabled = true`) and `try/catch/finally` guards intact.
5. **Verify Before Finishing:** Check that every `document.getElementById` / `$("...")` call matches an actual HTML `id` in that file, and check `_headers` Content-Security-Policy if you add or move any `.js` file.