// POST /api/share - plan.md §8. A recipient (or the creator) extending
// access to someone new. Distinct from addressing (content.post.ts):
// addressing is the creator assigning the initial audience; a Share is
// always bounded by what the *sharer* themselves can see - see
// CLAUDE.md "Addressing is distinct from sharing". No plaintext or keys
// move here; this just points a new (contentId, range, tier) triple at
// the recipient for them to license/lease against later.
import { and, eq, max, min } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../db";
import { content, policies, segments, shares, users } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";
import { publish } from "../utils/events";
import { getEffectiveAccess } from "../utils/access";
import { appendAudit } from "../utils/audit";
import { assertUuid } from "../utils/ids";
import { canBeAddressed } from "../utils/recipients";
import type { Tier } from "../utils/policy";

/** What is shared: everything, or segments startIndex to endIndex, both included. */
type ShareRange =
  | { kind: "whole" }
  | { kind: "range"; startIndex: number; endIndex: number };

/** The body; no range means the whole item. */
interface ShareRequest {
  contentId: string;
  sharedToEmail: string;
  tier: Tier;
  contextNote?: string;
  range?: ShareRange;
}

/**
 * Refuses the request with a 400.
 * Called by: the handler below.
 * @param message - what is wrong, shown to the person.
 */
function badRequest(message: string): never {
  throw createError({ statusCode: 400, statusMessage: message });
}
/**
 * Refuses the request with a 403.
 * Called by: the handler below.
 * @param message - why not, shown to the person.
 */
function forbidden(message: string): never {
  throw createError({ statusCode: 403, statusMessage: message });
}

