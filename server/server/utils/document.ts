/**
 * @module utils/document
 * Documents (milestone 8): the console editor's HTML, text and images
 * together, turned into encrypted segments. Called by api/content.post.ts.
 *
 * The HTML is never stored or served. It's parsed here with an allowlist:
 * block tags become text blocks, a handful of inline tags become marks,
 * <img> with an embedded data: URL becomes an image block, and everything
 * else contributes only its text (script/style/embeds are dropped with their
 * contents). Images are decoded and re-encoded to PNG with sharp (which also
 * drops their metadata), then tiled like a standalone image. A linked image
 * (http: etc.) is refused: the server never fetches anything a creator names.
 *
 * A text block's plaintext is JSON {b, t, m}: block type, text, and marks
 * as [start, end, flag] over UTF-16 offsets of t. Formatting is encrypted
 * with the words; the clear metadata says only "block N is text" or "block N
 * is an image of W x H".
 */
import { parseFragment } from "parse5";
import sharp from "sharp";
import { segmentImage, type ImageTile } from "./segmenting";

/** A document block's kind: heading levels, list items, quote/code, or a plain paragraph. */
export type BlockType = "p" | "h1" | "h2" | "h3" | "bullet" | "ordered" | "quote" | "code";
/** Inline formatting over the text: bold, italic, underline, strikethrough, code. */
export type Mark = "b" | "i" | "u" | "s" | "c";
/** One text block's encrypted plaintext JSON: block type, text, and mark runs ([start, end, flag] over UTF-16 offsets). */
export interface RichText {
  b: BlockType;
  t: string;
  m: [number, number, Mark][];
}
/** One document block in reading order: either a rich-text block or an image's tiles. */
export type DocBlock =
  | { kind: "text"; text: RichText }
  | { kind: "image"; width: number; height: number; tiles: ImageTile[] };

/**
 * Size guards on one create request: every image is decoded, re-encoded, tiled, encrypted and
 * stored by this one call, so the counts/sizes bound the work and storage a single document can
 * demand. The editor mirrors maxImages (app/pages/content/new.vue) so creators are stopped before
 * submitting; 30 is a product choice, not a protocol limit - raise both together if documents need
 * more pictures.
 */
export const DOC_LIMITS = {
  maxHtmlBytes: 40 * 1024 * 1024,
  maxImages: 30,
  maxImageBytes: 15 * 1024 * 1024,
  maxImagePixels: 40_000_000,
  maxBlocks: 2000,
  maxBlockChars: 20_000,
};

// Elements dropped with everything inside them.
const DROP = new Set(["script", "style", "template", "iframe", "object", "embed", "svg", "math", "noscript", "video", "audio", "canvas", "form", "input", "textarea", "select", "button", "link", "meta", "head", "title"]);
const INLINE_MARK: Record<string, Mark> = { strong: "b", b: "b", em: "i", i: "i", u: "u", s: "s", strike: "s", del: "s", code: "c" };
// The editor offers three levels; deeper headings from pasted HTML become the third.
const HEADINGS: Record<string, BlockType> = { h1: "h1", h2: "h2", h3: "h3", h4: "h3", h5: "h3", h6: "h3" };
const DATA_URL = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([a-z0-9+/=\s]+)$/i;

/** Thrown for any document the allowlist rejects (linked image, oversize, bad image, ...); routes answer 400. */
export class DocumentError extends Error {}

/** A parse5 node, narrowed to the fields the allowlist walk reads. */
type Node = { nodeName: string; tagName?: string; value?: string; attrs?: { name: string; value: string }[]; childNodes?: Node[] };
/**
 * An attribute's value, if the element has it.
 * Called by: the walk in segmentDocument().
 */
const attr = (n: Node, name: string) => n.attrs?.find((a) => a.name === name)?.value;

