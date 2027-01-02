/**
 * @module trace/trace-child
 * The leak tracer's own process, started by runTracer() in utils/leak-trace.ts. It decodes an
 * uploaded picture and does the matching, so that a hostile file or a slow match can neither stall
 * the server nor reach its keys: it has no database and no secrets, only what comes in on stdin.
 *
 * stdin: a line of JSON (TracerJob), then the bytes of the leak and of each tile it names, in order.
 * stdout: one JSON object, TracerRead or TracerMatch.
 */
import sharp from "sharp";
import {
  bestMatch,
  type Evidence,
  pictureEvidence,
  textEvidence,
} from "../utils/forensic-trace.ts";
import type {
  TracerJob,
  TracerMatch,
  TracerRead,
} from "../utils/leak-trace.ts";
import { type Grey, readMorse, readSides } from "../utils/visible-trace.ts";

/** Stop starting new pictures after this long; the server ends the process at 60 seconds. */
const PICTURES_MS = 35_000;
const started = Date.now();

const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
const input = Buffer.concat(chunks);
const end = input.indexOf(10);
const job = JSON.parse(input.subarray(0, end).toString("utf8")) as TracerJob;
let at = end + 1;
const take = (n: number) => input.subarray(at, (at += n));

/** Brightness of a picture on white, as the page shows it. */
async function grey(image: sharp.Sharp): Promise<Grey> {
  const { data, info } = await image
    .flatten({ background: "#fff" })
    .greyscale()
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

let picture = sharp(take(job.leakBytes), {
  limitInputPixels: job.maxPixels,
}).autoOrient();
if (job.crop) {
  const { left, top, width, height } = job.crop;
  const { data, info } = await picture
    .png()
    .toBuffer({ resolveWithObject: true });
  const x = Math.min(info.width - 1, Math.round(left * info.width)),
    y = Math.min(info.height - 1, Math.round(top * info.height));
  picture = sharp(data).extract({
    left: x,
    top: y,
    width: Math.max(
      1,
      Math.min(info.width - x, Math.round(width * info.width)),
    ),
    height: Math.max(
      1,
      Math.min(info.height - y, Math.round(height * info.height)),
    ),
  });
}
const leak = await grey(picture);

if (job.kind === "read") {
  const { text, ...morse } = readMorse(leak);
  const answer: TracerRead = { morse, sides: readSides(leak, text) };
  process.stdout.write(JSON.stringify(answer));
} else {
  const candidates = job.candidates.map((c) => ({
    id: c.id,
    mark: Buffer.from(c.mark, "base64"),
  }));
  const evidence: Evidence[] = [];
  const { evidence: letters, letters: count } = await textEvidence(
    leak,
    job.words,
  );
  evidence.push(...letters);
  let pictures = 0,
    skipped = 0;
  for (const p of job.pictures) {
    const tiles = p.tiles.map((t) => ({
      left: t.left,
      top: t.top,
      input: take(t.bytes),
    }));
    if (Date.now() - started > PICTURES_MS) {
      skipped++;
      continue;
    }
    const whole = await sharp({
      create: {
        width: p.width,
        height: p.height,
        channels: 3,
        background: "#fff",
      },
      limitInputPixels: false,
    })
      .composite(tiles)
      .png({ compressionLevel: 1 })
      .toBuffer();
    const found = await pictureEvidence(leak, {
      block: p.block,
      grey: await grey(sharp(whole, { limitInputPixels: false })),
    });
    if (!found) continue;
    evidence.push(found);
    pictures++;
  }
  const answer: TracerMatch = {
    best: bestMatch(evidence, candidates),
    letters: count,
    pictures,
    skipped,
  };
  process.stdout.write(JSON.stringify(answer));
}
