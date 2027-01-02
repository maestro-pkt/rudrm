/**
 * @module api/content/[id]/body.put
 * PUT /api/content/:id/body - a new version of an item's content. Creator only. The body has the
 * content fields of POST /api/content; rules, recipients and the title stay (PATCH changes those).
 * Only the latest version is kept, and the old one can't be had back.
 *
 * In one transaction: the segments are swapped (an unchanged one keeps its row), shares of
 * paragraphs are renumbered or, where their text changed, revoked, every live license is revoked,
 * and waiting print requests are declined. So there is no moment at which an old license or range
 * reads the new text by number.
 *
 * Sending the content the item already has changes nothing, so a retry is safe.
 *
 * Called by: scripts and editors (site/reference/scripting.md).
 * @returns `{ id, version, status, unchanged, segments, keptSegments, revokedLicenses, revokedShares }`.
 * @throws 401, 403, 404, 409 (revoked, or replaced by someone else meanwhile), 400, 413.
 */
import { randomUUID } from "node:crypto";
import { and, eq, isNull, ne, sql, sum } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../db";
import {
  content,
  contentRecipients,
  segments,
  shares,
} from "../../../db/schema";
import { dropAnnotationsOn } from "../../../utils/annotations";
import { appendAudit } from "../../../utils/audit";
import { requireUser } from "../../../utils/auth";
import {
  plainContent,
  storeSegments,
  type ContentBody,
  type PlainSegment,
} from "../../../utils/content-body";
import { aesGcmDecrypt } from "../../../utils/aes-gcm";
import { publish } from "../../../utils/events";
import { assertUuid } from "../../../utils/ids";
import { unwrapKey } from "../../../utils/kms";
import {
  matchSegments,
  movedRange,
  segmentKey,
} from "../../../utils/new-version";
import { viaDetail } from "../../../utils/oauth";
import {
  reconcileContentAccess,
  revokeForNewVersion,
} from "../../../utils/revoke";
import { deleteObject, getObject } from "../../../utils/s3";

type SegmentRow = typeof segments.$inferSelect;

/** The key of a stored segment: unwraps, fetches and decrypts it. */
async function storedKey(row: SegmentRow): Promise<string> {
  const dek = await unwrapKey(row.wrappedDek);
  const plain = aesGcmDecrypt(dek, await getObject(row.objectKey));
  dek.fill(0);
  const tile =
    row.tileLeft === null
      ? undefined
      : {
          left: row.tileLeft,
          top: row.tileTop!,
          width: row.tileWidth!,
          height: row.tileHeight!,
        };
  return segmentKey(row.kind, plain, tile);
}

/** Refuses with 409: what was compared is no longer what is stored. */
const stale = () =>
  createError({
    statusCode: 409,
    statusMessage: "the item changed meanwhile; try again",
  });

