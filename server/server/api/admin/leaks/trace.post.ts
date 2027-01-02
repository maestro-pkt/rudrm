/**
 * @module api/admin/leaks/trace.post
 * POST /api/admin/leaks/trace {imageBase64, contentId?, crop?} - says whose copy a leaked picture
 * shows, from the visible marks and, once the item is known, the hidden one. Admin cert only.
 * Nothing is stored but an audit row ("leak.traced"), written before the answer. The answer never
 * holds item content, nor a view code that doesn't belong to the picture.
 *
 * Called by: LeakTrace.vue.
 * @returns see the end of the handler.
 * @throws 401 without a user certificate, 403 for a non-admin, 400 for a bad body or picture,
 *   404 unknown or deleted item, 413 picture too large, 429 another trace is running, 504 too slow.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../../db";
import { content, licenses, users } from "../../../db/schema";
import { appendAudit } from "../../../utils/audit";
import { requireAdmin } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import {
  type Crop,
  MAX_CHANCE,
  matchJob,
  runTracer,
  TRACE_LIMITS,
  type TracerMatch,
  type TracerRead,
  type VisibleFinding,
  weigh,
} from "../../../utils/leak-trace";

const bad = (statusMessage: string) =>
  createError({ statusCode: 400, statusMessage });

/** PNG, JPEG or WebP, by its first bytes. */
const isPicture = (b: Buffer) =>
  b
    .subarray(0, 8)
    .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
  b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
  (b.toString("latin1", 0, 4) === "RIFF" &&
    b.toString("latin1", 8, 12) === "WEBP");

function readCrop(c: unknown): Crop | undefined {
  if (c === undefined || c === null) return undefined;
  const { left, top, width, height } = c as Crop;
  const share = (v: unknown) => typeof v === "number" && v >= 0 && v <= 1;
  if (![left, top, width, height].every(share) || width <= 0 || height <= 0)
    throw bad("crop must be shares of the picture, 0 to 1");
  return { left, top, width, height };
}

/** The matching is heavy, so one runs at a time. */
let running = false;

