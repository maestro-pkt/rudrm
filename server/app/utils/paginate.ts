/**
 * @module utils/paginate
 * Pages for a flowing document, used by the editor (components/DocumentEditor.vue) and the viewer
 * alike, so both break in the same places. The break between two pages is a full-width float at
 * that height: the browser then moves every line box (and, whole, every table and picture) past
 * it, so nothing has to be measured line by line. The technique is the one of
 * tiptap-pagination-plus (MIT, Romik Makavana); that plugin itself only works inside an editor.
 */
import { PAGE_GAP, type PageGeometry, type PageText } from "../../shared/page";

/**
 * The look of a paged document, for both DOMs (the editor's HTML and the viewer's blocks). The
 * two must agree on every size that decides where a line wraps.
 */
export const PAGE_STYLE = `
.pg-flow { box-sizing: border-box; position: relative; font-size: 15px; line-height: 1.9; white-space: pre-wrap;
  overflow-wrap: break-word; font-kerning: none; font-variant-ligatures: none; }
.pg-flow p, .pg-flow h1, .pg-flow h2, .pg-flow h3, .pg-flow blockquote, .pg-flow pre, .pg-flow .table,
.pg-flow .tableWrapper, .pg-flow .pic, .pg-flow > img { margin: 0 0 0.8em; }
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
/* The element holding the pages takes no room of its own, whatever the document styles say. */
.pg-flow > .pg-pages { margin: 0; padding: 0; }
.pg-flow > [data-page-break] { margin: 0 !important; }
.pg-spacer { float: left; clear: both; width: 0; height: 0; }
.pg-gap { float: left; clear: both; position: relative; z-index: 2; background: var(--pq-paper);
  user-select: none; white-space: nowrap; overflow: hidden; }
.pg-margin { position: relative; overflow: hidden; font-size: 12px; color: var(--pq-steel); }
.pg-margin span { position: absolute; left: var(--pg-margin); right: var(--pg-margin); top: 50%;
  transform: translateY(-50%); text-align: center; overflow: hidden; text-overflow: ellipsis; }
.pg-margin small { position: absolute; right: var(--pg-margin); bottom: 6px; font: 11px sans-serif; }
.pg-band { height: ${PAGE_GAP}px; line-height: ${PAGE_GAP}px; background: var(--pq-wash); font: 11px/${PAGE_GAP}px sans-serif;
  letter-spacing: 0.3em; border-top: 1px solid var(--pq-line); border-bottom: 1px solid var(--pq-line); opacity: 0.8; }
.pg-first, .pg-last { position: absolute; left: 0; right: 0; user-select: none; }
.pg-first { top: 0; } .pg-last { bottom: 0; }
@media print { .pg-band { break-before: page; visibility: hidden; height: 0; border: 0; } }
`;

/** One margin strip with its header or footer. Called by: paginate(). */
function margin(height: number, text: string, cls: string, number = ""): HTMLElement {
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

/**
 * Lays `flow` out in pages.
 * @param flow - the element the blocks are children of, with the class `pg-flow`
 * @param pages - an empty element that is its first child; this function fills it
 * @param g - the page's measurements
 * @param text - the header and footer as they are to appear (scrambled, in the viewer)
 * @param band - what runs along the strip between two pages (the viewer's user number)
 * @returns how many pages there are
 */
export function paginate(flow: HTMLElement, pages: HTMLElement, g: PageGeometry, text: PageText, band = ""): number {
  pages.classList.add("pg-pages");
  const step = g.contentHeight + 2 * g.margin + PAGE_GAP;
  flow.style.width = `${g.width}px`;
  flow.style.padding = `${g.margin}px`;
  flow.style.setProperty("--pg-content", `${g.contentHeight}px`);
  flow.style.setProperty("--pg-margin", `${g.margin}px`);
  const breaks = [...flow.querySelectorAll<HTMLElement>("[data-page-break]")];

  /** The pages for `n` of them: the floats between, and the first header and last footer. */
  const build = (n: number) => {
    const key = `${n}/${g.width}x${g.height}/${g.margin}/${text.header}/${text.footer}/${band}`;
    if (drawn.get(pages) === key && pages.childElementCount) return;
    drawn.set(pages, key);
    const out: HTMLElement[] = [margin(g.margin, text.header, "pg-first")];
    for (let i = 1; i < n; i++) {
      const spacer = document.createElement("div");
      spacer.className = "pg-spacer";
      spacer.style.marginTop = `${g.contentHeight}px`;
      const gap = document.createElement("div");
      gap.className = "pg-gap";
      gap.style.width = `${g.width}px`;
      gap.style.margin = `0 -${g.margin}px`;
      const strip = document.createElement("div");
      strip.className = "pg-band";
      strip.textContent = band;
      gap.append(margin(g.margin, text.footer, "pg-foot", `${i} / ${n}`), strip, margin(g.margin, text.header, "pg-head"));
      out.push(spacer, gap);
    }
    out.push(margin(g.margin, text.footer, "pg-last", `${n} / ${n}`));
    pages.replaceChildren(...out);
  };

  /** How far down the blocks reach, from the first page's top margin. */
  const reach = () => {
    let bottom = 0;
    for (const el of flow.children as HTMLCollectionOf<HTMLElement>) {
      if (el !== pages) bottom = Math.max(bottom, el.offsetTop + el.offsetHeight - g.margin);
    }
    return bottom;
  };

  // A table or picture can't be split. One taller than a page would be pushed past every gap, so
  // such a document is shown as one long page instead; the same is the answer to any other layout
  // that keeps asking for more pages.
  for (const b of breaks) b.style.height = "0px";
  build(1);
  const tooTall = [...flow.children as HTMLCollectionOf<HTMLElement>]
    .some((el) => el.matches(".table, .tableWrapper, table, .pic, img") && el.offsetHeight > g.contentHeight);
  const limit = tooTall ? 1 : 2 * Math.ceil(reach() / g.contentHeight) + breaks.length + 1;

  let n = 1;
  while (!tooTall) {
    for (const b of breaks) b.style.height = "0px";
    build(n);
    // A page break pushes what follows to the next page's top.
    for (const b of breaks) {
      const into = (b.offsetTop - g.margin) % step;
      if (into > 0) b.style.height = `${step - into}px`;
    }
    const needed = Math.max(1, Math.floor((reach() - 1) / step) + 1);
    if (needed <= n) {
      flow.style.minHeight = `${n * g.contentHeight + (n - 1) * (2 * g.margin + PAGE_GAP) + 2 * g.margin}px`;
      return n;
    }
    if (needed > limit) break;
    n = needed;
  }
  for (const b of breaks) b.style.height = "0px";
  build(1);
  flow.style.minHeight = `${g.height}px`;
  return 1;
}
