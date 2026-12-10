// GET /api/shares/inbox - plan.md §8: "The recipient sees the share in an
// inbox ... and sees the context note next to the snippet." Status is
// reported rather than silently filtered (an expired/revoked share still
// shows up, just flagged) so a recipient isn't left wondering where a
// share went.
import { desc, eq } from "drizzle-orm";
import { createError, defineEventHandler } from "h3";
import { db } from "../../db";
import { content, shares } from "../../db/schema";
import type { MtlsContext } from "../../middleware/mtls";

export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({ statusCode: 401, statusMessage: "a user client certificate is required" });
  }

  const rows = await db
    .select({
      shareId: shares.id,
      contentId: shares.contentId,
      title: content.title,
      contentType: content.contentType,
      tier: shares.tier,
      sourceRangeKind: shares.sourceRangeKind,
      sourceRangeStart: shares.sourceRangeStart,
      sourceRangeEnd: shares.sourceRangeEnd,
      contextNote: shares.contextNote,
      sharedBy: shares.sharedBy,
      notAfter: shares.notAfter,
      revokedAt: shares.revokedAt,
      createdAt: shares.createdAt,
    })
    .from(shares)
    .innerJoin(content, eq(shares.contentId, content.id))
    .where(eq(shares.sharedTo, mtls.userId))
    .orderBy(desc(shares.createdAt));

  const now = new Date();
  return rows.map((r) => ({
    ...r,
    status: r.revokedAt ? "revoked" : now > r.notAfter ? "expired" : "active",
  }));
});