export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, id))
    .limit(1);
  if (!item || item.deletedAt)
    throw createError({ statusCode: 404, statusMessage: "not found" });
  if (item.createdBy !== caller.userId) {
    throw createError({
      statusCode: 403,
      statusMessage: "only the content creator can replace it",
    });
  }
  if (item.status === "revoked")
    throw createError({ statusCode: 409, statusMessage: "content is revoked" });
  // An outside service may replace only what the person hasn't released.
  const via = caller.viaService;
  const released = () =>
    createError({
      statusCode: 409,
      statusMessage: "the item has been released; a service can only revoke it",
    });
  if (via && item.status !== "draft") throw released();

  const body = (await readBody<ContentBody>(event)) ?? ({} as ContentBody);
  if (body.contentType !== item.contentType) {
    throw createError({
      statusCode: 400,
      statusMessage: `contentType must stay '${item.contentType}'`,
    });
  }
  const next = await plainContent(body);

  const before = await db
    .select()
    .from(segments)
    .where(eq(segments.contentId, id))
    .orderBy(segments.segmentIndex);
  const oldKeys: string[] = [];
  for (let from = 0; from < before.length; from += 32) {
    oldKeys.push(
      ...(await Promise.all(before.slice(from, from + 32).map(storedKey))),
    );
  }
  const matched = matchSegments(
    oldKeys,
    next.segments.map((s) => segmentKey(s.kind, s.buffer, s.tile)),
  );
  const answer = { id, status: item.status };

  // A document sent without "page" loses its setup, header and footer, as one made without it has none.
  const setup = next.page?.setup ?? null;
  const sameShape =
    before.length === matched.length &&
    matched.every((old, i) => {
      const seg = next.segments[i]!;
      return (
        old === i &&
        before[i]!.blockIndex === (seg.blockIndex ?? null) &&
        JSON.stringify(before[i]!.place) === JSON.stringify(seg.place ?? null)
      );
    });
  // jsonb doesn't keep key order.
  const ordered = (v: unknown) =>
    JSON.stringify(
      v,
      v && typeof v === "object" ? Object.keys(v).sort() : undefined,
    );
  if (sameShape && ordered(item.pageSetup) === ordered(setup)) {
    return {
      ...answer,
      version: item.version,
      unchanged: true,
      segments: before.length,
      keptSegments: before.length,
      revokedLicenses: [],
      revokedShares: [],
    };
  }

  const version = item.version + 1;
  const added = next.segments
    .map((seg, i) => ({ seg, i }))
    .filter(({ i }) => matched[i] === -1);
  const quotaBytes = Number(
    process.env.CONTENT_QUOTA_MAX_BYTES ?? 10 * 1024 ** 3,
  );
  if (quotaBytes > 0) {
    const [used] = await db
      .select({ n: sum(segments.sizeBytes) })
      .from(segments)
      .innerJoin(content, eq(segments.contentId, content.id))
      .where(
        and(
          eq(content.createdBy, caller.userId),
          isNull(content.deletedAt),
          ne(content.id, id),
        ),
      );
    if (
      Number(used?.n ?? 0) +
        next.segments.reduce((n, s) => n + s.buffer.length, 0) >
      quotaBytes
    ) {
      throw createError({
        statusCode: 413,
        statusMessage:
          "this would put you over your storage quota; delete items to free space",
      });
    }
  }

  // New segments only; their numbers in the key are just to tell them apart.
  const uploaded: string[] = [];
  const discard = async (err: unknown): Promise<never> => {
    const current = await db
      .select({ version: content.version })
      .from(content)
      .where(eq(content.id, id))
      .then(
        (rows) => rows[0]?.version,
        () => version,
      );
    if (current !== version)
      await Promise.allSettled(uploaded.map((key) => deleteObject(key)));
    throw err;
  };
  const prefix = `content/${id}/${randomUUID()}`;
  const stored = await storeSegments(
    prefix,
    added.map(({ seg }) => seg as PlainSegment),
    uploaded,
  ).catch(discard);

  const keptOld = new Set(matched.filter((old) => old >= 0));
  const gone = before.filter((_, old) => !keptOld.has(old));
  const done = await db
    .transaction(async (tx) => {
      const [now] = await tx
        .select({
          version: content.version,
          status: content.status,
          deletedAt: content.deletedAt,
        })
        .from(content)
        .where(eq(content.id, id))
        .for("update");
      if (
        !now ||
        now.deletedAt ||
        now.status === "revoked" ||
        now.version !== item.version
      )
        throw stale();
      if (via && now.status !== "draft") throw released();

      // Out of the way first: (item, number) is unique while the rows move.
      await tx
        .update(segments)
        .set({ segmentIndex: sql`-1 - ${segments.segmentIndex}` })
        .where(eq(segments.contentId, id));
      for (const row of gone)
        await tx.delete(segments).where(eq(segments.id, row.id));
      let fresh = 0;
      for (const [i, seg] of next.segments.entries()) {
        const old = matched[i]!;
        if (old >= 0) {
          await tx
            .update(segments)
            .set({
              segmentIndex: i,
              blockIndex: seg.blockIndex ?? null,
              place: seg.place ?? null,
            })
            .where(eq(segments.id, before[old]!.id));
          continue;
        }
        const s = stored[fresh++]!;
        await tx.insert(segments).values({
          contentId: id,
          segmentIndex: i,
          kind: s.kind,
          objectKey: s.objectKey,
          wrappedDek: s.wrappedDek,
          sizeBytes: s.blob.length,
          tileLeft: s.tile?.left,
          tileTop: s.tile?.top,
          tileWidth: s.tile?.width,
          tileHeight: s.tile?.height,
          blockIndex: s.blockIndex,
          place: s.place,
        });
      }

      const revoked = await revokeForNewVersion(tx, id, caller.userId, {
        // Segment numbers in ranges are those of the rows, which count from 0 without gaps.
        moved: (start, end) => movedRange(matched, start, end),
      });

      await tx
        .update(content)
        .set({
          version,
          replacedAt: new Date(),
          updatedAt: new Date(),
          pageSetup: setup,
          imageWidth: next.imageWidth,
          imageHeight: next.imageHeight,
          ...(via ? { changedByServiceId: via.serviceId } : {}),
        })
        .where(eq(content.id, id));
      await appendAudit(
        "content.replaced",
        caller.userId,
        id,
        {
          version,
          segmentCount: next.segments.length,
          keptCount: keptOld.size,
          ...viaDetail(event),
        },
        tx,
      );
      return revoked;
    })
    .catch(discard);

  done.announce();
  // Shares made from one that went are no longer standing either (utils/access.ts).
  const after = await reconcileContentAccess(
    id,
    caller.userId,
    "a new version replaced the content",
  );

  // After the commit: the new version stands even if tidying up fails.
  const goneIds = new Set(gone.map((r) => r.id));
  await dropAnnotationsOn(id, goneIds).catch((err) =>
    console.error(`annotations of ${id} not tidied:`, err.message),
  );
  await Promise.allSettled(gone.map((r) => deleteObject(r.objectKey)));

  if (item.status === "active") {
    const addressed = await db
      .select({ userId: contentRecipients.userId })
      .from(contentRecipients)
      .where(eq(contentRecipients.contentId, id));
    const shared = await db
      .select({ userId: shares.sharedTo })
      .from(shares)
      .where(and(eq(shares.contentId, id), isNull(shares.revokedAt)));
    for (const userId of new Set(
      [...addressed, ...shared].map((r) => r.userId),
    )) {
      publish(userId, { type: "content-updated", contentId: id });
    }
  }

  return {
    ...answer,
    version,
    unchanged: false,
    segments: next.segments.length,
    keptSegments: keptOld.size,
    revokedLicenses: done.revokedLicenses,
    revokedShares: [...done.revokedShares, ...after.revokedShares],
  };
});
