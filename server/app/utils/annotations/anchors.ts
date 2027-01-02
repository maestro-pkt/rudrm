/**
 * @module utils/annotations/anchors
 * Where things are on the viewer's sheet, for annotations. A place is a
 * segment id and a character offset (UTF-16 units, the same offsets clips and
 * shares use), never a screen position, so it survives another window size,
 * another day's session font, and inserted space.
 *
 * All coordinates here are sheet pixels: unscaled, from the sheet's top left.
 * The sheet is shown with a CSS transform (utils/annotations/sheet.ts), which
 * never re-wraps text, so lines break at the same offsets everywhere.
 *
 * Invariant: nothing may add text to a segment's element or wrap its text.
 * selectedSegmentRange() in pages/viewer/[id].vue counts its characters.
 * Inserted space is an empty element; notes sit in nested shadow roots, which
 * Range.toString() and textContent don't see.
 *
 * Used by utils/annotations/annotator.ts and render.ts.
 */
/** A rectangle in sheet pixels. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** One rendered line of a block: its box and its first and last (exclusive) character offsets. */
export interface Line extends Box {
  start: number;
  end: number;
}

/** A rendered text block or picture. */
export interface Block {
  /** Every segment id it shows: one for text, all the tiles of a picture. */
  ids: string[];
  el: HTMLElement;
  picture: boolean;
  /** Its first segment's index: reading order, and what a text selection reports. */
  index: number;
}

/** Inserted space: before the line starting at `o`, or at the end of the block (`o` = its length). */
export interface SpaceAt {
  id: string;
  s: string;
  o: number;
  lines: number;
}

/** The class of an inserted space. Styled in utils/annotations/sheet.ts. */
export const SPACE_CLASS = "ann-space";

/**
 * The block's text nodes, in order. Inserted elements hold none.
 * Called by: textLength(), Measure.rects() and insertSpaces().
 * @param el - the block's element
 */
function textNodes(el: HTMLElement): Text[] {
  const out: Text[] = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) out.push(n as Text);
  return out;
}

/**
 * The block's length in UTF-16 units.
 * Called by: Measure.lines() and insertSpaces().
 * @param el - the block's element
 */
export function textLength(el: HTMLElement): number {
  return textNodes(el).reduce((n, t) => n + t.data.length, 0);
}

/**
 * The DOM position of a character offset.
 * Called by: insertSpaces().
 * @param nodes - the block's text nodes, in order
 * @param offset - characters from the block's start
 * @returns the text node and the offset in it: its end for an offset past the last character, null
 *   if there is no text
 */
function domPoint(nodes: Text[], offset: number): [Text, number] | null {
  let left = offset;
  for (const t of nodes) {
    if (left < t.data.length) return [t, left];
    left -= t.data.length;
  }
  const last = nodes[nodes.length - 1];
  return last ? [last, last.data.length] : null;
}

/**
 * Measures the sheet. Make a new one after anything that moves text: it caches lines.
 * Called by: layout() in annotator.ts makes one per layout; Renderer draws with it.
 */
export class Measure {
  private readonly cache = new Map<HTMLElement, Line[]>();
  /** @param scale the sheet's scale now: it changes with the window, as the sheet's place does with scrolling */
  constructor(
    private readonly sheet: HTMLElement,
    private readonly scale: () => number,
  ) {}

  /**
   * Window coordinates to sheet coordinates, undoing scroll and scale.
   * Called by: box() and the pointer handlers in annotator.ts.
   * @param clientX - from an event or a client rectangle
   * @param clientY - likewise
   */
  toSheet(clientX: number, clientY: number): { x: number; y: number } {
    const o = this.sheet.getBoundingClientRect();
    const k = this.scale();
    return { x: (clientX - o.left) / k, y: (clientY - o.top) / k };
  }

  /**
   * A client rectangle as a sheet box.
   * Called by: of() and rects().
   */
  private box(r: DOMRect): Box {
    return {
      ...this.toSheet(r.left, r.top),
      w: r.width / this.scale(),
      h: r.height / this.scale(),
    };
  }

  /**
   * An element's box.
   * Called by: lines() and nearest(); layout() in annotator.ts; Renderer.
   * @param el - any element on the sheet
   */
  of(el: Element): Box {
    return this.box(el.getBoundingClientRect());
  }

  /**
   * The boxes of characters [from, to), one per line.
   * Called by: lines(); textRange() in render.ts.
   * @param el - the block's element
   * @param from - first character
   * @param to - the character after the last; Infinity for the rest of the block
   */
  rects(el: HTMLElement, from: number, to: number): Box[] {
    const raw: Box[] = [];
    let at = 0;
    // Text node by text node: a range over the whole block would also report inserted space.
    for (const t of textNodes(el)) {
      const a = Math.max(from - at, 0);
      const b = Math.min(to - at, t.data.length);
      at += t.data.length;
      if (b <= a) continue;
      const r = document.createRange();
      r.setStart(t, a);
      r.setEnd(t, b);
      for (const c of r.getClientRects())
        if (c.width > 0) raw.push(this.box(c));
    }
    // Join the pieces of a line (one per text node): those whose middles are less than half a line
    // apart in height.
    const out: Box[] = [];
    for (const r of raw) {
      const last = out[out.length - 1];
      if (
        last &&
        Math.abs(last.y + last.h / 2 - (r.y + r.h / 2)) <
          Math.min(last.h, r.h) / 2
      ) {
        const right = Math.max(last.x + last.w, r.x + r.w);
        const bottom = Math.max(last.y + last.h, r.y + r.h);
        last.x = Math.min(last.x, r.x);
        last.y = Math.min(last.y, r.y);
        last.w = right - last.x;
        last.h = bottom - last.y;
      } else out.push({ ...r });
    }
    return out;
  }

