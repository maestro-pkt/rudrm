// GET /api/admin/audit/verify - walks the whole hash chain and reports
// whether it's intact. Admin only (milestone 8; before that any user cert
// could call it - the "Known issues" entry in site/verify/test-plan.md).
import { defineEventHandler } from "h3";
import { verifyAuditChain } from "../../../utils/audit";
import { requireAdmin } from "../../../utils/auth";

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return verifyAuditChain();
});
