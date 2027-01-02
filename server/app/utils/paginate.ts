/**
 * @module utils/paginate
 * Pages for a flowing document, used by the editor (components/DocumentEditor.vue) and the viewer
 * alike, so both break in the same places. The break between two pages is a full-width float at
 * that height: the browser then moves every line box (and, whole, every table and picture) past
 * it, so nothing has to be measured line by line. The technique is the one of
 * tiptap-pagination-plus (MIT, Romik Makavana); that plugin itself only works inside an editor.
 */
import {
  PAGE_GAP,
  type LineNumbering,
  type PageGeometry,
  type PageText,
} from "../../shared/page";
import { footnoteList, FOOTNOTE_STYLE } from "./footnotes";

/** A column layout, in the editor and in the viewer: both must give a column the same width. */
export const COLUMN_STYLE = `
.pg-cols { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); column-gap: 2em; margin: 0 0 0.8em; }
.pg-col { min-width: 0; }`;

/**
 * The styles the editor, the paged viewer and the unpaged viewer must size alike: headings 4 to 6,
 * and the title, subtitle and intense quote (marked `data-style`). Two attribute selectors, so they
 * win over the plain paragraph and quote rules whichever sheet comes later.
 */
export const STYLE_VARIANTS = `
:is(.doc, .pg-flow, .ProseMirror) h4 { font-size: 1em; line-height: 1.6; }
:is(.doc, .pg-flow, .ProseMirror) h5 { font-size: 0.9em; line-height: 1.6; }
:is(.doc, .pg-flow, .ProseMirror) h6 { font-size: 0.85em; line-height: 1.6; color: var(--pq-steel); }
:is(.doc, .pg-flow, .ProseMirror) [data-style="title"][data-style] { font-size: 2.2em; line-height: 1.25; }
:is(.doc, .pg-flow, .ProseMirror) [data-style="subtitle"][data-style] { font-size: 1.25em; line-height: 1.6; color: var(--pq-steel); }
/* A script. No text-transform: it would not change the viewer's scrambled text, so lines would wrap differently. */
:is(.doc, .pg-flow, .ProseMirror) [data-style="scene"][data-style] { font-size: 1.4em; line-height: 1.35; font-weight: 700; }
:is(.doc, .pg-flow, .ProseMirror) [data-style="song"][data-style] { font-size: 1.15em; font-weight: 700; text-align: center; }
:is(.doc, .pg-flow, .ProseMirror) [data-style="character"][data-style] { margin-left: 8em; margin-bottom: 0; font-weight: 700; }
:is(.doc, .pg-flow, .ProseMirror) [data-style="dialogue"][data-style] { margin-left: 3em; }
:is(.doc, .pg-flow, .ProseMirror) [data-style="lyric"][data-style] { margin-left: 4em; margin-bottom: 0; }
:is(.doc, .pg-flow, .ProseMirror) [data-style="direction"][data-style] { margin-left: 6em; font-style: italic; }
:is(.doc, .pg-flow, .ProseMirror) [data-style="intense"][data-style] { margin-left: 0; margin-right: 0; border: solid var(--pq-brand);
  border-width: 1px 0; padding: 0.4em 2em; text-align: center; font-style: italic; }`;

/**
 * The look of a paged document, for both DOMs (the editor's HTML and the viewer's blocks). The
 * two must agree on every size that decides where a line wraps.
 */
