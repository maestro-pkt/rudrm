/**
 * @module utils/leak-trace
 * Leak tracing around the image work: starting the tracer process, collecting an item's originals
 * and viewers for it, and weighing what it found (POST /api/admin/leaks/trace). Threat model T-14.
 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { asc, eq } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import { licenses, segments } from "../db/schema.ts";
import { aesGcmDecrypt } from "./aes-gcm.ts";
import { personMark } from "./forensic-mark.ts";
import type { TextWord } from "./forensic-trace.ts";
import { itemMarkKey } from "./item-mark-key.ts";
import { unwrapKey } from "./kms.ts";
import { getObject } from "./s3.ts";
import type { MarkReading } from "./visible-trace.ts";

export const TRACE_LIMITS = {
  /** Size of an uploaded picture. */
  imageBytes: 20 * 1024 * 1024,
  pixels: 40_000_000,
  /** Stored pictures of one item read for one trace; the rest are left out, and the answer says so. */
  originalBytes: 150 * 1024 * 1024,
  ms: 60_000,
};
/** A hidden mark counts only if a chance match for anyone is rarer than this. */
export const MAX_CHANCE = 1e-4;

/** A part of the upload, in shares of its width and height. */
export interface Crop {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface JobBase {
  leakBytes: number;
  maxPixels: number;
  crop?: Crop;
}
export interface MatchJob {
  candidates: { id: string; mark: string }[];
  words: TextWord[];
  pictures: {
    block: number | null;
    width: number;
    height: number;
    tiles: { left: number; top: number; bytes: number }[];
  }[];
}
/** What the tracer process is asked: read the visible marks, or match the hidden ones. */
export type TracerJob = JobBase &
  ({ kind: "read" } | ({ kind: "match" } & MatchJob));
export interface TracerRead {
  morse: MarkReading;
  sides: MarkReading;
}
export interface TracerMatch {
  best: { id: string; score: number; chance: number } | null;
  letters: number;
  pictures: number;
  skipped: number;
}

/**
 * Runs the tracer process on a picture.
 * Called by: api/admin/leaks/trace.post.ts, which runs one at a time.
 * @param parts - the bytes of the tiles the job names, in its order.
 * @throws 400 if the picture can't be read, 504 if it took too long.
 */
export function runTracer(
  leak: Buffer,
  job: { kind: "read" } | ({ kind: "match" } & MatchJob),
  crop?: Crop,
  parts: Buffer[] = [],
): Promise<TracerRead | TracerMatch> {
  const head: TracerJob = {
    ...job,
    leakBytes: leak.length,
    maxPixels: TRACE_LIMITS.pixels,
    crop,
  };
  return new Promise((resolve, reject) => {
    // The source is run as it is, like db/rewrap-keys.ts: Nitro's bundle has no file for it.
    const child = spawn(
      process.execPath,
      [
        "--max-old-space-size=2048",
        join(process.cwd(), "server/trace/trace-child.ts"),
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
        timeout: TRACE_LIMITS.ms,
        killSignal: "SIGKILL",
        // None of the server's secrets.
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          ...(process.env.BASE_FONT_PATH
            ? { BASE_FONT_PATH: process.env.BASE_FONT_PATH }
            : {}),
        },
      },
    );
    let out = "",
      err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    child.stdin.on("error", () => {}); // it ended early; "close" says how
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) {
        try {
          return resolve(JSON.parse(out));
        } catch {
          /* below */
        }
      }
      if (signal)
        return reject(
          createError({
            statusCode: 504,
            statusMessage:
              "tracing took too long; try a smaller part of the picture",
          }),
        );
      console.error("leak tracer failed:", err);
      reject(
        createError({
          statusCode: 400,
          statusMessage: "the picture could not be read",
        }),
      );
    });
    child.stdin.write(`${JSON.stringify(head)}\n`);
    child.stdin.write(leak);
    for (const p of parts) child.stdin.write(p);
    child.stdin.end();
  });
}

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"];

/**
 * A text block's words for the tracer. Bold, italic and small raised or lowered letters are drawn in
 * a changed shape, so those words help to find the place but aren't measured.
 * Called by: matchJob(), and the unit tests.
 * @param rt - a rich_text segment (utils/document.ts RichText).
 */
export function wordsOf(rt: {
  b: string;
  t: string;
  m: [number, number, string][];
}): TextWord[] {
  const heading = HEADINGS.includes(rt.b);
  return [...rt.t.matchAll(/\S+/g)].map((w) => {
    const from = w.index,
      to = from + w[0].length;
    const over = rt.m.filter(([s, e]) => s < to && e > from);
    const face = over.find(([, , f]) => f.startsWith("f:"));
    return {
      text: w[0],
      family: face ? (face[2] === "f:mono" ? "mono" : "serif") : "sans",
      skip:
        heading ||
        over.some(([, , f]) => ["b", "i", "sub", "sup"].includes(f)) ||
        (!!face && (face[0] > from || face[1] < to)),
    };
  });
}

