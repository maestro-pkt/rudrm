// POST /api/content - milestone 2 (plan.md §10): upload, segment, envelope-
// encrypt, and address content in one call. Requires a user client cert
// (not a device cert) - see server/middleware/mtls.ts.
import { drafts } from "../db/schema";
import { draftEveryone, findDraft } from "../utils/drafts";
import { parsePage } from "../../shared/page";
import { randomUUID } from "node:crypto";
import { createError, defineEventHandler, readBody } from "h3";
import { and, count, eq, isNull, sum } from "drizzle-orm";
import { db } from "../db";
import { content, contentRecipients, policies, segments, users } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";
import { appendAudit } from "../utils/audit";
import { encryptSegment } from "../utils/content-crypto";
import { wrapKey } from "../utils/kms";
import {
  isTier,
  validateLeaseTtlOverride,
  validatePolicyWindow,
  validateSubsetTiers,
  type Tier,
} from "../utils/policy";
import { segmentImage, segmentText } from "../utils/segmenting";
import { DocumentError, segmentDocument } from "../utils/document";
import { publish } from "../utils/events";
import { deleteObject, putObject } from "../utils/s3";
import { canBeAddressed } from "../utils/recipients";
import { validateMetadata } from "../utils/metadata";

/** One tier's rights as sent; a missing flag takes the default applied at the insert below. */
interface PolicyRightsInput {
  tier: Tier;
  canView?: boolean;
  canClipWord?: boolean;
  canClipPpt?: boolean;
  canClipOutlook?: boolean;
  canShare?: boolean;
  canShareWhole?: boolean;
  canRequestPrint?: boolean;
  canAnnotate?: boolean;
}

/** One person to address: their tiers (a subset of the item's) and optional lease length. */
interface RecipientInput {
  email: string;
  allowedTiers: Tier[];
  leaseTtlOverrideSeconds?: number;
}