export const PAGE_STYLE = `
.pg-flow { box-sizing: border-box; position: relative; font-size: 15px; line-height: 1.9; white-space: pre-wrap;
  overflow-wrap: break-word; font-kerning: none; font-variant-ligatures: none; }
.pg-flow p, .pg-flow h1, .pg-flow h2, .pg-flow h3, .pg-flow h4, .pg-flow h5, .pg-flow h6, .pg-flow [data-style],
.pg-flow blockquote, .pg-flow pre, .pg-flow .table,
.pg-flow .tableWrapper, .pg-flow .pic, .pg-flow .pg-cols, .pg-flow > img { margin: 0 0 0.8em; }
${COLUMN_STYLE}
/* A grid or scrolling box keeps clear of floats, so at a page break it would be squeezed into the
   width beside the zero-width spacer, a column thousands of pixels tall. At full width it moves down. */
.pg-flow > .table, .pg-flow > .tableWrapper, .pg-flow > .pg-cols { box-sizing: border-box; width: 100%; }
.pg-flow h1 { font-size: 1.8em; line-height: 1.25; }
.pg-flow h2 { font-size: 1.4em; line-height: 1.6; }
.pg-flow h3 { font-size: 1.15em; line-height: 1.6; }
.pg-flow p, .pg-flow .li, .pg-flow li, .pg-flow blockquote { line-height: 1.9; }
.pg-flow pre, .pg-flow code { font-family: inherit; font-size: inherit; }
.pg-flow pre { line-height: 1.6; padding: 0.6em 0.8em; }
.pg-flow blockquote { margin-left: 0; border-left: 3px solid var(--pq-line); padding-left: 1em; }
.pg-flow ul, .pg-flow ol { margin: 0; padding-left: 1.6em; }
.pg-flow ul ul, .pg-flow ul ol, .pg-flow ol ul, .pg-flow ol ol { padding-left: 2em; }
.pg-flow li { margin: 0 0 0.3em; }
.pg-flow .li { margin-bottom: 0.3em; }
.pg-flow li p, .pg-flow td p, .pg-flow th p, .pg-flow .td > * { margin: 0; }
.pg-flow img, .pg-flow canvas { display: block; max-width: 100%; width: auto; height: auto; max-height: var(--pg-content); }
${STYLE_VARIANTS}
/* The element holding the pages takes no room of its own, whatever the document styles say. */
.pg-flow > .pg-pages { margin: 0; padding: 0; }
.pg-flow > [data-page-break] { margin: 0 !important; }
/* ProseMirror's caret helper after a footnote; not a picture, and our CSP keeps out the sheet that hides it. */
.pg-flow img.ProseMirror-separator, img.ProseMirror-separator { display: inline; width: 0; height: 0; margin: 0; border: 0; }
.pg-numbers > div { position: absolute; left: 0; text-align: right; font: 11px sans-serif; color: var(--pq-steel);
  user-select: none; }
.pg-spacer { float: left; clear: both; width: 0; height: 0; }
.pg-gap { float: left; clear: both; position: relative; z-index: 2; background: var(--pq-paper);
  user-select: none; white-space: nowrap; overflow: hidden; }
.pg-margin { position: relative; overflow: hidden; font-size: 12px; color: var(--pq-steel); }
.pg-margin span { position: absolute; left: var(--pg-margin); right: var(--pg-margin); top: 50%;
  transform: translateY(-50%); text-align: center; overflow: hidden; text-overflow: ellipsis; }
.pg-margin small { position: absolute; right: var(--pg-margin); bottom: 6px; font: 11px sans-serif; }
.pg-band { box-sizing: border-box; height: ${PAGE_GAP}px; line-height: ${PAGE_GAP}px; background: var(--pq-wash); font-size: 11px;
  letter-spacing: 0.3em; border-top: 1px solid var(--pq-line); border-bottom: 1px solid var(--pq-line); opacity: 0.8; }
.pg-first, .pg-last { position: absolute; left: 0; right: 0; user-select: none; }
.pg-first { top: 0; } .pg-last { bottom: 0; }
.pg-last-notes { position: absolute; left: var(--pg-margin); right: var(--pg-margin); bottom: var(--pg-margin); }
@media print { .pg-band { break-before: page; visibility: hidden; height: 0; border: 0; } }
${FOOTNOTE_STYLE}`;

/** One margin strip with its header or footer. Called by: paginate(). */
function margin(
  height: number,
  text: string,
  cls: string,
  number = "",
): HTMLElement {
  const el = document.createElement("div");
  el.className = `pg-margin ${cls}`;
  el.style.height = `${height}px`;
  const span = document.createElement("span");
  span.textContent = text;
  el.append(span);
  if (number) {
    const small = document.createElement("small");
    small.textContent = number;
    el.append(small);
  }
  return el;
}

/** What paginate() last drew in an element, so an unchanged page count redraws nothing. */
const drawn = new WeakMap<HTMLElement, string>();
/** Where text gets no line number. */
const UNNUMBERED =
  ".pg-pages, .pg-notes, .table, table, .pg-cols, svg, [data-footnote], .collaboration-carets__caret";

/**
 * Lays `flow` out in pages.
 * @param flow - the element the blocks are children of, with the class `pg-flow`
 * @param pages - an empty element that is its first child; this function fills it
 * @param g - the page's measurements
 * @param text - the header and footer as they are to appear (scrambled, in the viewer)
 * @param band - what runs along the strip between two pages (the viewer's user number)
 * @returns how many pages there are
 */