/**
 * Turns editor HTML into blocks (async: images are decoded/re-encoded with
 * sharp and tiled). The HTML is never stored; only allowlisted block/inline
 * structure and data:-embedded images survive (see module note).
 * Called by: api/content.post.ts, for a document item.
 * @param html - the creator's editor HTML (at most DOC_LIMITS.maxHtmlBytes).
 * @returns the blocks in reading order.
 * @throws DocumentError for oversize HTML/blocks/images, a linked image, or an undecodable image.
 */
export async function segmentDocument(html: string): Promise<DocBlock[]> {
  if (Buffer.byteLength(html, "utf8") > DOC_LIMITS.maxHtmlBytes) {
    throw new DocumentError(`the document is over ${DOC_LIMITS.maxHtmlBytes / 1024 / 1024} MB`);
  }
  const root = parseFragment(html) as unknown as Node;
  const blocks: (DocBlock | { kind: "pending-image"; data: string })[] = [];
  let cur: RichText | null = null;
  let curType: BlockType = "p";

  /**
   * Ends the current text block and keeps it unless it is blank.
   * Called by: walk() at each block boundary and image, and once at the end.
   */
  const flush = () => {
    if (cur && cur.t.trim()) {
      // trim, shifting marks to match
      const lead = cur.t.length - cur.t.trimStart().length;
      const t = cur.t.trim();
      const m = cur.m
        .map(([s, e, f]) => [Math.max(0, s - lead), Math.min(t.length, e - lead), f] as [number, number, Mark])
        .filter(([s, e]) => e > s);
      if (t.length > DOC_LIMITS.maxBlockChars) throw new DocumentError(`a paragraph is over ${DOC_LIMITS.maxBlockChars} characters`);
      blocks.push({ kind: "text", text: { b: cur.b, t, m: mergeMarks(m) } });
      if (blocks.length > DOC_LIMITS.maxBlocks) throw new DocumentError(`the document has over ${DOC_LIMITS.maxBlocks} blocks`);
    }
    cur = null;
  };
  /**
   * Adds text to the current block, starting one if needed, with a run for each active mark.
   * Called by: walk().
   * @param text - the text to add.
   * @param marks - the inline marks around it.
   * @param pre - keep whitespace as it is (code, and the newline of a <br>).
   */
  const append = (text: string, marks: Mark[], pre: boolean) => {
    if (!text) return;
    if (!cur) cur = { b: curType, t: "", m: [] };
    const s = pre ? text : text.replace(/\s+/g, " ");
    // don't start a block, or double a space, with collapsed whitespace
    const add = !pre && (cur.t === "" || cur.t.endsWith(" ") || cur.t.endsWith("\n")) ? s.replace(/^ /, "") : s;
    const start = cur.t.length;
    cur.t += add;
    for (const f of marks) if (add.length) cur.m.push([start, start + add.length, f]);
  };

  /**
   * Visits one node: text is appended, block tags open and close a block, inline tags add a mark.
   * Called by: itself, for each node in document order.
   * @param n - the node.
   * @param marks - the marks of the elements around it.
   * @param pre - whether whitespace counts.
   * @param listType - what an <li> without its own type becomes.
   */
  const walk = (n: Node, marks: Mark[], pre: boolean, listType: BlockType | null) => {
    if (n.nodeName === "#text") return append(n.value ?? "", marks, pre);
    if (n.nodeName.startsWith("#")) return; // comments, doctype
    const tag = (n.tagName ?? n.nodeName).toLowerCase();
    if (DROP.has(tag)) return;
    const kids = () => n.childNodes?.forEach((c) => walk(c, marks, pre, listType));

    if (tag === "img") {
      const src = (attr(n, "src") ?? "").trim();
      const m = DATA_URL.exec(src);
      if (!m) throw new DocumentError("images must be uploaded into the document, not linked");
      // An image inside a paragraph splits it: the text after it goes on as the same kind of
      // block.
      const keep = cur?.b ?? curType;
      flush();
      blocks.push({ kind: "pending-image", data: m[2] });
      curType = keep;
      return;
    }
    if (tag === "br") return append("\n", marks, true);
    if (INLINE_MARK[tag]) {
      // <pre><code> is just a code block (Tiptap's HTML), not inline code inside one.
      const mk = INLINE_MARK[tag];
      if (mk === "c" && curType === "code") return kids();
      return n.childNodes?.forEach((c) => walk(c, marks.includes(mk) ? marks : [...marks, mk], pre, listType));
    }
    if (tag === "ol" || tag === "ul") {
      const lt: BlockType = tag === "ol" ? "ordered" : "bullet";
      return n.childNodes?.forEach((c) => walk(c, marks, pre, lt));
    }

    let block: BlockType | null = null;
    if (HEADINGS[tag]) block = HEADINGS[tag];
    else if (tag === "li") {
      // Quill 2 (the editor before Tiptap) wrote every list as <ol><li data-list="bullet|ordered">
      const dl = attr(n, "data-list");
      block = dl === "bullet" ? "bullet" : dl === "ordered" ? "ordered" : listType ?? "bullet";
    } else if (tag === "blockquote") block = "quote";
    else if (tag === "pre" || (tag === "div" && /\bql-code-block\b/.test(attr(n, "class") ?? "") && !/container/.test(attr(n, "class") ?? ""))) block = "code";
    else if (tag === "p" || tag === "div" || tag === "section" || tag === "article" || tag === "header" || tag === "footer" || tag === "figure" || tag === "figcaption") {
      // A paragraph inside a quote, code block or list item stays part of it.
      block = curType === "p" || curType.startsWith("h") ? "p" : curType;
    }

    if (!block) return kids(); // span, a, font, ... : text only
    flush();
    const outer = curType;
    curType = block;
    n.childNodes?.forEach((c) => walk(c, marks, pre || block === "code", listType));
    flush();
    curType = outer;
  };
  root.childNodes?.forEach((c) => walk(c, [], false, null));
  flush();

  const images = blocks.filter((b) => b.kind === "pending-image").length;
  if (images > DOC_LIMITS.maxImages) throw new DocumentError(`too many images: the document has ${images}, over ${DOC_LIMITS.maxImages} images per document is the most allowed - remove ${images - DOC_LIMITS.maxImages} and try again`);
  if (blocks.length === 0) throw new DocumentError("the document is empty");

  const out: DocBlock[] = [];
  for (const b of blocks) {
    if (b.kind !== "pending-image") {
      out.push(b);
      continue;
    }
    const raw = Buffer.from(b.data.replace(/\s+/g, ""), "base64");
    if (raw.length > DOC_LIMITS.maxImageBytes) throw new DocumentError(`an image is over ${DOC_LIMITS.maxImageBytes / 1024 / 1024} MB`);
    let png: Buffer;
    try {
      // rotate() applies EXIF orientation; PNG output carries no EXIF/GPS.
      png = await sharp(raw, { limitInputPixels: DOC_LIMITS.maxImagePixels, animated: false }).rotate().png().toBuffer();
    } catch (e) {
      throw new DocumentError(`an image couldn't be read: ${(e as Error).message}`);
    }
    const tiles = await segmentImage(png);
    out.push({
      kind: "image",
      width: Math.max(...tiles.map((t) => t.left + t.width)),
      height: Math.max(...tiles.map((t) => t.top + t.height)),
      tiles,
    });
  }
  return out;
}

/**
 * Joins touching or overlapping runs of the same mark, sorted by position. Exported for unit tests.
 * Called by: flush() in segmentDocument().
 */
export function mergeMarks(m: [number, number, Mark][]): [number, number, Mark][] {
  const out: [number, number, Mark][] = [];
  for (const f of ["b", "i", "u", "s", "c"] as Mark[]) {
    const runs = m.filter((x) => x[2] === f).sort((a, b) => a[0] - b[0]);
    for (const r of runs) {
      const last = out.length && out[out.length - 1][2] === f ? out[out.length - 1] : null;
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else out.push([r[0], r[1], f]);
    }
  }
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
