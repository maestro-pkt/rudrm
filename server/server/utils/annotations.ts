/**
 * @module utils/annotations
 * A person's private layer of annotations on one item: one row in
 * annotation_layers, with its own key wrapped by the KMS like a segment's, and
 * one encrypted row per annotation. Everything in an annotation is encrypted,
 * its position too, because notes quote the content.
 *
 * Who may read one: only its author, and only under a live lease on the item
 * (api/annotations/index.get.ts). Keys go out with the lease
 * (utils/lease-core.ts). A layer belongs to the user, not to a certificate or
 * an access path, so it is still there after an extension or a new certificate.
 *
 * Retention: deleted ANNOTATION_RETENTION_DAYS after the author last had a
 * lease on the item (plugins/annotation-retention.ts), and with the item. Past
 * that date a layer is treated as gone even before the purge gets to it.
 */
import { randomBytes } from "node:crypto";
import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import {
  annotationLayers,
  annotations,
  content,
  policies,
} from "../db/schema.ts";
import {
  ANNOTATION_LIMITS,
  annotationProblem,
  annotationSegments,
  type Annotation,
} from "../../shared/annotations.ts";
import { aesGcmDecrypt, aesGcmEncrypt } from "./aes-gcm.ts";
import { appendAudit, type Tx } from "./audit.ts";
import { isUuid } from "./ids.ts";
import { unwrapKey, wrapKey } from "./kms.ts";
import type { Tier } from "./policy.ts";

const DAY = 24 * 3600e3;

/**
 * Days a layer is kept after its author last opened the item. A bad setting falls back to 90 rather
 * than deleting early.
 * Called by: cutoff() and keptUntil().
 * @param setting - the raw setting; a parameter so unit tests can pass one.
 */
export function retentionDays(
  setting = process.env.ANNOTATION_RETENTION_DAYS,
): number {
  const n = Number(setting || 90);
  return Number.isFinite(n) && n > 0 ? n : 90;
}

/**
 * When a layer last used at `lastAccessedAt` is deleted.
 * Called by: layersKeptUntil(), saveChanges() and issueLease() in utils/lease-core.ts.
 */
export function keptUntil(lastAccessedAt: Date): Date {
  return new Date(lastAccessedAt.getTime() + retentionDays() * DAY);
}

/**
 * Layers last used at or before this are past their date.
 * Called by: every query here that must skip or purge expired layers.
 */
const cutoff = () => new Date(Date.now() - retentionDays() * DAY);

/**
 * The WHERE clause for one person's layer on one item.
 * Called by: findLayer(), saveChanges() and deleteLayer().
 */
const mine = (contentId: string, userId: string) =>
  and(
    eq(annotationLayers.contentId, contentId),
    eq(annotationLayers.userId, userId),
  );

/**
 * The person's layer on an item, unless it is past its date (async DB read).
 * Called by: saveChanges(), issueLease() in utils/lease-core.ts and api/annotations/index.get.ts.
 * @returns the layer row, or undefined.
 */
export async function findLayer(contentId: string, userId: string) {
  const [row] = await db
    .select()
    .from(annotationLayers)
    .where(
      and(
        mine(contentId, userId),
        gt(annotationLayers.lastAccessedAt, cutoff()),
      ),
    )
    .limit(1);
  return row;
}

/**
 * Until when a person's layers on these items are kept: contentId -> date (async DB read).
 * Called by: api/content/received.get.ts and api/shares/inbox.get.ts.
 */
export async function layersKeptUntil(
  userId: string,
  contentIds: string[],
): Promise<Map<string, Date>> {
  if (!contentIds.length) return new Map();
  const rows = await db
    .select({
      contentId: annotationLayers.contentId,
      at: annotationLayers.lastAccessedAt,
    })
    .from(annotationLayers)
    .where(
      and(
        eq(annotationLayers.userId, userId),
        inArray(annotationLayers.contentId, contentIds),
        gt(annotationLayers.lastAccessedAt, cutoff()),
      ),
    );
  return new Map(rows.map((r) => [r.contentId, keptUntil(r.at)]));
}

/**
 * The layer as one blob under its own key, for a viewer whose lease carries
 * that key. Leaves out annotations on segments outside the lease: someone who
 * now holds only a part of the item doesn't get their old notes on the rest.
 * Called by: api/annotations/index.get.ts.
 * @param layer - the caller's own layer.
 * @param segmentIds - the segments of the caller's lease.
 * @returns iv || authTag || ciphertext of a JSON list of { id, rev, data }.
 */