function layOut(
  flow: HTMLElement,
  pages: HTMLElement,
  g: PageGeometry,
  text: PageText,
  band = "",
): number {
  pages.classList.add("pg-pages");
  const step = g.contentHeight + 2 * g.margin + PAGE_GAP;
  flow.style.width = `${g.width}px`;
  flow.style.padding = `${g.margin}px`;
  flow.style.setProperty("--pg-content", `${g.contentHeight}px`);
  flow.style.setProperty("--pg-margin", `${g.margin}px`);
  const breaks = [...flow.querySelectorAll<HTMLElement>("[data-page-break]")];

  const marks = [...flow.querySelectorAll<HTMLElement>("[data-footnote]")];
  /** Each page's footnotes, and the height they take from its text. */
  let notes: string[][] = [];
  const reserve: number[] = [];
  const list = (page: number) =>
    footnoteList(
      notes[page]!,
      1 + notes.slice(0, page).reduce((sum, p) => sum + (p?.length ?? 0), 0),
    );

  /** The pages for `n` of them: the floats between, and the first header and last footer. */
  const build = (n: number) => {
    const key = `${n}/${g.width}x${g.height}/${g.margin}/${text.header}/${text.footer}/${band}/${JSON.stringify([notes, reserve])}`;
    if (drawn.get(pages) === key && pages.childElementCount) return;
    drawn.set(pages, key);
    const out: HTMLElement[] = [margin(g.margin, text.header, "pg-first")];
    for (let i = 1; i < n; i++) {
      const spacer = document.createElement("div");
      spacer.className = "pg-spacer";
      spacer.style.marginTop = `${g.contentHeight - (reserve[i - 1] ?? 0)}px`;
      const gap = document.createElement("div");
      gap.className = "pg-gap";
      gap.style.width = `${g.width}px`;
      gap.style.margin = `0 -${g.margin}px`;
      const strip = document.createElement("div");
      strip.className = "pg-band";
      strip.textContent = band;
      if (reserve[i - 1]) {
        const box = notes[i - 1] ? list(i - 1) : document.createElement("div");
        box.style.height = `${reserve[i - 1]}px`;
        gap.append(box);
      }
      gap.append(
        margin(g.margin, text.footer, "pg-foot", `${i} / ${n}`),
        strip,
        margin(g.margin, text.header, "pg-head"),
      );
      out.push(spacer, gap);
    }
    out.push(margin(g.margin, text.footer, "pg-last", `${n} / ${n}`));
    if (notes[n - 1]) {
      const box = list(n - 1);
      box.classList.add("pg-last-notes");
      out.push(box);
    }
    pages.replaceChildren(...out);
  };

  /**
   * Gives each page the notes whose marks are on it, and room for them. The room never shrinks,
   * so that a mark pushed to the next page by its own note can't swing back and forth.
   * @returns whether anything changed, and the pages need building again
   */
  const placeNotes = (n: number): boolean => {
    if (!marks.length) return false;
    const next: string[][] = [];
    for (const mark of marks) {
      let top = 0;
      for (
        let el: HTMLElement | null = mark;
        el && el !== flow;
        el = el.offsetParent as HTMLElement | null
      )
        top += el.offsetTop;
      const page = Math.min(
        n - 1,
        Math.max(0, Math.floor((top - g.margin) / step)),
      );
      (next[page] ??= []).push(mark.dataset.footnote!);
    }
    let changed = JSON.stringify(next) !== JSON.stringify(notes);
    notes = next;
    next.forEach((_, page) => {
      const box = list(page);
      box.style.width = `${g.contentWidth}px`;
      pages.append(box); // measured where it will be drawn, so in the same font
      const height = Math.min(
        Math.ceil(box.offsetHeight) + 8,
        Math.floor(g.contentHeight / 2),
      );
      box.remove();
      if (height > (reserve[page] ?? 0)) {
        reserve[page] = height;
        changed = true;
      }
    });
    return changed;
  };

  /** How far down the blocks reach, from the first page's top margin. */
  const reach = () => {
    let bottom = 0;
    for (const el of flow.children as HTMLCollectionOf<HTMLElement>) {
      if (el !== pages)
        bottom = Math.max(bottom, el.offsetTop + el.offsetHeight - g.margin);
    }
    return bottom;
  };

  // A table or picture can't be split. One taller than a page would be pushed past every gap, so
  // such a document is shown as one long page instead; the same is the answer to any other layout
  // that keeps asking for more pages.
  for (const b of breaks) b.style.height = "0px";
  build(1);
  const tooTall = [...(flow.children as HTMLCollectionOf<HTMLElement>)].some(
    (el) =>
      el.matches(".table, .tableWrapper, table, .pg-cols, .pic, img") &&
      el.offsetHeight > g.contentHeight,
  );
  const limit = tooTall
    ? 1
    : 2 * Math.ceil(reach() / g.contentHeight) + breaks.length + 1;

  let n = 1;
  for (
    let tries = 0;
    !tooTall && tries < limit + 4 * marks.length + 8;
    tries++
  ) {
    for (const b of breaks) b.style.height = "0px";
    build(n);
    // A page break pushes what follows to the next page's top.
    for (const b of breaks) {
      const into = (b.offsetTop - g.margin) % step;
      if (into > 0) b.style.height = `${step - into}px`;
    }
    const moved = placeNotes(n);
    const bottom = reach();
    let needed = Math.max(1, Math.floor((bottom - 1) / step) + 1);
    if (
      bottom - (needed - 1) * step >
      g.contentHeight - (reserve[needed - 1] ?? 0)
    )
      needed++;
    if (needed <= n && moved) continue;
    if (needed <= n) {
      flow.style.minHeight = `${n * g.contentHeight + (n - 1) * (2 * g.margin + PAGE_GAP) + 2 * g.margin}px`;
      return n;
    }
    if (needed > limit) break;
    n = needed;
  }
  // one long page, with every note at its end
  for (const b of breaks) b.style.height = "0px";
  notes = marks.length ? [marks.map((m) => m.dataset.footnote!)] : [];
  reserve.length = 0;
  build(1);
  flow.style.minHeight = `${g.height + (notes[0] ? list(0).childElementCount * 30 : 0)}px`;
  return 1;
}