/** The POST body. Exactly one of text, html and imageBase64 is read, chosen by contentType. */
interface ContentCreateInput {
  title: string;
  contentType: "text" | "image" | "document";
  text?: string;
  /** contentType "document": the console editor's HTML, images embedded as data: URLs. */
  html?: string;
  imageBase64?: string;
  /** contentType "document": page size, margins, header and footer (shared/page.ts). */
  page?: unknown;
  /** The co-written draft this comes from: the caller's own, deleted with the create. */
  draftId?: string;
  notBefore: string;
  notAfter: string;
  leaseTtlDefaultSeconds?: number;
  maxOfflineGraceSeconds?: number;
  allowedTiers: Tier[];
  /** Optional tag:value notes that travel with the item. */
  metadata?: { tag: string; value: string }[];
  policies?: PolicyRightsInput[];
  recipients?: RecipientInput[];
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
 * @module api/content.post
 * POST /api/content - upload, segment, envelope-encrypt, upload ciphertext
 * to RustFS and address one item in a single call (milestone 2). User cert
 * with canCreate only (401/403). All validation (window/TTL/tiers, recipient
 * tier subsets, image caps, per-creator quotas) happens before any DB/S3
 * write; rows + audit then commit in one transaction (objects uploaded
 * first, so a failure leaves at most unreferenced ciphertext). 413 over quota.
 *
 * Called by: create() in app/pages/content/new.vue; also the test helpers and tests/manual scripts.
 * @returns `{ id, title, contentType, status, segments, recipients }`: segments as id/index/kind/size,
 *   recipients as a count.
 * @throws 401, 403, 413 (see above); 400 with the first problem found.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({
      statusCode: 401,
      statusMessage: "a user client certificate is required to create content",
    });
  }

  const [creator] = await db
    .select({ canCreate: users.canCreate })
    .from(users)
    .where(eq(users.id, mtls.userId))
    .limit(1);
  if (!creator?.canCreate) {
    throw createError({ statusCode: 403, statusMessage: "you don't have permission to create content" });
  }

  // Per-creator quotas (T-31): bound DB/S3 growth from one compromised or
  // runaway creator. A revoked item still has its blobs, so only deleting it
  // frees quota; 0 disables. The item count is checked before any
  // segmentation work, the byte total once the new item's size is known.
  const quotaMax = Number(process.env.CONTENT_QUOTA_MAX_ITEMS ?? 1000);
  if (quotaMax > 0) {
    const [{ n }] = await db
      .select({ n: count() })
      .from(content)
      .where(and(eq(content.createdBy, mtls.userId), isNull(content.deletedAt)));
    if (Number(n) >= quotaMax) {
      throw createError({ statusCode: 413, statusMessage: `you already have ${quotaMax} items; delete one before creating more` });
    }
  }

  const body = await readBody<ContentCreateInput>(event);

  if (!body?.title) badRequest("title is required");
  if (body.contentType !== "text" && body.contentType !== "image" && body.contentType !== "document") {
    badRequest("contentType must be 'text', 'image' or 'document'");
  }
  if (body.contentType === "document" && typeof body.html !== "string") {
    badRequest("html is required for contentType 'document'");
  }
  if (body.contentType === "text" && !body.text) {
    badRequest("text is required for contentType 'text'");
  }
  if (body.contentType === "image" && !body.imageBase64) {
    badRequest("imageBase64 is required for contentType 'image'");
  }

  let metadata;
  try {
    metadata = validateMetadata(body.metadata);
  } catch (err) {
    badRequest((err as Error).message);
  }

  const notBefore = new Date(body.notBefore);
  const notAfter = new Date(body.notAfter);
  const leaseTtlDefaultSeconds = body.leaseTtlDefaultSeconds ?? 600;
  const maxOfflineGraceSeconds = body.maxOfflineGraceSeconds ?? 0;
  const allowedTiers = body.allowedTiers;

  try {
    validatePolicyWindow({
      notBefore,
      notAfter,
      leaseTtlDefaultSeconds,
      maxOfflineGraceSeconds,
      allowedTiers,
    });
  } catch (err) {
    badRequest((err as Error).message);
  }

  const policyInputs = body.policies ?? [];
  for (const p of policyInputs) {
    if (!isTier(p.tier) || !allowedTiers.includes(p.tier)) {
      badRequest(`policy tier ${p.tier} is not in allowedTiers`);
    }
  }

  // Resolve + validate recipients before writing anything, so a bad
  // recipient list fails cleanly instead of leaving a half-created item.
  const recipientInputs: {
    userId: string;
    allowedTiers: Tier[];
    leaseTtlOverrideSeconds: number;
  }[] = [];
  for (const r of body.recipients ?? []) {
    const [userRow] = await db.select().from(users).where(eq(users.email, r.email)).limit(1);
    if (!userRow) badRequest(`no such recipient: ${r.email}`);
    if (!(await canBeAddressed(userRow))) badRequest(`${r.email} can't receive content`);
    // Both validators throw plain Errors; anything outside this try is a 500.
    let leaseTtlOverrideSeconds: number;
    try {
      validateSubsetTiers(r.allowedTiers, allowedTiers, `recipient ${r.email}`);
      leaseTtlOverrideSeconds = validateLeaseTtlOverride(r.leaseTtlOverrideSeconds, leaseTtlDefaultSeconds);
    } catch (err) {
      badRequest((err as Error).message);
    }
    recipientInputs.push({
      userId: userRow.id,
      allowedTiers: r.allowedTiers,
      leaseTtlOverrideSeconds,
    });
  }

  const draft = body.draftId ? await findDraft(body.draftId, mtls.userId, true) : undefined;
  const draftReaders = draft ? await draftEveryone(draft.id, draft.ownerId) : [];

  // Segment before writing any DB rows - a bad image shouldn't leave a
  // half-created content item behind.
  /** A segment before encryption. blockIndex is set for documents, tile for pictures. */
  type PlainSegment = {
    kind: "text_paragraph" | "image_tile" | "rich_text" | "page_text";
    buffer: Buffer;
    blockIndex?: number;
    /** A document block's column (utils/document.ts ColumnPlace). */
    place?: [number, number, number];
    tile?: { left: number; top: number; width: number; height: number };
  };
  let plainSegments: PlainSegment[];
  let page: Exclude<ReturnType<typeof parsePage>, string> | undefined;
  if (body.contentType === "document" && body.page !== undefined) {
    const parsed = parsePage(body.page);
    if (typeof parsed === "string") badRequest(parsed);
    page = parsed;
  }
  let imageWidth: number | undefined;
  let imageHeight: number | undefined;
  if (body.contentType === "text") {
    plainSegments = segmentText(body.text!).map((p) => ({
      kind: "text_paragraph" as const,
      buffer: Buffer.from(p, "utf8"),
    }));
    if (plainSegments.length === 0) badRequest("text produced no segments");
  } else if (body.contentType === "document") {
    let blocks;
    try {
      blocks = await segmentDocument(body.html!);
    } catch (e) {
      if (e instanceof DocumentError) badRequest(e.message);
      throw e;
    }
    plainSegments = blocks.flatMap((b, blockIndex) =>
      b.kind === "text"
        ? [{ kind: "rich_text" as const, buffer: Buffer.from(JSON.stringify(b.text), "utf8"), blockIndex, place: b.place }]
        : b.tiles.map((t) => ({
            kind: "image_tile" as const,
            buffer: t.buffer,
            blockIndex,
            place: b.place,
            tile: { left: t.left, top: t.top, width: t.width, height: t.height },
          })),
    );
    // Last, so that it is outside every selection's segment range.
    if (page && (page.text.header || page.text.footer)) {
      plainSegments.push({ kind: "page_text", buffer: Buffer.from(JSON.stringify(page.text), "utf8") });
    }
  } else {
    const image = Buffer.from(body.imageBase64!, "base64");
    let tiles;
    try {
      tiles = await segmentImage(image);
    } catch (e) {
      // Pixel/tile caps (T-31) refuse before any tiling work happens.
      badRequest((e as Error).message);
    }
    plainSegments = tiles.map((t) => ({
      kind: "image_tile" as const,
      buffer: t.buffer,
      tile: { left: t.left, top: t.top, width: t.width, height: t.height },
    }));
    // The tiles cover the picture edge to edge, so the furthest corner is its size.
    imageWidth = Math.max(...tiles.map((t) => t.left + t.width));
    imageHeight = Math.max(...tiles.map((t) => t.top + t.height));
  }

  // The byte quota (T-31), over what is stored for every item not deleted. Like the item count it
  // is not locked, so requests in flight together can pass it by what the rate limit allows.
  const quotaBytes = Number(process.env.CONTENT_QUOTA_MAX_BYTES ?? 10 * 1024 ** 3);
  if (quotaBytes > 0) {
    const [used] = await db
      .select({ n: sum(segments.sizeBytes) })
      .from(segments)
      .innerJoin(content, eq(segments.contentId, content.id))
      .where(and(eq(content.createdBy, mtls.userId), isNull(content.deletedAt)));
    if (Number(used?.n ?? 0) + plainSegments.reduce((n, s) => n + s.buffer.length, 0) > quotaBytes) {
      throw createError({ statusCode: 413, statusMessage: "this would put you over your storage quota; delete items to free space" });
    }
  }

  // Encrypt and upload every segment first, then write all the rows and the
  // audit entry in one transaction (threat model T-13). A failure before the
  // commit never leaves a half-created item or one without its audit entry,
  // and the blobs already uploaded are deleted: with no row, nothing would
  // count them against the quota (T-31).
  const contentId = randomUUID();
  const uploaded: string[] = [];
  const discard = async (err: unknown): Promise<never> => {
    // A commit whose answer was lost must keep its blobs; so must an unreachable database.
    const kept = await db.select({ id: content.id }).from(content).where(eq(content.id, contentId))
      .then((rows) => rows.length > 0, () => true);
    if (!kept) await Promise.allSettled(uploaded.map((key) => deleteObject(key)));
    throw err;
  };
  // A long script is thousands of segments: a batch at a time, so neither the key server nor the
  // object store gets them all at once.
  const encrypted: (PlainSegment & { blob: Buffer; wrappedDek: string; objectKey: string })[] = [];
  for (let from = 0; from < plainSegments.length; from += 32) {
    // allSettled, so that no upload is still running when a failure is cleaned up
    const batch = await Promise.allSettled(plainSegments.slice(from, from + 32).map(async (seg, i) => {
      const { blob, dek } = encryptSegment(seg.buffer);
      const objectKey = `content/${contentId}/segments/${from + i}`;
      const wrappedDek = await wrapKey(dek);
      uploaded.push(objectKey);
      await putObject(objectKey, blob);
      return { ...seg, blob, wrappedDek, objectKey };
    }));
    for (const result of batch) {
      if (result.status === "rejected") await discard(result.reason);
      else encrypted.push(result.value);
    }
  }

  const { contentRow, segmentSummaries } = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(content)
      .values({
        id: contentId,
        title: body.title,
        metadata,
        pageSetup: page?.setup,
        contentType: body.contentType,
        createdBy: mtls.userId,
        notBefore,
        notAfter,
        leaseTtlDefaultSeconds,
        maxOfflineGraceSeconds,
        allowedTiers,
        imageWidth,
        imageHeight,
        status: "active",
      })
      .returning();

    if (draft) await tx.delete(drafts).where(eq(drafts.id, draft.id)); // members go with it

    if (policyInputs.length > 0) {
      await tx.insert(policies).values(
        policyInputs.map((p) => ({
          contentId,
          tier: p.tier,
          canView: p.canView ?? true,
          canClipWord: p.canClipWord ?? false,
          canClipPpt: p.canClipPpt ?? false,
          canClipOutlook: p.canClipOutlook ?? false,
          canShare: p.canShare ?? false,
          canShareWhole: p.canShareWhole ?? false,
          canRequestPrint: p.canRequestPrint ?? false,
          canAnnotate: p.canAnnotate ?? true,
        })),
      );
    }

    if (recipientInputs.length > 0) {
      await tx.insert(contentRecipients).values(
        recipientInputs.map((r) => ({
          contentId,
          userId: r.userId,
          allowedTiers: r.allowedTiers,
          leaseTtlOverrideSeconds: r.leaseTtlOverrideSeconds,
          addressedBy: mtls.userId,
        })),
      );
    }

    const summaries: { id: string; segmentIndex: number; kind: string; sizeBytes: number }[] = [];
    // in slices: one statement has a limit on its parameters
    for (let from = 0; from < encrypted.length; from += 500) {
      const rows = await tx
        .insert(segments)
        .values(encrypted.slice(from, from + 500).map(({ kind, blob, wrappedDek, objectKey, tile, blockIndex, place }, i) => ({
          contentId,
          segmentIndex: from + i,
          kind,
          objectKey,
          wrappedDek,
          sizeBytes: blob.length,
          tileLeft: tile?.left,
          tileTop: tile?.top,
          tileWidth: tile?.width,
          tileHeight: tile?.height,
          blockIndex,
          place,
        })))
        .returning({ id: segments.id, segmentIndex: segments.segmentIndex, kind: segments.kind, sizeBytes: segments.sizeBytes });
      summaries.push(...rows.sort((a, b) => a.segmentIndex - b.segmentIndex));
    }

    await appendAudit("content.created", mtls.userId, contentId, {
      contentType: row.contentType,
      segmentCount: summaries.length,
      recipientCount: recipientInputs.length,
    }, tx);
    return { contentRow: row, segmentSummaries: summaries };
  }).catch(discard);

  if (draft) for (const p of draftReaders) publish(p, { type: "draft", draftId: draft.id, gone: true });
  for (const r of recipientInputs) publish(r.userId, { type: "new-content", contentId });

  return {
    id: contentRow.id,
    title: contentRow.title,
    contentType: contentRow.contentType,
    status: contentRow.status,
    segments: segmentSummaries,
    recipients: recipientInputs.length,
  };
});
