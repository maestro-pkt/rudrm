/**
 * @module api/groups/index.get
 * GET /api/groups - the caller's own groups with their members. User cert.
 * Called by: app/pages/groups.vue and app/components/RecipientsEditor.vue.
 */
import { defineEventHandler } from "h3";
import { requireUser } from "../../utils/auth";
import { listGroups } from "../../utils/groups";

export default defineEventHandler((event) =>
  listGroups(requireUser(event).userId),
);
