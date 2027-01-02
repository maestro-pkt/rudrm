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
import { parseSung, type Sung } from "../../shared/sung";

/**
 * A document block's kind: heading levels, list and task items, quote/code, or a plain paragraph.
 * A paragraph that opens a table row or a further cell of it is "row" or "cell", so that a clip
 * (which can't hold a table) lays a row out as one line.
 */
export type BlockType =
  | "p"
  | "title"
  | "subtitle"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "intense"
  | "character"
  | "dialogue"
  | "direction"
  | "lyric"
  | "scene"
  | "song"
  | "bullet"
  | "ordered"
  | "task"
  | "done"
  | "quote"
  | "code"
  | "row"
  | "cell";
/** The values of a paragraph's data-style that are block types: the title styles and a script's. */
const PARAGRAPH_STYLES = new Set<string | undefined>([
  "title",
  "subtitle",
  "character",
  "dialogue",
  "direction",
  "lyric",
  "scene",
  "song",
]);
/**
 * A block's settings: alignment, line spacing, indent steps, a page break before it, and its table
 * cell as [table number, row, column, column span, row span, header, width in pixels or 0].
 */
export interface BlockAttrs {
  al?: "center" | "right" | "justify";
  lh?: number;
  in?: number;
  brk?: 1;
  cell?: [number, number, number, number, number, number, number];
}
/**
 * Inline formatting over the text: "b" bold, "i" italic, "u" underline, "s" strikethrough, "c" code,
 * "sub", "sup", "a" link (shown, never followed), and with a value "k:#rrggbb" color,
 * "h:#rrggbb" highlight, "z:<px>" size, "f:serif|mono" font. A flag is one string so that an older
 * agent or add-in passes over what it doesn't know.
 */
export type Mark = string;
/** One text block's encrypted plaintext JSON: block type, text, and mark runs ([start, end, flag] over UTF-16 offsets). */
export interface RichText {
  b: BlockType;
  t: string;
  m: [number, number, Mark][];
  a?: BlockAttrs;
  /** Footnotes: where in `t` (UTF-16) each one is marked, and what it says. */
  n?: [number, string][];
}
/** One document block in reading order: either a rich-text block or an image's tiles. */
/** Where a block sits in a column layout: [layout number, column, how many columns]. */
export type ColumnPlace = [number, number, number];

export type DocBlock =
  | { kind: "text"; text: RichText; place?: ColumnPlace }
  | {
      kind: "image";
      width: number;
      height: number;
      tiles: ImageTile[];
      place?: ColumnPlace;
      sung?: Sung[];
    };

/**
 * Size guards on one create request: every image is decoded, re-encoded, tiled, encrypted and
 * stored by this one call, so the counts/sizes bound the work and storage a single document can
 * demand. The editor mirrors maxImages (app/pages/content/new.vue) so creators are stopped before
 * submitting; 30 is a product choice, not a protocol limit - raise both together if documents need
 * more pictures.
 */
export const DOC_LIMITS = {
  /** Cells covered by all tables together, spans included. */
  maxTableArea: 20_000,
  maxFootnotes: 200,
  maxFootnoteChars: 1000,
  /** Formatting runs collected for one paragraph. */
  maxBlockMarks: 5_000,
  maxHtmlBytes: 40 * 1024 * 1024,
  maxImages: 500,
  maxImageBytes: 15 * 1024 * 1024,
  maxImagePixels: 40_000_000,
  // All pictures together: the work one upload can demand, whatever its compressed size.
  maxTotalPixels: 1_200_000_000,
  maxTotalTiles: 5_000,
  maxBlocks: 8000,
  maxBlockChars: 20_000,
};