/**
 * The originals of an item and everyone who was ever given a license for it, for the "match" job.
 * Called by: api/admin/leaks/trace.post.ts.
 */
export async function matchJob(contentId: string): Promise<{
  job: { kind: "match" } & MatchJob;
  parts: Buffer[];
  left: number;
}> {
  const key = await itemMarkKey(contentId);
  const people = await db
    .selectDistinct({ id: licenses.userId })
    .from(licenses)
    .where(eq(licenses.contentId, contentId));
  const rows = await db
    .select()
    .from(segments)
    .where(eq(segments.contentId, contentId))
    .orderBy(asc(segments.segmentIndex));
  const words: TextWord[] = [];
  const pictures = new Map<
    string,
    MatchJob["pictures"][number] & { data: Buffer[] }
  >();
  let bytes = 0;
  const leftOut = new Set<string>();
  for (const seg of rows) {
    const tile = seg.kind === "image_tile";
    const id = String(seg.blockIndex);
    if (tile && (bytes > TRACE_LIMITS.originalBytes || leftOut.has(id))) {
      leftOut.add(id);
      pictures.delete(id);
      continue;
    }
    const dek = await unwrapKey(seg.wrappedDek);
    const plain = aesGcmDecrypt(dek, await getObject(seg.objectKey));
    dek.fill(0);
    if (tile) {
      bytes += plain.length;
      const p = pictures.get(id) ?? {
        block: seg.blockIndex,
        width: 0,
        height: 0,
        tiles: [],
        data: [],
      };
      pictures.set(id, p);
      const [left, top] = [seg.tileLeft ?? 0, seg.tileTop ?? 0];
      p.width = Math.max(p.width, left + (seg.tileWidth ?? 0));
      p.height = Math.max(p.height, top + (seg.tileHeight ?? 0));
      p.tiles.push({ left, top, bytes: plain.length });
      p.data.push(plain);
      continue;
    }
    const text = plain.toString("utf8");
    if (seg.kind === "text_paragraph")
      words.push(...wordsOf({ b: "p", t: text, m: [] }));
    else if (seg.kind === "rich_text") {
      const rt = JSON.parse(text) as {
        b: string;
        t: string;
        m: [number, number, string][];
        n?: [number, string][];
      };
      words.push(...wordsOf(rt));
      for (const [, note] of rt.n ?? [])
        words.push(...wordsOf({ b: "p", t: note, m: [] }));
    } else {
      const page = JSON.parse(text) as { header?: string; footer?: string };
      for (const t of [page.header, page.footer])
        if (t) words.push(...wordsOf({ b: "p", t, m: [] }));
    }
  }
  return {
    job: {
      kind: "match",
      candidates: people.map((p) => ({
        id: p.id,
        mark: personMark(key, p.id).toString("base64"),
      })),
      words,
      pictures: [...pictures.values()].map(({ data: _, ...p }) => p),
    },
    parts: [...pictures.values()].flatMap((p) => p.data),
    left: leftOut.size,
  };
}

/** One visible mark, checked against the licenses. */
export interface VisibleFinding {
  userNumber: string | null;
  viewCode: string | null;
  /** The person the number belongs to. */
  userId: string | null;
  /** issued: we gave this pair out; not-issued: we never did; number-only: nothing to check. */
  status: "issued" | "not-issued" | "number-only" | "none";
}
export type Verdict =
  | "strong"
  | "good"
  | "weak"
  | "altered-or-fake"
  | "conflicting"
  | "inconclusive";

/**
 * What the findings add up to. Only the hidden mark is strong: a visible one can be copied from
 * someone's screen. If marks name different people nobody is named, since one of them was put there.
 * Called by: api/admin/leaks/trace.post.ts, and the unit tests.
 * @param hiddenUser - whose hidden mark was found, if any.
 */
export function weigh(
  hiddenUser: string | null,
  visible: VisibleFinding[],
): { verdict: Verdict; userId: string | null; altered: boolean } {
  const altered = visible.some((v) => v.status === "not-issued");
  // A pair we never issued names nobody: that is what a made-up one looks like.
  const named = visible.filter(
    (v) => v.userId && (v.status === "issued" || v.status === "number-only"),
  );
  const people = new Set([
    ...named.map((v) => v.userId!),
    ...(hiddenUser ? [hiddenUser] : []),
  ]);
  if (people.size > 1) return { verdict: "conflicting", userId: null, altered };
  if (hiddenUser) return { verdict: "strong", userId: hiddenUser, altered };
  // One mark matches our records and another is one we never made: someone changed something.
  if (altered)
    return {
      verdict: named.length ? "conflicting" : "altered-or-fake",
      userId: null,
      altered,
    };
  if (!named.length) return { verdict: "inconclusive", userId: null, altered };
  return {
    verdict: named.some((v) => v.status === "issued") ? "good" : "weak",
    userId: named[0].userId,
    altered,
  };
}
