// POST /api/content - milestone 2 (plan.md §10): upload, segment, envelope-
// encrypt, and address content in one call. Requires a user client cert
// (not a device cert) - see server/middleware/mtls.ts.
import { drafts } from "../db/schema";
import { draftEveryone, findDraft } from "../utils/drafts";
import { randomUUID } from "node:crypto";
import { createError, defineEventHandler, readBody } from "h3";
import { and, count, eq, isNull, sum } from "drizzle-orm";
import { db } from "../db";
import {
  content,
  contentRecipients,
  policies,
  segments,
  users,
} from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";
import { appendAudit } from "../utils/audit";
import {
  isTier,
  validateLeaseTtlOverride,
  validatePolicyWindow,
  validateSubsetTiers,
  type Tier,
} from "../utils/policy";
import { publish } from "../utils/events";
import { expandGroups, type Skipped } from "../utils/groups";
import { deleteObject } from "../utils/s3";
import {
  plainContent,
  storeSegments,
  type ContentBody,
} from "../utils/content-body";
import { viaDetail } from "../utils/oauth";
import { canBeAddressed, normalizeEmail } from "../utils/recipients";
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
  /** Instead of `email`: everyone on this group of the caller's (utils/groups.ts). */
  groupId?: string;
  allowedTiers: Tier[];
  leaseTtlOverrideSeconds?: number;
}

