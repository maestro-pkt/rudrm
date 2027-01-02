/**
 * @module api/invitations/index.get
 * GET /api/invitations?contentId=&all=1 - your invitations; with `all` an administrator sees
 * everyone's. User cert.
 * Called by: app/pages/content/[id].vue and app/components/InvitationsAdmin.vue.
 * @returns `{ enabled, domains, invitations }`.
 * @throws 401, 403 (`all` without being an administrator).
 */
import { defineEventHandler, getQuery } from "h3";
import { requireAdmin, requireUser } from "../../utils/auth";
import { inviteSettings, listInvitations } from "../../utils/invitations";

export default defineEventHandler(async (event) => {
  const { contentId, all } = getQuery(event);
  const by =
    all === "1"
      ? (await requireAdmin(event), undefined)
      : requireUser(event).userId;
  const settings = inviteSettings();
  return {
    enabled: !!settings,
    domains: settings?.domains ?? [],
    invitations: await listInvitations(
      by,
      typeof contentId === "string" ? contentId : undefined,
    ),
  };
});
