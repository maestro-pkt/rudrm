/**
 * @module utils/drafts
 * Drafts that invited people co-write before Protect (api/drafts/*). A draft is one Yjs document,
 * kept as its merged update, encrypted with the draft's own key; the server merges and relays
 * updates and never interprets them. Unlike protected content the server can read a draft.
 * Its owner and members may read and change it; only the owner invites, removes and deletes.
 */
import { randomBytes } from "node:crypto";
import { and, eq, exists, inArray, or } from "drizzle-orm";
import { createError, type H3Event } from "h3";
import { db } from "../db";
import { draftMembers, drafts, users } from "../db/schema";
import { aesGcmDecrypt, aesGcmEncrypt } from "./aes-gcm";
import { publish } from "./events";
import { unwrapKey, wrapKey } from "./kms";
import { canBeAddressed, hasUsableCert } from "./recipients";
import type { MtlsContext } from "../middleware/mtls";

export const DRAFT_LIMITS = {
  /** A draft's merged state, pictures included. */
  maxBytes: 48 * 1024 * 1024,
  maxMembers: 20,
  maxPerOwner: 50,
  maxComments: 500,
  maxCommentChars: 2000,
};

/** The signed-in person. Called by: every drafts route. */
export function draftUser(event: H3Event): string {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user")
    throw createError({
      statusCode: 401,
      statusMessage: "a user client certificate is required",
    });
  return mtls.userId;
}

/** The condition "this person owns or was invited to the draft". Called by: findDraft() and the list. */
export const canSee = (userId: string) =>
  or(
    eq(drafts.ownerId, userId),
    // an invitation counts only while the person may still receive content
    exists(
      db
        .select()
        .from(draftMembers)
        .innerJoin(users, eq(users.id, draftMembers.userId))
        .where(
          and(
            eq(draftMembers.draftId, drafts.id),
            eq(draftMembers.userId, userId),
            eq(users.status, "active"),
            eq(users.canReceive, true),
          ),
        ),
    ),
  );

/**
 * The draft, if this person may see it. To anyone else it doesn't exist (404).
 * @param ownerOnly - also refuse (403) a member who is not the owner.
 */
export async function findDraft(id: string, userId: string, ownerOnly = false) {
  const [row] = /^[0-9a-f-]{36}$/i.test(id)
    ? await db
        .select()
        .from(drafts)
        .where(and(eq(drafts.id, id), canSee(userId)))
        .limit(1)
    : [];
  if (!row)
    throw createError({ statusCode: 404, statusMessage: "no such draft" });
  if (ownerOnly && row.ownerId !== userId)
    throw createError({
      statusCode: 403,
      statusMessage: "only the draft's owner can do that",
    });
  return row;
}

/** Everyone who may see the draft: who an update is pushed to. */
export async function draftPeople(
  id: string,
  ownerId: string,
): Promise<string[]> {
  // Asked at each push: an event stream opened before someone was disabled, or their certificate
  // revoked, is still open.
  const rows = await db
    .select()
    .from(users)
    .where(
      or(
        eq(users.id, ownerId),
        inArray(
          users.id,
          db
            .select({ id: draftMembers.userId })
            .from(draftMembers)
            .where(eq(draftMembers.draftId, id)),
        ),
      ),
    );
  const allowed = await Promise.all(
    rows.map((u) =>
      u.id === ownerId
        ? u.status === "active" && hasUsableCert(u.id)
        : canBeAddressed(u),
    ),
  );
  return rows.filter((_, i) => allowed[i]).map((u) => u.id);
}

/**
 * The owner and everyone ever invited and not removed, allowed in or not: who hears that a draft
 * is gone. That push carries only its id, and a page left open should close.
 */
export async function draftEveryone(
  id: string,
  ownerId: string,
): Promise<string[]> {
  const rows = await db
    .select({ userId: draftMembers.userId })
    .from(draftMembers)
    .where(eq(draftMembers.draftId, id));
  return [ownerId, ...rows.map((r) => r.userId)];
}

/** The members with their names, for the draft page. */
export async function draftMembersOf(id: string) {
  return db
    .select({
      userId: users.id,
      email: users.email,
      displayName: users.displayName,
    })
    .from(draftMembers)
    .innerJoin(users, eq(users.id, draftMembers.userId))
    .where(eq(draftMembers.draftId, id));
}

/** Unwrapped draft keys, so that a keystroke doesn't cost a key-server call. */
const keys = new Map<string, Buffer>();
/** Called by: openState() and sealState(). */
async function draftKey(wrapped: string): Promise<Buffer> {
  let key = keys.get(wrapped);
  if (!key) {
    keys.set(wrapped, (key = await unwrapKey(wrapped)));
    if (keys.size > 200) keys.delete(keys.keys().next().value!);
  }
  return key;
}
/** A comment's text, sealed with the draft's key as the draft itself is. */
export const openText = async (row: { wrappedDek: string }, sealed: string) =>
  (await openState({ ...row, state: sealed })).toString("utf8");
export const sealText = (row: { wrappedDek: string }, text: string) =>
  sealState(row.wrappedDek, Buffer.from(text, "utf8"));

/** Tells everyone on the draft to read its comments again. */
export async function commentsChanged(draft: { id: string; ownerId: string }) {
  for (const p of await draftPeople(draft.id, draft.ownerId))
    publish(p, { type: "draft", draftId: draft.id, comments: true });
}

/** A new draft's wrapped key. */
export const newDraftKey = () => wrapKey(randomBytes(32));
/** The merged update a row holds, or nothing for a new draft. */
export async function openState(row: {
  state: string;
  wrappedDek: string;
}): Promise<Buffer> {
  return row.state
    ? aesGcmDecrypt(
        await draftKey(row.wrappedDek),
        Buffer.from(row.state, "base64"),
      )
    : Buffer.alloc(0);
}
/** A merged update as a row holds it. */
export async function sealState(
  wrappedDek: string,
  state: Uint8Array,
): Promise<string> {
  return aesGcmEncrypt(await draftKey(wrappedDek), Buffer.from(state)).toString(
    "base64",
  );
}