// Elements dropped with everything inside them.
const DROP = new Set([
  "script",
  "style",
  "template",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "noscript",
  "video",
  "audio",
  "canvas",
  "form",
  "input",
  "textarea",
  "select",
  "button",
  "link",
  "meta",
  "head",
  "title",
]);
const INLINE_MARK: Record<string, Mark> = {
  strong: "b",
  b: "b",
  em: "i",
  i: "i",
  u: "u",
  s: "s",
  strike: "s",
  del: "s",
  code: "c",
  sub: "sub",
  sup: "sup",
  a: "a",
};
// The editor offers three levels; deeper headings from pasted HTML become the third.
const HEADINGS: Record<string, BlockType> = {
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
};
const DATA_URL =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,([a-z0-9+/=\s]+)$/i;

/** The declarations of an element's style attribute. Called by: inlineMarks() and blockAttrs(). */
function styles(n: Node): Record<string, string> {
  return Object.fromEntries(
    (attr(n, "style") ?? "").split(";").map((d) => {
      const i = d.indexOf(":");
      return [
        d.slice(0, i).trim().toLowerCase(),
        d
          .slice(i + 1)
          .trim()
          .toLowerCase(),
      ];
    }),
  );
}

/** "#rrggbb" for a hex or rgb() color, else null. Called by: inlineMarks(). */
function color(v: string | undefined): string | null {
  if (!v) return null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v)?.[1];
  if (hex)
    return `#${hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex}`.toLowerCase();
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(
    v,
  );
  if (!rgb) return null;
  const parts = rgb.slice(1).map(Number);
  return parts.every((x) => x <= 255)
    ? `#${parts.map((x) => x.toString(16).padStart(2, "0")).join("")}`
    : null;
}

/** The valued marks an element's style, or its tag, puts on its text. Called by: the walk. */
function inlineMarks(n: Node, tag: string): Mark[] {
  const css = styles(n);
  const out: Mark[] = [];
  const ink = color(css.color);
  // Near black and near white are the reader's own ink or paper: kept, they would vanish in one theme.
  const channels = ink
    ? [1, 3, 5].map((i) => parseInt(ink.slice(i, i + 2), 16))
    : [];
  if (
    ink &&
    !channels.every((c) => c < 0x40) &&
    !channels.every((c) => c > 0xe0)
  )
    out.push(`k:${ink}`);
  if (tag === "mark" || css["background-color"]) {
    const back =
      color(css["background-color"] ?? attr(n, "data-color")) ??
      (tag === "mark" ? "#ffe08a" : null);
    if (back && back !== "#ffffff") out.push(`h:${back}`);
  }
  const size = /^(\d{1,3}(?:\.\d+)?)(px|pt)$/.exec(css["font-size"] ?? "");
  if (size) {
    const px = Math.round(Number(size[1]) * (size[2] === "pt" ? 4 / 3 : 1));
    if (px >= 8 && px <= 96) out.push(`z:${px}`);
  }
  const family = css["font-family"] ?? "";
  if (family.includes("mono")) out.push("f:mono");
  else if (/(^|[^-])\bserif\b/.test(family)) out.push("f:serif");
  return out;
}

const LINE_SPACINGS = [1.15, 1.5, 2, 2.5];
/** The alignment, line spacing and indent an element sets on its block. Called by: the walk. */
function blockAttrs(n: Node): BlockAttrs {
  const css = styles(n);
  const a: BlockAttrs = {};
  const al = css["text-align"];
  if (al === "center" || al === "right" || al === "justify") a.al = al;
  const lh = Number(css["line-height"]);
  if (LINE_SPACINGS.includes(lh)) a.lh = lh;
  const indent = Number(attr(n, "data-indent"));
  if (Number.isInteger(indent) && indent > 0 && indent <= 8) a.in = indent;
  return a;
}

/** Thrown for any document the allowlist rejects (linked image, oversize, bad image, ...); routes answer 400. */
/** What tiptap-track-changes leaves on an unresolved suggestion. */
const SUGGESTION_ATTRS = new Set([
  "data-change-id",
  "data-format-change",
  "data-tracked",
]);

export class DocumentError extends Error {}