/**
 * @module api/share.post
 * POST /api/share - a recipient (or creator) extends access to someone new,
 * bounded recursively by the sharer's own effective tier/range/expiry
 * (utils/access.ts; never the item superset directly, extensions don't count).
 * User cert. No plaintext/keys move - a shares row points the recipient at
 * license/lease time. Audited ("share.created").
 *
 * Called by: sendShare() in app/pages/viewer/[id].vue.
 * @returns `{ shareId, sharedTo, tier, range, notAfter }`.
 * @throws 401 without a user certificate, 400 bad body, range or recipient, 403 beyond the sharer's own
 *   rights, 404 unknown item.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({
      statusCode: 401,
      statusMessage: "a user client certificate is required",
    });
  }

  const body = await readBody<ShareRequest>(event);
  if (!body?.contentId) badRequest("contentId is required");
  assertUuid(body.contentId, "contentId");
  if (!body.sharedToEmail) badRequest("sharedToEmail is required");
  if (body.tier !== "E" && body.tier !== "D")
    badRequest("tier must be 'E' or 'D'");

  // One transaction behind a lock on the item: a policy edit or a revocation
  // either sees this share, or finishes first and is seen here (T-46).
  const { shareRow, recipientUser, range } = await db.transaction(
    async (tx) => {
      const [contentRow] = await tx
        .select()
        .from(content)
        .where(eq(content.id, body.contentId))
        .limit(1)
        .for("share");
      if (!contentRow)
        throw createError({
          statusCode: 404,
          statusMessage: "content not found",
        });
      if (contentRow.status !== "active") forbidden("content is not active");

      const now = new Date();
      if (now < contentRow.notBefore || now > contentRow.notAfter) {
        forbidden("content is outside its access window");
      }

      const access = await getEffectiveAccess(contentRow, mtls.userId, tx);
      if (!access) forbidden("you have no access to this content to share");
      if (!access.allowedTiers.includes(body.tier)) {
        forbidden(`tier ${body.tier} is not available to you for this content`);
      }

      const [policyRow] = await tx
        .select()
        .from(policies)
        .where(
          and(
            eq(policies.contentId, body.contentId),
            eq(policies.tier, body.tier),
          ),
        )
        .limit(1);
      if (!policyRow) forbidden(`no policy defined for tier ${body.tier}`);

      // Shape first, before any rights check (as POST /api/clip does): an
      // unknown kind used to skip both checks below.
      const range = (body.range ?? { kind: "whole" }) as ShareRange;
      if (typeof range !== "object" || range === null)
        badRequest("range must be an object");
      if (range.kind === "range") {
        if (
          !Number.isInteger(range.startIndex) ||
          !Number.isInteger(range.endIndex) ||
          range.startIndex < 0
        ) {
          badRequest(
            "range must be {kind:'range', startIndex, endIndex} with integer indices >= 0",
          );
        }
      } else if (range.kind !== "whole") {
        badRequest("range.kind must be 'whole' or 'range'");
      }
      if (range.kind === "whole" && !policyRow.canShareWhole) {
        forbidden("sharing the whole item is not permitted for this tier");
      }
      if (range.kind === "range" && !policyRow.canShare) {
        forbidden("sharing is not permitted for this tier");
      }

      // A Share can never be broader than the original (plan.md §8) - here
      // that means never broader than what the *sharer* themselves holds.
      if (access.via === "share" && access.shareRange) {
        if (access.shareRange.kind === "range") {
          if (range.kind === "whole") {
            forbidden(
              "you were only given a snippet of this item - you can't re-share the whole thing",
            );
          }
          if (
            range.startIndex < access.shareRange.startIndex ||
            range.endIndex > access.shareRange.endIndex
          ) {
            forbidden("you can't re-share outside the range you were given");
          }
        }
      }

      if (range.kind === "range") {
        if (range.startIndex > range.endIndex)
          badRequest("range.startIndex must be <= range.endIndex");
        const [found] = await tx
          .select({
            min: min(segments.segmentIndex),
            max: max(segments.segmentIndex),
          })
          .from(segments)
          .where(eq(segments.contentId, body.contentId));
        const bounds = found!; // an aggregate always returns one row
        if (
          bounds.min === null ||
          range.startIndex < bounds.min ||
          range.endIndex > (bounds.max ?? -1)
        ) {
          badRequest(
            `range must be within this content's segment indices (0-${bounds.max})`,
          );
        }
      }

      const [recipientUser] = await tx
        .select()
        .from(users)
        .where(eq(users.email, body.sharedToEmail))
        .limit(1);
      if (!recipientUser) badRequest(`no such user: ${body.sharedToEmail}`);
      if (!(await canBeAddressed(recipientUser, tx)))
        forbidden(`${body.sharedToEmail} is not allowed to receive shares`);
      if (recipientUser.id === mtls.userId)
        badRequest("cannot share with yourself");

      // Ends with the item's own window, or earlier if the sharer's access is a
      // share that ends sooner. An extension the sharer was granted is view-only,
      // so it doesn't count here (utils/extensions.ts).
      const shareNotAfter = new Date(
        Math.min(
          contentRow.notAfter.getTime(),
          access.shareNotAfter?.getTime() ?? Infinity,
        ),
      );

      const [inserted] = await tx
        .insert(shares)
        .values({
          contentId: body.contentId,
          sourceRangeKind: range.kind,
          sourceRangeStart: range.kind === "range" ? range.startIndex : null,
          sourceRangeEnd: range.kind === "range" ? range.endIndex : null,
          sharedBy: mtls.userId,
          sharedTo: recipientUser.id,
          contextNote: body.contextNote,
          tier: body.tier,
          notAfter: shareNotAfter,
        })
        .returning();
      const row = inserted!; // the insert returns the row it wrote

      await appendAudit(
        "share.created",
        mtls.userId,
        body.contentId,
        {
          shareId: row.id,
          sharedTo: recipientUser.id,
          tier: body.tier,
          range,
        },
        tx,
      );
      return { shareRow: row, recipientUser, range };
    },
  );

  publish(recipientUser.id, { type: "new-content", contentId: body.contentId });

  return {
    shareId: shareRow.id,
    sharedTo: { id: recipientUser.id, email: recipientUser.email },
    tier: shareRow.tier,
    range,
    notAfter: shareRow.notAfter,
  };
});
