/**
 * @module api/drafts/[id]/updates.post
 * `POST /api/drafts/:id/updates` `{ client, update?, awareness?, title? }` - merges a member's Yjs
 * update into the draft and pushes it, with their caret (`awareness`, not kept), to everyone else
 * on it over /api/events. `client` is the sender's Yjs client id, so it can ignore its own echo.
 * Access is read again on every call, so a removed member is out at once.
 * Called by: utils/draft-sync.ts.
 */
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import * as Y from "yjs";
import { db } from "../../../db";
import { drafts } from "../../../db/schema";
import {
  canSee,
  DRAFT_LIMITS,
  draftPeople,
  draftUser,
  findDraft,
  openState,
  sealState,
} from "../../../utils/drafts";
import { publish } from "../../../utils/events";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  // The body first: it can take a while to arrive, and access is what it is when we act.
  const body = await readBody(event);
  const row = await findDraft(getRouterParam(event, "id")!, userId);
  const client = Number(body?.client) || 0;
  const update = typeof body?.update === "string" ? body.update : undefined;
  const awareness =
    typeof body?.awareness === "string" && body.awareness.length < 10_000
      ? body.awareness
      : undefined;
  const title =
    typeof body?.title === "string" ? body.title.trim().slice(0, 200) : "";

  if (update || title) {
    let bytes: Buffer | undefined;
    if (update) {
      bytes = Buffer.from(update, "base64");
      try {
        Y.decodeUpdate(bytes);
      } catch {
        throw createError({
          statusCode: 400,
          statusMessage: "that is not a draft update",
        });
      }
    }
    await db.transaction(async (tx) => {
      // one merge at a time, or a concurrent one would be lost
      const [now] = await tx
        .select()
        .from(drafts)
        .where(and(eq(drafts.id, row.id), canSee(userId)))
        .for("update");
      if (!now)
        throw createError({ statusCode: 404, statusMessage: "no such draft" });
      let state = now.state;
      if (bytes) {
        const old = await openState(now);
        const merged = old.length ? Y.mergeUpdates([old, bytes]) : bytes;
        if (merged.length > DRAFT_LIMITS.maxBytes)
          throw createError({
            statusCode: 413,
            statusMessage: "the draft is too large: remove some pictures",
          });
        state = await sealState(now.wrappedDek, merged);
      }
      await tx
        .update(drafts)
        .set({ state, updatedAt: new Date(), ...(title ? { title } : {}) })
        .where(eq(drafts.id, row.id));
    });
  }
  if (update || awareness) {
    // publish() seals the content with the draft's key, and turns a big update into "read the draft again".
    const push = {
      type: "draft" as const,
      draftId: row.id,
      client,
      awareness,
      update,
      wrappedDek: row.wrappedDek,
    };
    for (const p of await draftPeople(row.id, row.ownerId)) publish(p, push);
  }
  return { ok: true };
});