  /**
   * The block's lines, top to bottom. A picture is one line.
   * Finds each line's end by binary search over the characters' heights, as the DOM doesn't say
   * where lines break.
   * Called by: lineAt() and nearest().
   * @param b - the block
   * @returns at least one line, even for an empty block
   */
  lines(b: Block): Line[] {
    let lines = this.cache.get(b.el);
    if (lines) return lines;
    lines = [];
    const n = b.picture ? 0 : textLength(b.el);
    if (b.picture)
      lines.push({
        ...this.of(b.el.querySelector(".pic-body") ?? b.el),
        start: 0,
        end: 0,
      });
    // The middle of the line a character is on. A space hanging at a line's end may have
    // no box: it belongs to the line of the character before it.
    const mid = (i: number, from: number): number | null => {
      for (; i >= from; i--) {
        const [r] = this.rects(b.el, i, i + 1);
        if (r) return r.y + r.h / 2;
      }
      return null;
    };
    for (let start = 0; start < n;) {
      let first = start;
      while (first < n && mid(first, first) === null) first++;
      if (first === n) break;
      const y = mid(first, first)!;
      const { h } = this.rects(b.el, first, first + 1)[0]!;
      // The last character still on this line.
      let lo = first;
      let hi = n - 1;
      while (lo < hi) {
        const probe = (lo + hi + 1) >> 1;
        if (Math.abs(mid(probe, first)! - y) < h / 2) lo = probe;
        else hi = probe - 1;
      }
      lines.push({
        ...this.rects(b.el, start, lo + 1)[0]!,
        start,
        end: lo + 1,
      });
      start = lo + 1;
    }
    if (!lines.length) lines.push({ ...this.of(b.el), start: 0, end: n });
    this.cache.set(b.el, lines);
    return lines;
  }

  /**
   * The line holding a character offset (the last one for an offset past the end).
   * Called by: Renderer in render.ts, to place notes, callouts and drawings.
   * @param b - the block
   * @param offset - the character
   */
  lineAt(b: Block, offset: number): Line {
    const lines = this.lines(b);
    return lines.find((l) => offset < l.end) ?? lines[lines.length - 1]!;
  }

  /**
   * The block and line nearest a height on the sheet.
   * Called by: annotator.ts, to anchor what is made by clicking or drawing.
   * @param blocks - the blocks to look through
   * @param y - the height, in sheet pixels
   * @returns null only when there are no blocks
   */
  nearest(blocks: Block[], y: number): { block: Block; line: Line } | null {
    let best: { block: Block; line: Line } | null = null;
    let gap = Infinity;
    for (const block of blocks) {
      const o = this.of(block.el);
      // Farther than the best so far: don't measure its lines, which is slow.
      if (Math.max(o.y - y, y - o.y - o.h) >= gap) continue;
      for (const line of this.lines(block)) {
        const d = Math.max(line.y - y, y - line.y - line.h, 0);
        if (d < gap) {
          gap = d;
          best = { block, line };
        }
      }
    }
    return best;
  }
}

/**
 * Remove every inserted space and rejoin the text it split.
 * Called by: layout() in annotator.ts, before each layout.
 * @param root - the sheet's body
 */
export function clearSpaces(root: HTMLElement) {
  for (const el of root.querySelectorAll(`.${SPACE_CLASS}`)) {
    const parent = el.parentNode!;
    el.remove();
    parent.normalize();
  }
}

/**
 * Open inserted space. Each is an empty block of whole line-heights (the `lh`
 * unit), so the Morse watermark, which repeats once per line, stays under its
 * lines and runs through the space.
 * Called by: layout() in annotator.ts.
 * @returns the element made for each, by annotation id
 * @param blocks - the blocks on the page
 * @param spaces - the spaces to open
 */
export function insertSpaces(
  blocks: Block[],
  spaces: SpaceAt[],
): Map<string, HTMLElement> {
  const made = new Map<string, HTMLElement>();
  for (const b of blocks) {
    // Last first, so an insertion never moves the next one's place.
    const mine = spaces
      .filter((s) => b.ids.includes(s.s))
      .sort((x, y) => y.o - x.o);
    for (const s of mine) {
      const el = document.createElement("span");
      el.className = SPACE_CLASS;
      el.style.height = `${s.lines}lh`;
      made.set(s.id, el);
      if (b.picture) {
        if (s.o === 0) b.el.prepend(el);
        else b.el.append(el);
        continue;
      }
      const nodes = textNodes(b.el);
      const at = s.o < textLength(b.el) ? domPoint(nodes, s.o) : null;
      if (!at) b.el.append(el);
      else {
        const r = document.createRange();
        r.setStart(...at);
        r.insertNode(el);
      }
    }
  }
  return made;
}