export async function readLayer(
  layer: typeof annotationLayers.$inferSelect,
  segmentIds: string[],
): Promise<Buffer> {
  const rows = await db
    .select()
    .from(annotations)
    .where(eq(annotations.layerId, layer.id))
    .orderBy(annotations.seq);
  const dek = await unwrapKey(layer.wrappedDek);
  const visible = new Set(segmentIds);
  const items: { id: string; rev: number; data: Annotation }[] = [];
  for (const row of rows) {
    const data = JSON.parse(
      aesGcmDecrypt(dek, Buffer.from(row.ciphertext, "base64")).toString(
        "utf8",
      ),
    ) as Annotation;
    if (annotationSegments(data).every((s) => visible.has(s)))
      items.push({ id: row.id, rev: row.rev, data });
  }
  const blob = aesGcmEncrypt(dek, Buffer.from(JSON.stringify(items), "utf8"));
  dek.fill(0);
  return blob;
}

/** One save: annotations made or changed, and ones deleted (with the revision the author last saw). */
export interface Changes {
  put: { id: string; data: Annotation }[];
  remove: { id: string; rev: number }[];
}

/**
 * Checks a save's body before any DB work.
 * Called by: api/annotations/index.post.ts.
 * @param segmentIds - the lease's segments: annotations may only be about these.
 * @param body - the untrusted request body.
 * @returns the changes, with ids in lower case.
 * @throws 400 for anything malformed.
 */
export function parseChanges(body: unknown, segmentIds: string[]): Changes {
  const bad = (statusMessage: string) =>
    createError({ statusCode: 400, statusMessage });
  const { put = [], remove = [] } = (body ?? {}) as Partial<Changes>;
  if (!Array.isArray(put) || !Array.isArray(remove))
    throw bad("put and remove must be arrays");
  if (put.length + remove.length > ANNOTATION_LIMITS.batch)
    throw bad(`at most ${ANNOTATION_LIMITS.batch} changes at a time`);
  const leased = new Set(segmentIds);
  const seen = new Set<string>();
  for (const c of [...put, ...remove]) {
    if (!isUuid(c?.id)) throw bad("each change needs an id that is a UUID");
    if (seen.has(c.id.toLowerCase()))
      throw bad("an annotation is in the save twice");
    seen.add(c.id.toLowerCase());
  }
  for (const c of put) {
    const problem = annotationProblem(c.data);
    if (problem) throw bad(problem);
    if (Buffer.byteLength(JSON.stringify(c.data)) > ANNOTATION_LIMITS.bytes)
      throw bad("an annotation is too large");
    if (!annotationSegments(c.data).every((s) => leased.has(s)))
      throw bad("an annotation is about a segment outside this lease");
  }
  for (const c of remove)
    if (!Number.isInteger(c.rev))
      throw bad("a deletion needs the revision it deletes");
  return {
    put: put.map((c) => ({ id: c.id.toLowerCase(), data: c.data })),
    remove: remove.map((c) => ({ id: c.id.toLowerCase(), rev: c.rev })),
  };
}

/**
 * Saves changes to a person's layer, making it on the first one (async, one
 * transaction). The last change to an annotation wins; a deletion of a
 * revision that has since changed is ignored, so an edit beats a deletion.
 * Called by: api/annotations/index.post.ts.
 * @param contentId - the item.
 * @param userId - the author.
 * @param tier - the tier of the caller's license, whose rules apply.
 * @param changes - the checked changes (parseChanges).
 * @returns the new revisions and how long the layer is kept, or null dates if there is no layer.
 * @throws 404 item deleted, 403 annotating is off for this tier, 413 the layer is full.
 */
