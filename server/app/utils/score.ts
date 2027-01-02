/**
 * @module utils/score
 * Music for a document: reads a MusicXML (.mxl, .musicxml) or MEI file and draws the chosen bars
 * and parts as pictures, one per line of music. The pictures are what the document holds, so they
 * are encrypted, tiled and watermarked like any other; the score file itself is never stored.
 * Each picture comes with who sings where in it (shared/sung.ts).
 * Used by components/ScoreDialog.vue.
 */

import { singerLabel, sungLines, type Sung } from "../../shared/sung";

export interface Score {
  xml: string;
  /** MusicXML parts; empty for other formats, which are drawn whole. */
  parts: { id: string; name: string }[];
  bars: number;
}
/** Bars are counted from 1 from the start of the file, so a pickup bar is bar 1. */
export interface ScoreChoice {
  from: number;
  to: number;
  parts: string[];
}

/** One line of music: its picture, and who sings where in it. */
export interface MusicLine {
  src: string;
  sung: Sung[];
}

/** Who is named last before bar `from`: a chosen range can start in the middle of someone's song. */
function singerBefore(xml: string, from: number): string {
  if (from <= 1) return "";
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const mei = doc.documentElement.localName === "mei";
  const bars = mei
    ? [[...doc.querySelectorAll("measure")]]
    : [...doc.querySelectorAll("score-partwise > part")].map((part) => [
        ...part.querySelectorAll("measure"),
      ]);
  let found = "",
    at = -1;
  for (const part of bars) {
    part.slice(0, from - 1).forEach((bar, i) => {
      for (const words of bar.querySelectorAll(mei ? "dir" : "words")) {
        const names = singerLabel(words.textContent ?? "");
        if (names && i >= at) [found, at] = [names, i];
      }
    });
  }
  return found;
}

const MAX_BYTES = 20 * 1024 * 1024;

/** A compressed MusicXML file is a zip; its container.xml names the score inside. */
async function unzipScore(zip: Uint8Array): Promise<string> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("this .mxl file is damaged");
  const entries = new Map<
    string,
    { method: number; size: number; at: number }
  >();
  let p = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const name = new TextDecoder().decode(
      zip.subarray(p + 46, p + 46 + view.getUint16(p + 28, true)),
    );
    const local = view.getUint32(p + 42, true);
    entries.set(name, {
      method: view.getUint16(p + 10, true),
      size: view.getUint32(p + 20, true),
      at:
        local +
        30 +
        view.getUint16(local + 26, true) +
        view.getUint16(local + 28, true),
    });
    p +=
      46 +
      view.getUint16(p + 28, true) +
      view.getUint16(p + 30, true) +
      view.getUint16(p + 32, true);
  }
  const read = async (name: string) => {
    const e = entries.get(name);
    if (!e) throw new Error("this .mxl file has no score in it");
    const data = new Uint8Array(zip.subarray(e.at, e.at + e.size));
    if (e.method === 0) return new TextDecoder().decode(data);
    const stream = new Blob([data])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    let bytes = 0;
    const capped = stream.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          if ((bytes += chunk.length) > MAX_BYTES)
            throw new Error("this score is too large");
          out.enqueue(chunk);
        },
      }),
    );
    return new Response(capped).text();
  };
  const container = new DOMParser().parseFromString(
    await read("META-INF/container.xml"),
    "application/xml",
  );
  return read(
    container.querySelector("rootfile")?.getAttribute("full-path") ?? "",
  );
}

/** Called by: ScoreDialog.vue, for the file picked. @throws if it isn't a score. */
export async function readScore(file: File): Promise<Score> {
  if (file.size > MAX_BYTES) throw new Error("this score is too large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  const xml =
    bytes[0] === 0x50 && bytes[1] === 0x4b
      ? await unzipScore(bytes)
      : new TextDecoder(utf16).decode(bytes);
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const root = doc.documentElement.localName;
  if (
    doc.querySelector("parsererror") ||
    !["score-partwise", "mei"].includes(root)
  ) {
    throw new Error("this isn't a MusicXML or MEI score");
  }
  const parts =
    root === "mei"
      ? []
      : [...doc.querySelectorAll("part-list > score-part")].map((el, i) => ({
          id: el.getAttribute("id")!,
          name:
            el.querySelector("part-name")?.textContent?.trim() ||
            `Part ${i + 1}`,
        }));
  const bars = doc.querySelectorAll(
    root === "mei"
      ? "measure"
      : "score-partwise > part:first-of-type > measure",
  ).length;
  if (!bars) throw new Error("this score has no bars");
  return { xml, parts, bars };
}

/** The score with only these parts. */
function keepParts(score: Score, keep: string[]): string {
  if (!score.parts.length || keep.length === score.parts.length)
    return score.xml;
  const doc = new DOMParser().parseFromString(score.xml, "application/xml");
  for (const el of doc.querySelectorAll(
    "part-list > score-part, score-partwise > part",
  )) {
    if (!keep.includes(el.getAttribute("id")!)) el.remove();
  }
  return new XMLSerializer().serializeToString(doc);
}

/** One line of music as a PNG, at twice the size it is shown, so that staff lines stay sharp. */
async function toPng(svg: string): Promise<string> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.width * 2;
  canvas.height = image.height * 2;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** Draws scores in a worker of its own. `close()` ends the worker. */
export function scoreEngraver() {
  const worker = new Worker(
    new URL("../workers/score-worker.ts", import.meta.url),
    { type: "module" },
  );
  const waiting = new Map<
    number,
    { done: (svgs: string[]) => void; fail: (e: Error) => void }
  >();
  let next = 0;
  worker.onmessage = ({ data }) => {
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) w?.fail(new Error(data.error));
    else w?.done(data.svgs);
  };
  worker.onerror = () => {
    for (const w of waiting.values())
      w.fail(new Error("the music engraver didn't start"));
    waiting.clear();
  };
  return {
    async pictures(score: Score, choice: ScoreChoice): Promise<MusicLine[]> {
      const id = next++;
      const range =
        choice.from > 1 || choice.to < score.bars
          ? `${choice.from}-${choice.to}`
          : undefined;
      const svgs = await new Promise<string[]>((done, fail) => {
        waiting.set(id, { done, fail });
        worker.postMessage({ id, xml: keepParts(score, choice.parts), range });
      });
      const sung = sungLines(svgs, singerBefore(score.xml, choice.from));
      return Promise.all(
        svgs.map(async (svg, i) => ({ src: await toPng(svg), sung: sung[i]! })),
      );
    },
    close: () => worker.terminate(),
  };
}
