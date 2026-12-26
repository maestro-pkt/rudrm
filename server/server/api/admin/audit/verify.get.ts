// GET /api/admin/audit/verify - walks the whole hash chain and reports
// whether it's intact. Admin only (milestone 8; before that any user cert
// could call it - the "Known issues" entry in site/verify/test-plan.md).
import { defineEventHandler } from "h3";
import { verifyAuditChain } from "../../../utils/audit";
import { requireAdmin } from "../../../utils/auth";

/**
 * @module api/admin/audit/verify.get
 * GET /api/admin/audit/verify - recomputes every audit hash and link
 * (utils/audit.ts verifyAuditChain) and reports ok/brokenAtId. Admin cert
 * only (requireAdmin). Read-only; O(n) over the whole log by design.
 *
 * Called by: runVerify() in app/pages/admin.vue.
 * @returns verifyAuditChain()'s result.
 * @throws 401 without a user certificate, 403 for a non-admin.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return verifyAuditChain();
});