export async function saveChanges(
  contentId: string,
  userId: string,
  tier: Tier,
  changes: Changes,
) {
  // Outside the transaction: the KMS may be slow. Unused if the layer exists by then.
  const fresh = randomBytes(32);
  const layerBefore = await findLayer(contentId, userId);
  const freshWrapped =
    !layerBefore && changes.put.length ? await wrapKey(fresh) : undefined;

  return db.transaction(async (tx) => {
    // Held until commit: a delete of the item waits, then removes what was saved here.
    const [item] = await tx
      .select({ deletedAt: content.deletedAt })
      .from(content)
      .where(eq(content.id, contentId))
      .for("share");
    if (!item || item.deletedAt)
      throw createError({ statusCode: 404, statusMessage: "not found" });
    const [rules] = await tx
      .select({ canAnnotate: policies.canAnnotate })
      .from(policies)
      .where(and(eq(policies.contentId, contentId), eq(policies.tier, tier)))
      .limit(1);
    if (!rules?.canAnnotate)
      throw createError({
        statusCode: 403,
        statusMessage: "annotating isn't allowed on this item",
      });

    const now = new Date();
    if (freshWrapped) {
      // One past its date that the purge hasn't reached yet: start again.
      await tx
        .delete(annotationLayers)
        .where(
          and(
            mine(contentId, userId),
            lte(annotationLayers.lastAccessedAt, cutoff()),
          ),
        );
      const made = await tx
        .insert(annotationLayers)
        .values({
          contentId,
          userId,
          wrappedDek: freshWrapped,
          lastAccessedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: annotationLayers.id });
      if (made.length)
        await appendAudit("annotations.created", userId, contentId, {}, tx);
    }
    const [layer] = await tx
      .select()
      .from(annotationLayers)
      .where(mine(contentId, userId))
      .for("update");
    if (!layer) return { layerId: null, revs: {}, keptUntil: null };

    const revs: Record<string, number> = {};
    if (changes.put.length) {
      // Another request may have made the layer first (onConflictDoNothing); then its key
      // counts, not ours.
      const dek =
        layer.wrappedDek === freshWrapped
          ? fresh
          : await unwrapKey(layer.wrappedDek);
      const saved = await tx
        .insert(annotations)
        .values(
          changes.put.map((c) => ({
            id: c.id,
            layerId: layer.id,
            ciphertext: aesGcmEncrypt(
              dek,
              Buffer.from(JSON.stringify(c.data), "utf8"),
            ).toString("base64"),
          })),
        )
        .onConflictDoUpdate({
          target: [annotations.layerId, annotations.id],
          set: {
            ciphertext: sql`excluded.ciphertext`,
            rev: sql`${annotations.rev} + 1`,
            updatedAt: now,
          },
        })
        .returning({ id: annotations.id, rev: annotations.rev });
      dek.fill(0);
      for (const r of saved) revs[r.id] = r.rev;
    }
    for (const c of changes.remove) {
      await tx
        .delete(annotations)
        .where(
          and(
            eq(annotations.layerId, layer.id),
            eq(annotations.id, c.id),
            eq(annotations.rev, c.rev),
          ),
        );
    }
    if (changes.put.length) {
      const [size] = await tx
        .select({
          n: sql<number>`count(*)::int`,
          bytes: sql<number>`coalesce(sum(length(${annotations.ciphertext})), 0)::int`,
        })
        .from(annotations)
        .where(eq(annotations.layerId, layer.id));
      if (
        size!.n > ANNOTATION_LIMITS.count ||
        size!.bytes > ANNOTATION_LIMITS.layerBytes
      ) {
        throw createError({
          statusCode: 413,
          statusMessage:
            "you have too many annotations on this item; delete some first",
        });
      }
    }
    return {
      layerId: layer.id,
      revs,
      keptUntil: keptUntil(layer.lastAccessedAt),
    };
  });
}

/**
 * Deletes a person's layer, audited (async). Returns whether there was one.
 * Called by: api/annotations/[contentId].delete.ts.
 */
export async function deleteLayer(
  contentId: string,
  userId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const gone = await tx
      .delete(annotationLayers)
      .where(mine(contentId, userId))
      .returning({ id: annotationLayers.id });
    if (gone.length)
      await appendAudit("annotations.deleted", userId, contentId, {}, tx);
    return gone.length > 0;
  });
}

/**
 * Deletes everyone's layers on an item, in the caller's transaction. Returns how many.
 * Called by: api/content/[id].delete.ts.
 */
export async function deleteItemLayers(
  contentId: string,
  tx: Tx,
): Promise<number> {
  return (
    await tx
      .delete(annotationLayers)
      .where(eq(annotationLayers.contentId, contentId))
      .returning({ id: annotationLayers.id })
  ).length;
}

/**
 * Deletes every layer past its date, audited as one count (async). Safe to run in several servers at once.
 * Called by: plugins/annotation-retention.ts, at start and every hour.
 */
export async function purgeExpiredLayers(): Promise<number> {
  return db.transaction(async (tx) => {
    const gone = await tx
      .delete(annotationLayers)
      .where(lte(annotationLayers.lastAccessedAt, cutoff()))
      .returning({ id: annotationLayers.id });
    if (gone.length)
      await appendAudit(
        "annotations.purged",
        null,
        null,
        { layers: gone.length },
        tx,
      );
    return gone.length;
  });
}

/**
 * Delete everyone's annotations on an item that are about segments it no longer has: they quote
 * text that was replaced.
 * Called by: api/content/[id]/body.put.ts.
 * @param gone - ids of the removed segments.
 */
export async function dropAnnotationsOn(
  contentId: string,
  gone: Set<string>,
): Promise<void> {
  if (!gone.size) return;
  const layers = await db
    .select()
    .from(annotationLayers)
    .where(eq(annotationLayers.contentId, contentId));
  for (const layer of layers) {
    const rows = await db
      .select()
      .from(annotations)
      .where(eq(annotations.layerId, layer.id));
    if (!rows.length) continue;
    const dek = await unwrapKey(layer.wrappedDek);
    const stale = rows.filter((row) => {
      const data = JSON.parse(
        aesGcmDecrypt(dek, Buffer.from(row.ciphertext, "base64")).toString(
          "utf8",
        ),
      ) as Annotation;
      return annotationSegments(data).some((s) => gone.has(s));
    });
    dek.fill(0);
    // An annotation's id is only unique within its layer.
    if (stale.length) {
      await db.delete(annotations).where(
        and(
          eq(annotations.layerId, layer.id),
          inArray(
            annotations.id,
            stale.map((r) => r.id),
          ),
        ),
      );
    }
  }
}