/** A parse5 node, narrowed to the fields the allowlist walk reads. */
type Node = {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
};
/**
 * An attribute's value, if the element has it.
 * Called by: the walk in segmentDocument().
 */
const attr = (n: Node, name: string) =>
  n.attrs?.find((a) => a.name === name)?.value;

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
    throw new DocumentError(
      `the document is over ${DOC_LIMITS.maxHtmlBytes / 1024 / 1024} MB`,
    );
  }
  const root = parseFragment(html) as unknown as Node;
  // Before anything else: the text a suggestion deletes must not end up in the protected item.
  for (const stack = [root]; stack.length;) {
    const node = stack.pop()!;
    if (node.attrs?.some((x) => SUGGESTION_ATTRS.has(x.name)))
      throw new DocumentError("accept or reject every suggested change first");
    for (const child of node.childNodes ?? []) stack.push(child);
  }
  const blocks: (
    | DocBlock
    | {
        kind: "pending-image";
        data: string;
        place?: ColumnPlace;
        sung?: Sung[];
      }
  )[] = [];
  let columnGroups = 0;
  let inColumns = false;
  let cur: RichText | null = null;
  let curType: BlockType = "p";
  let curAttrs: BlockAttrs = {};
  let pageBreak = false;
  let listDepth = 0;
  let tables = 0;
  let footnotes = 0;
  let gridArea = 0; // over every table: spans multiply, so they are counted before they are filled
  // The table cell being walked: `row` is shared by its row's cells, and `empty` until one has a block.
  let cell: {
    at: NonNullable<BlockAttrs["cell"]>;
    row: { empty: boolean };
    empty: boolean;
  } | null = null;

  /**
   * Ends the block being collected, if it holds any text.
   * Called by: the walk, at every block boundary.
   */
  const flush = () => {
    if (cur && cur.t.trim()) {
      // trim, shifting marks to match; leading tabs are the writer's indent and stay
      const lead = cur.t.length - cur.t.replace(/^[^\S\t]+/, "").length;
      const t = cur.t.slice(lead).trimEnd();
      const m = cur.m
        .map(
          ([s, e, f]) =>
            [Math.max(0, s - lead), Math.min(t.length, e - lead), f] as [
              number,
              number,
              Mark,
            ],
        )
        .filter(([s, e]) => e > s);
      const n = cur.n?.map(
        ([at, note]) =>
          [Math.min(t.length, Math.max(0, at - lead)), note] as [
            number,
            string,
          ],
      );
      if (t.length > DOC_LIMITS.maxBlockChars)
        throw new DocumentError(
          `a paragraph is over ${DOC_LIMITS.maxBlockChars} characters`,
        );
      let b = cur.b;
      const a: BlockAttrs = { ...cur.a };
      if (cell) {
        if (cell.empty && b === "p") b = cell.row.empty ? "row" : "cell";
        cell.empty = cell.row.empty = false;
        a.cell = cell.at;
      }
      if (pageBreak) a.brk = 1;
      pageBreak = false;
      blocks.push({
        kind: "text",
        text: {
          b,
          t,
          m: mergeMarks(m),
          ...(Object.keys(a).length ? { a } : {}),
          ...(n ? { n } : {}),
        },
      });
      if (blocks.length > DOC_LIMITS.maxBlocks)
        throw new DocumentError(
          `the document has over ${DOC_LIMITS.maxBlocks} blocks`,
        );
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
    if (!cur) cur = { b: curType, t: "", m: [], a: curAttrs };
    // Tabs are the writer's indent; a line break and what surrounds it is only source layout.
    // Each run is matched once: a pattern that looks for the break from every space is quadratic.
    const s = pre
      ? text
      : text.replace(/\s+/g, (run) =>
          /[\r\n]/.test(run) ? " " : run.replace(/[^\S\t]+/g, " "),
        );
    // don't start a block, or double a space, with collapsed whitespace
    const add =
      !pre && (cur.t === "" || cur.t.endsWith(" ") || cur.t.endsWith("\n"))
        ? s.replace(/^ /, "")
        : s;
    const start = cur.t.length;
    cur.t += add;
    if (!add.length) return;
    if (cur.m.length + marks.length > DOC_LIMITS.maxBlockMarks)
      throw new DocumentError("a paragraph has too much formatting");
    for (const f of marks) cur.m.push([start, start + add.length, f]);
  };

  /**
   * Walks a table: every block in a cell carries the cell's place, spans taken into account.
   * Called by: walk().
   */
  const table = (n: Node, marks: Mark[]) => {
    if (inColumns) throw new DocumentError("a table can't go in columns");
    flush();
    const number = ++tables;
    const rows: Node[] = [];
    const find = (x: Node) =>
      x.childNodes?.forEach((c) =>
        c.tagName === "tr" ? rows.push(c) : c.tagName !== "table" && find(c),
      );
    find(n);
    const taken = new Set<string>();
    rows.forEach((tr, r) => {
      const row = { empty: true };
      let c = 0;
      for (const td of tr.childNodes ?? []) {
        if (td.tagName !== "td" && td.tagName !== "th") continue;
        while (taken.has(`${r},${c}`)) c++;
        const span = (name: string) =>
          Math.min(100, Math.max(1, Number(attr(td, name)) || 1));
        const [cs, rs] = [
          span("colspan"),
          Math.min(span("rowspan"), rows.length - r),
        ];
        gridArea += cs * rs;
        if (gridArea > DOC_LIMITS.maxTableArea)
          throw new DocumentError("the tables are too large");
        const width = (attr(td, "colwidth") ?? "")
          .split(",")
          .reduce((sum, w) => sum + (Number(w) || 0), 0);
        for (let i = 0; i < rs; i++)
          for (let j = 0; j < cs; j++) taken.add(`${r + i},${c + j}`);
        cell = {
          at: [
            number,
            r,
            c,
            cs,
            rs,
            td.tagName === "th" ? 1 : 0,
            Math.min(2000, Math.round(width)),
          ],
          row,
          empty: true,
        };
        td.childNodes?.forEach((x) => walk(x, marks, false, null));
        flush();
        cell = null;
        c += cs;
      }
    });
  };

  /**
   * Walks a column layout: every block it makes, pictures too, is given its column.
   * Called by: walk().
   */
  const columns = (n: Node, marks: Mark[]) => {
    if (cell || inColumns)
      throw new DocumentError(
        "columns can't go in a table or in other columns",
      );
    const cols = (n.childNodes ?? []).filter(
      (c) => c.attrs && attr(c, "data-column") !== undefined,
    );
    if (cols.length < 2 || cols.length > 3)
      throw new DocumentError("a column layout has two or three columns");
    flush();
    const group = ++columnGroups;
    inColumns = true;
    cols.forEach((col, i) => {
      const from = blocks.length;
      col.childNodes?.forEach((x) => walk(x, marks, false, null));
      flush();
      for (const b of blocks.slice(from)) b.place = [group, i, cols.length];
    });
    inColumns = false;
  };

  /**
   * Visits one node: text is appended, block tags open and close a block, inline tags add a mark.
   * Called by: itself, for each node in document order.
   * @param n - the node.
   * @param marks - the marks of the elements around it.
   * @param pre - whether whitespace counts.
   * @param listType - what an <li> without its own type becomes.
   */
  const walk = (
    n: Node,
    marks: Mark[],
    pre: boolean,
    listType: BlockType | null,
  ) => {
    if (n.nodeName === "#text") return append(n.value ?? "", marks, pre);
    if (n.nodeName.startsWith("#")) return; // comments, doctype
    const tag = (n.tagName ?? n.nodeName).toLowerCase();
    if (DROP.has(tag)) return;

    if (tag === "img") {
      const src = (attr(n, "src") ?? "").trim();
      const m = DATA_URL.exec(src);
      if (!m)
        throw new DocumentError(
          "images must be uploaded into the document, not linked",
        );
      if (cell) throw new DocumentError("a picture can't go in a table");
      // An image inside a paragraph splits it: the text after it goes on as the same kind of
      // block.
      const keep = cur?.b ?? curType;
      flush();
      const sung = parseSung(attr(n, "data-sung"));
      blocks.push({
        kind: "pending-image",
        data: m[2],
        ...(sung.length ? { sung } : {}),
      });
      curType = keep;
      return;
    }
    if (tag === "br") return append("\n", marks, true);
    const note = attr(n, "data-footnote")?.trim();
    if (note !== undefined) {
      if (!note) return;
      if (note.length > DOC_LIMITS.maxFootnoteChars)
        throw new DocumentError(
          `a footnote is over ${DOC_LIMITS.maxFootnoteChars} characters`,
        );
      if (++footnotes > DOC_LIMITS.maxFootnotes)
        throw new DocumentError(
          `the document has over ${DOC_LIMITS.maxFootnotes} footnotes`,
        );
      cur ??= { b: curType, t: "", m: [], a: curAttrs };
      (cur.n ??= []).push([cur.t.length, note]);
      return;
    }
    if (attr(n, "data-columns") !== undefined) return columns(n, marks);
    if (attr(n, "data-page-break") !== undefined) {
      if (inColumns)
        throw new DocumentError("a page break can't go in columns");
      flush();
      pageBreak = true;
      return;
    }
    if (tag === "table") {
      if (cell) throw new DocumentError("a table can't go in a table");
      return table(n, marks);
    }
    if (tag === "ol" || tag === "ul") {
      const lt: BlockType = tag === "ol" ? "ordered" : "bullet";
      listDepth++;
      n.childNodes?.forEach((c) => walk(c, marks, pre, lt));
      listDepth--;
      return;
    }

    // Inline marks: the tag's own, then whatever its style adds.
    const own = [
      ...(INLINE_MARK[tag] ? [INLINE_MARK[tag]] : []),
      ...inlineMarks(n, tag),
    ]
      // <pre><code> is just a code block (Tiptap's HTML), not inline code inside one.
      .filter((mk) => !(mk === "c" && curType === "code"));
    // One color, highlight, size and font at a time: the inner one replaces the outer.
    const replaced = new Set(
      own.filter((mk) => mk.includes(":")).map((mk) => mk.split(":")[0]),
    );
    const inner = [
      ...marks.filter(
        (mk) => !(mk.includes(":") && replaced.has(mk.split(":")[0])),
      ),
      ...own.filter((mk) => !marks.includes(mk)),
    ];

    let block: BlockType | null = null;
    if (HEADINGS[tag]) block = HEADINGS[tag];
    else if (tag === "li") {
      // Quill 2 (the editor before Tiptap) wrote every list as <ol><li data-list="bullet|ordered">
      const dl = attr(n, "data-list");
      block =
        attr(n, "data-type") === "taskItem"
          ? attr(n, "data-checked") === "true"
            ? "done"
            : "task"
          : dl === "bullet"
            ? "bullet"
            : dl === "ordered"
              ? "ordered"
              : (listType ?? "bullet");
    } else if (tag === "blockquote")
      block = attr(n, "data-style") === "intense" ? "intense" : "quote";
    else if (
      tag === "pre" ||
      (tag === "div" &&
        /\bql-code-block\b/.test(attr(n, "class") ?? "") &&
        !/container/.test(attr(n, "class") ?? ""))
    )
      block = "code";
    else if (
      tag === "p" ||
      tag === "div" ||
      tag === "section" ||
      tag === "article" ||
      tag === "header" ||
      tag === "footer" ||
      tag === "figure" ||
      tag === "figcaption"
    ) {
      // A paragraph inside a quote, code block or list item stays part of it.
      block = curType === "p" || curType.startsWith("h") ? "p" : curType;
      const style = attr(n, "data-style");
      if (block === "p" && PARAGRAPH_STYLES.has(style))
        block = style as BlockType;
    }

    if (!block)
      return n.childNodes?.forEach((c) => walk(c, inner, pre, listType)); // span, a, ... : marks only
    flush();
    const [outerType, outerAttrs] = [curType, curAttrs];
    curType = block;
    const depth: BlockAttrs =
      tag === "li" && listDepth > 1 ? { in: Math.min(8, listDepth - 1) } : {};
    // A paragraph inside a list item keeps the item's indent.
    curAttrs = {
      ...(block === outerType ? outerAttrs : {}),
      ...depth,
      ...blockAttrs(n),
    };
    n.childNodes?.forEach((c) =>
      walk(c, inner, pre || block === "code", listType),
    );
    flush();
    [curType, curAttrs] = [outerType, outerAttrs];
  };
  root.childNodes?.forEach((c) => walk(c, [], false, null));
  flush();

  const images = blocks.filter((b) => b.kind === "pending-image").length;
  if (images > DOC_LIMITS.maxImages)
    throw new DocumentError(
      `too many images: the document has ${images}, over ${DOC_LIMITS.maxImages} images per document is the most allowed - remove ${images - DOC_LIMITS.maxImages} and try again`,
    );
  if (blocks.length === 0) throw new DocumentError("the document is empty");

  const out: DocBlock[] = [];
  let pixels = 0;
  let tileCount = 0;
  for (const b of blocks) {
    if (b.kind !== "pending-image") {
      out.push(b);
      continue;
    }
    const raw = Buffer.from(b.data.replace(/\s+/g, ""), "base64");
    if (raw.length > DOC_LIMITS.maxImageBytes)
      throw new DocumentError(
        `an image is over ${DOC_LIMITS.maxImageBytes / 1024 / 1024} MB`,
      );
    let png: Buffer;
    try {
      // from the header, before the cost of decoding
      const { width = 0, height = 0 } = await sharp(raw).metadata();
      pixels += width * height;
      tileCount += Math.ceil(width / 512) * Math.ceil(height / 512);
      if (
        pixels > DOC_LIMITS.maxTotalPixels ||
        tileCount > DOC_LIMITS.maxTotalTiles
      ) {
        throw new DocumentError("the pictures are too large together");
      }
      // rotate() applies EXIF orientation; PNG output carries no EXIF/GPS.
      png = await sharp(raw, {
        limitInputPixels: DOC_LIMITS.maxImagePixels,
        animated: false,
      })
        .rotate()
        .png()
        .toBuffer();
    } catch (e) {
      if (e instanceof DocumentError) throw e;
      throw new DocumentError(
        `an image couldn't be read: ${(e as Error).message}`,
      );
    }
    const tiles = await segmentImage(png);
    out.push({
      place: b.place,
      kind: "image",
      width: Math.max(...tiles.map((t) => t.left + t.width)),
      height: Math.max(...tiles.map((t) => t.top + t.height)),
      tiles,
      ...(b.sung ? { sung: b.sung } : {}),
    });
  }
  return out;
}

/**
 * Joins touching or overlapping runs of the same mark, sorted by position. Exported for unit tests.
 * Called by: flush() in segmentDocument().
 */
export function mergeMarks(
  m: [number, number, Mark][],
): [number, number, Mark][] {
  const out: [number, number, Mark][] = [];
  const byFlag = new Map<Mark, [number, number, Mark][]>(
    ["b", "i", "u", "s", "c"].map((f) => [f, []]),
  );
  for (const run of m) {
    const same = byFlag.get(run[2]);
    if (same) same.push(run);
    else byFlag.set(run[2], [run]);
  }
  for (const [f, all] of byFlag) {
    const runs = all.sort((a, b) => a[0] - b[0]);
    for (const r of runs) {
      const last =
        out.length && out[out.length - 1][2] === f ? out[out.length - 1] : null;
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else out.push([r[0], r[1], f]);
    }
  }
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
