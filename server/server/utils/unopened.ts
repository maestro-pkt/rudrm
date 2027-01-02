/**
 * @module utils/unopened
 * What someone has been given and never opened: the "Shared with me" count and "New" tags.
 * "Opened" means a license was issued to them for the item since its content last changed, so
 * nothing extra is stored.
 * Only for notifying: it grants nothing (utils/access.ts decides who may open).
 */
import { and, eq, gte, isNull, lte, notExists, or } from "drizzle-orm";
import { db } from "../db";
import { content, contentRecipients, licenses, shares } from "../db/schema";
import { approvedExtensionsFor } from "./extensions";

/**
 * Ids of the items `userId` can open now and never has.
 * Called by: GET /api/content/unopened-count, /api/content/received and /api/shares/inbox.
 * @param userId the recipient
 * @returns content ids, one per item however it reached them
 */
export async function unopenedContentIds(userId: string): Promise<Set<string>> {
  const now = new Date();
  const open = and(
    eq(content.status, "active"),
    isNull(content.deletedAt),
    lte(content.notBefore, now),
  );
  const neverOpened = notExists(
    db
      .select({ id: licenses.id })
      .from(licenses)
      .where(
        and(
          eq(licenses.userId, userId),
          eq(licenses.contentId, content.id),
          or(
            isNull(content.replacedAt),
            gte(licenses.issuedAt, content.replacedAt),
          ),
        ),
      ),
  );
  const sent = await db
    .select({ id: content.id, notAfter: content.notAfter })
    .from(contentRecipients)
    .innerJoin(content, eq(content.id, contentRecipients.contentId))
    .where(and(eq(contentRecipients.userId, userId), open, neverOpened));
  const shared = await db
    .select({ id: content.id })
    .from(shares)
    .innerJoin(content, eq(content.id, shares.contentId))
    .where(
      and(
        eq(shares.sharedTo, userId),
        isNull(shares.revokedAt),
        gte(shares.notAfter, now),
        open,
        neverOpened,
      ),
    );
  // An approved extension keeps an addressed item open past its end (utils/extensions.ts).
  const ext = await approvedExtensionsFor(
    userId,
    sent.map((r) => r.id),
  );
  const live = sent.filter(
    (r) => r.notAfter >= now || (ext.get(r.id) ?? r.notAfter) >= now,
  );
  return new Set([...live, ...shared].map((r) => r.id));
}