/** The POST body: the content fields (utils/content-body.ts) and everything about the item. */
interface ContentCreateInput extends ContentBody {
  title: string;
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
  /** The sender's own reference, unique among their items: a retry returns the item already made. */
  externalRef?: string;
  /** Keep it a draft that nobody can open until the creator releases it (PATCH status "active"). */
  hold?: boolean;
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
 * The answer for an item this creator already made with `externalRef`, shaped like a create.
 * Called by: the handler below.
 */
async function alreadyMade(
  userId: string,
  externalRef: string,
  serviceId: string | null,
) {
  const [row] = await db
    .select()
    .from(content)
    .where(
      and(
        eq(content.createdBy, userId),
        eq(content.externalRef, externalRef),
        isNull(content.deletedAt),
        serviceId
          ? eq(content.serviceId, serviceId)
          : isNull(content.serviceId),
      ),
    )
    .limit(1);
  if (!row) return undefined;
  const parts = await db
    .select({
      id: segments.id,
      segmentIndex: segments.segmentIndex,
      kind: segments.kind,
      sizeBytes: segments.sizeBytes,
    })
    .from(segments)
    .where(eq(segments.contentId, row.id))
    .orderBy(segments.segmentIndex);
  const [{ n }] = await db
    .select({ n: count() })
    .from(contentRecipients)
    .where(eq(contentRecipients.contentId, row.id));
  return {
    id: row.id,
    title: row.title,
    contentType: row.contentType,
    status: row.status,
    segments: parts,
    recipients: Number(n),
    existing: true as const,
  };
}

/** What the create transaction yields: the new rows, or the item that beat it to the externalRef. */
type Created = {
  contentRow: typeof content.$inferSelect;
  segmentSummaries: {
    id: string;
    segmentIndex: number;
    kind: string;
    sizeBytes: number;
  }[];
  existing?: Awaited<ReturnType<typeof alreadyMade>>;
};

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
    throw createError({
      statusCode: 403,
      statusMessage: "you don't have permission to create content",
    });
  }

  const body = await readBody<ContentCreateInput>(event);

  const externalRef = body?.externalRef;
  if (
    externalRef !== undefined &&
    (typeof externalRef !== "string" ||
      !externalRef.trim() ||
      externalRef.length > 200)
  ) {
    badRequest("externalRef must be 1 to 200 characters");
  }
  if (body?.hold !== undefined && typeof body.hold !== "boolean")
    badRequest("hold must be true or false");
  // What an outside service submits is always held for the person to release (utils/oauth.ts).
  const via = mtls.viaService;
  const serviceId = via?.serviceId ?? null;
  const hold = via ? true : body?.hold;
  if (via && body?.draftId !== undefined)
    badRequest("a service can't protect a draft");
  if (via && body?.recipients?.some((r) => r?.groupId !== undefined))
    badRequest("a service can't name a group");
  // Before the quota, so that a retry at the limit still finds its item.
  if (externalRef !== undefined) {
    const made = await alreadyMade(mtls.userId, externalRef, serviceId);
    if (made) return made;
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
      .where(
        and(eq(content.createdBy, mtls.userId), isNull(content.deletedAt)),
      );
    if (Number(n) >= quotaMax) {
      throw createError({
        statusCode: 413,
        statusMessage: `you already have ${quotaMax} items; delete one before creating more`,
      });
    }
  }

  if (!body?.title) badRequest("title is required");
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
  const addressed = new Set<string>();
  const skipped: Skipped[] = [];
  for (const r of await expandGroups(mtls.userId, body.recipients ?? [])) {
    const email = normalizeEmail(r?.email);
    if (addressed.has(email)) badRequest(`recipient ${email} given twice`);
    addressed.add(email);
    const [userRow] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (!userRow) badRequest(`no such recipient: ${r.email}`);
    if (!(await canBeAddressed(userRow))) {
      // One lapsed certificate shouldn't stop a send to a whole group.
      if (r.groupId === undefined)
        badRequest(`${r.email} can't receive content`);
      skipped.push({ email, groupId: r.groupId });
      continue;
    }
    // Both validators throw plain Errors; anything outside this try is a 500.
    let leaseTtlOverrideSeconds: number;
    try {
      validateSubsetTiers(r.allowedTiers, allowedTiers, `recipient ${r.email}`);
      leaseTtlOverrideSeconds = validateLeaseTtlOverride(
        r.leaseTtlOverrideSeconds,
        leaseTtlDefaultSeconds,
      );
    } catch (err) {
      badRequest((err as Error).message);
    }
    recipientInputs.push({
      userId: userRow.id,
      allowedTiers: r.allowedTiers,
      leaseTtlOverrideSeconds,
    });
  }

  const draft = body.draftId
    ? await findDraft(body.draftId, mtls.userId, true)
    : undefined;
  const draftReaders = draft
    ? await draftEveryone(draft.id, draft.ownerId)
    : [];

  // Split before writing any DB rows - a bad image shouldn't leave a half-created content item behind.
  const {
    segments: plainSegments,
    page,
    imageWidth,
    imageHeight,
  } = await plainContent(body);

  // The byte quota (T-31), over what is stored for every item not deleted. Like the item count it
  // is not locked, so requests in flight together can pass it by what the rate limit allows.
  const quotaBytes = Number(
    process.env.CONTENT_QUOTA_MAX_BYTES ?? 10 * 1024 ** 3,
  );
  if (quotaBytes > 0) {
    const [used] = await db
      .select({ n: sum(segments.sizeBytes) })
      .from(segments)
      .innerJoin(content, eq(segments.contentId, content.id))
      .where(
        and(eq(content.createdBy, mtls.userId), isNull(content.deletedAt)),
      );
    if (
      Number(used?.n ?? 0) +
        plainSegments.reduce((n, s) => n + s.buffer.length, 0) >
      quotaBytes
    ) {
      throw createError({
        statusCode: 413,
        statusMessage:
          "this would put you over your storage quota; delete items to free space",
      });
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
    const kept = await db
      .select({ id: content.id })
      .from(content)
      .where(eq(content.id, contentId))
      .then(
        (rows) => rows.length > 0,
        () => true,
      );
    if (!kept)
      await Promise.allSettled(uploaded.map((key) => deleteObject(key)));
    throw err;
  };
  const encrypted = await storeSegments(
    `content/${contentId}/segments`,
    plainSegments,
    uploaded,
  ).catch(discard);

  const { contentRow, segmentSummaries, existing } = await db
    .transaction(async (tx) => {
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
          status: hold ? "draft" : "active",
          externalRef,
          serviceId,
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

      const summaries: {
        id: string;
        segmentIndex: number;
        kind: string;
        sizeBytes: number;
      }[] = [];
      // in slices: one statement has a limit on its parameters
      for (let from = 0; from < encrypted.length; from += 500) {
        const rows = await tx
          .insert(segments)
          .values(
            encrypted
              .slice(from, from + 500)
              .map(
                (
                  {
                    kind,
                    blob,
                    wrappedDek,
                    objectKey,
                    tile,
                    blockIndex,
                    place,
                  },
                  i,
                ) => ({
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
                }),
              ),
          )
          .returning({
            id: segments.id,
            segmentIndex: segments.segmentIndex,
            kind: segments.kind,
            sizeBytes: segments.sizeBytes,
          });
        summaries.push(...rows.sort((a, b) => a.segmentIndex - b.segmentIndex));
      }

      await appendAudit(
        "content.created",
        mtls.userId,
        contentId,
        {
          contentType: row.contentType,
          segmentCount: summaries.length,
          recipientCount: recipientInputs.length,
          ...viaDetail(event),
        },
        tx,
      );
      return { contentRow: row, segmentSummaries: summaries };
    })
    .catch(async (err) => {
      // Another request with the same externalRef won: drop these blobs and answer with its item.
      if (
        externalRef !== undefined &&
        (err?.cause?.code ?? err?.code) === "23505"
      ) {
        const made = await alreadyMade(mtls.userId, externalRef, serviceId);
        if (made) {
          await Promise.allSettled(uploaded.map((key) => deleteObject(key)));
          return { existing: made };
        }
      }
      return discard(err);
    })
    .then((result) => result as Created);
  if (existing) return existing;

  if (draft)
    for (const p of draftReaders)
      publish(p, { type: "draft", draftId: draft.id, gone: true });
  // A held item is announced when it is released (PATCH).
  if (!hold)
    for (const r of recipientInputs)
      publish(r.userId, { type: "new-content", contentId });

  return {
    id: contentRow.id,
    title: contentRow.title,
    contentType: contentRow.contentType,
    status: contentRow.status,
    segments: segmentSummaries,
    recipients: recipientInputs.length,
    ...(body.recipients?.some((r) => r?.groupId !== undefined)
      ? { skipped }
      : {}),
  };
});