export default defineEventHandler(async (event) => {
  const admin = await requireAdmin(event);
  const body = await readBody<{
    imageBase64?: unknown;
    contentId?: unknown;
    crop?: unknown;
  }>(event);
  if (typeof body?.imageBase64 !== "string")
    throw bad("imageBase64 is required");
  const leak = Buffer.from(body.imageBase64, "base64");
  if (leak.length > TRACE_LIMITS.imageBytes)
    throw createError({
      statusCode: 413,
      statusMessage: "the picture is over 20 MB",
    });
  if (!isPicture(leak)) throw bad("the picture must be PNG, JPEG or WebP");
  const crop = readCrop(body.crop);
  const chosen =
    body.contentId == null
      ? null
      : assertUuid(String(body.contentId), "contentId");

  if (running)
    throw createError({
      statusCode: 429,
      statusMessage: "another trace is running; try again in a minute",
    });
  running = true;
  try {
    // 1. The visible marks, and whether we gave that number and code out together.
    const read = (await runTracer(leak, { kind: "read" }, crop)) as TracerRead;
    const issued: { licenseId: string; contentId: string; issuedAt: Date }[] =
      [];
    const check = async ({
      userNumber,
      viewCode,
    }: TracerRead["morse"]): Promise<VisibleFinding> => {
      const [person] = userNumber
        ? await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.userNumber, userNumber))
            .limit(1)
        : [];
      if (!userNumber)
        return { userNumber, viewCode, userId: null, status: "none" };
      if (!person)
        return { userNumber, viewCode, userId: null, status: "not-issued" };
      if (!viewCode)
        return {
          userNumber,
          viewCode,
          userId: person.id,
          status: "number-only",
        };
      const rows = await db
        .select({
          licenseId: licenses.id,
          contentId: licenses.contentId,
          issuedAt: licenses.issuedAt,
        })
        .from(licenses)
        .where(
          and(eq(licenses.userId, person.id), eq(licenses.viewCode, viewCode)),
        )
        .orderBy(desc(licenses.issuedAt));
      const row = rows.find((r) => r.contentId === chosen) ?? rows[0];
      if (row) issued.push(row);
      return {
        userNumber,
        viewCode,
        userId: person.id,
        status: row ? "issued" : "not-issued",
      };
    };
    const morse = await check(read.morse);
    const sides = await check(read.sides);

    // 2. The hidden mark, for the item the code belongs to or the admin chose.
    const itemId = issued[0]?.contentId ?? chosen;
    const [item] = itemId
      ? await db
          .select({
            id: content.id,
            title: content.title,
            deletedAt: content.deletedAt,
          })
          .from(content)
          .where(eq(content.id, itemId))
          .limit(1)
      : [];
    if (chosen && itemId === chosen && (!item || item.deletedAt))
      throw createError({ statusCode: 404, statusMessage: "not found" });
    let match: (TracerMatch & { left: number }) | null = null;
    if (item && !item.deletedAt) {
      const { job, parts, left } = await matchJob(item.id);
      match = {
        ...((await runTracer(leak, job, crop, parts)) as TracerMatch),
        left,
      };
    }
    const hidden =
      match?.best && match.best.chance < MAX_CHANCE ? match.best : null;

    // 3. What it adds up to.
    const result = weigh(hidden?.id ?? null, [morse, sides]);
    const ids = [
      ...new Set(
        [result.userId, hidden?.id, morse.userId, sides.userId].filter(
          (v): v is string => !!v,
        ),
      ),
    ];
    const people = ids.length
      ? await db
          .select({
            id: users.id,
            displayName: users.displayName,
            email: users.email,
            userNumber: users.userNumber,
          })
          .from(users)
          .where(inArray(users.id, ids))
      : [];
    const who = (id: string | null | undefined) =>
      people.find((p) => p.id === id) ?? null;
    const opening = issued[0] ?? null;
    await appendAudit("leak.traced", admin.userId, item?.id ?? null, {
      verdict: result.verdict,
      matchedUserId: result.userId,
      licenseId: opening?.licenseId ?? null,
      methods: [
        hidden && "hidden",
        morse.status !== "none" && "morse",
        sides.status !== "none" && "sides",
      ].filter(Boolean),
      imageSha256: createHash("sha256").update(leak).digest("hex"),
    });

    // Only a number: the items this person opened, so the admin can check the hidden mark.
    const suggestions =
      result.verdict === "weak" && !item && result.userId
        ? await db
            .selectDistinct({ id: content.id, title: content.title })
            .from(licenses)
            .innerJoin(content, eq(content.id, licenses.contentId))
            .where(
              and(
                eq(licenses.userId, result.userId),
                isNull(content.deletedAt),
              ),
            )
            .limit(50)
        : [];
    const shown = (f: VisibleFinding) => ({
      status: f.status,
      userNumber: f.userNumber,
      viewCode: f.viewCode,
      person: who(f.userId),
    });
    return {
      verdict: result.verdict,
      person: who(result.userId),
      altered: result.altered,
      item: item
        ? { id: item.id, title: item.title, deleted: !!item.deletedAt }
        : null,
      // The code belongs to another item than the admin chose.
      otherItem: !!chosen && !!item && item.id !== chosen,
      openedAt: opening?.issuedAt ?? null,
      hidden: {
        checked: !!match,
        person: who(hidden?.id),
        chance: hidden?.chance ?? null,
        letters: match?.letters ?? 0,
        pictures: match?.pictures ?? 0,
        notCompared: (match?.skipped ?? 0) + (match?.left ?? 0),
      },
      morse: shown(morse),
      sides: shown(sides),
      suggestions,
    };
  } finally {
    running = false;
  }
});