/**
 * Writes Word's line numbers in the left margin: one for each line of text outside tables and
 * column layouts. A blank line has no text, so it is not counted. Called by: paginate().
 */
function numberLines(
  flow: HTMLElement,
  pages: HTMLElement,
  g: PageGeometry,
  how: LineNumbering,
) {
  const box = flow.getBoundingClientRect();
  const scale = box.width / flow.offsetWidth || 1; // the viewer's sheet is scaled
  const texts = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const rects: { top: number; bottom: number }[] = [];
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    if (!node.textContent!.trim() || node.parentElement!.closest(UNNUMBERED))
      continue;
    range.selectNodeContents(node);
    for (const r of range.getClientRects())
      rects.push({
        top: (r.top - box.top) / scale,
        bottom: (r.bottom - box.top) / scale,
      });
  }
  rects.sort((a, b) => a.top - b.top);
  const lines: { top: number; bottom: number }[] = [];
  for (const r of rects) {
    const last = lines[lines.length - 1];
    // the same line if the middle of one is inside the other: superscripts and larger words
    if (last && (r.top + r.bottom) / 2 < last.bottom)
      last.bottom = Math.max(last.bottom, r.bottom);
    else lines.push({ ...r });
  }
  const step = g.contentHeight + 2 * g.margin + PAGE_GAP;
  const gap = how.distance ? Math.round((how.distance * 96) / 2.54) : 12;
  const holder = document.createElement("div");
  holder.className = "pg-numbers";
  let count = 0;
  let page = 0;
  for (const line of lines) {
    const on = Math.floor((line.top - g.margin) / step);
    if (how.restart === "page" && on !== page) count = 0;
    page = on;
    const number = how.start + count++;
    if ((count - 1) % how.countBy) continue;
    const mark = document.createElement("div");
    mark.textContent = String(number);
    mark.style.cssText = `top:${line.top}px;width:${Math.max(0, g.margin - gap)}px;line-height:${line.bottom - line.top}px`;
    holder.append(mark);
  }
  pages.append(holder);
}

/**
 * Lays `flow` out in pages (layOut) and numbers its lines if the page setup asks for it.
 * @returns the number of pages.
 */
export function paginate(
  flow: HTMLElement,
  pages: HTMLElement,
  g: PageGeometry,
  text: PageText,
  band = "",
): number {
  pages.querySelector(":scope > .pg-numbers")?.remove();
  const n = layOut(flow, pages, g, text, band);
  if (g.lines) numberLines(flow, pages, g, g.lines);
  return n;
}
