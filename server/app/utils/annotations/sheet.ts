/**
 * @module utils/annotations/sheet
 * The page the viewer draws content on: a left margin, the content, a right
 * margin. It has a fixed width and is scaled down to fit a smaller window
 * instead of re-wrapping, so a drawing made on one screen lands on the same
 * words on another. Built inside the viewer's closed shadow root.
 *
 * A transform does the scaling, not `zoom`: zoom lays the text out again at
 * the new size, and rounding could then break a line somewhere else.
 *
 * Used by buildFrame() in pages/viewer/[id].vue; the annotator draws on it.
 */

/** Width of the text itself, in sheet pixels. Changing it moves every saved drawing. */
export const TEXT_WIDTH = 736;

/**
 * The sheet's styles, for a <style> in the shadow root. --ml and --mr are the margin widths, set by
 * setMargins().
 */
export const SHEET_STYLE = `
.fit { position: relative; }
.sheet { position: relative; display: grid; grid-template-columns: var(--ml, 0px) max-content var(--mr, 0px);
  width: max-content; transform-origin: 0 0; }
.sheet > .wm { grid-column: 2; }
.wm { position: relative; box-sizing: content-box; }
/* One stacking context for text, highlights (below the text) and notes (above it). */
.wm-body { position: relative; isolation: isolate; }
.wm-body.text { width: ${TEXT_WIDTH}px; }
/* A document with pages is as wide as its page (utils/paginate.ts), set on the element. */
.wm-body.text.paged { overflow: visible; }
.wm-body [data-segment-index], .wm-body .pic { position: relative; }
.wm-body p, .wm-body .li, .wm-body blockquote { line-height: 1.9; }
.wm-body .pic { width: max-content; max-width: 100%; }
.wm-body.text .pic { font-size: inherit; line-height: 1.9; }
.pic-body { display: block; }
.ann-space { display: block; user-select: none; }
.margin { grid-row: 1; background: rgba(var(--pq-ink-rgb), 0.025); }
/* The outer edge of a margin, to drag. */
.annotating .margin::after { content: ""; position: absolute; top: 0; bottom: 0; width: 8px; cursor: ew-resize;
  background: rgba(var(--pq-ink-rgb), 0.12); }
.annotating .margin.l::after { left: 0; }
.annotating .margin.r::after { right: 0; }
.drawing { touch-action: none; user-select: none; cursor: crosshair; }
.drawing [data-segment-index] { user-select: none !important; }
.placing { cursor: copy; }
.margin.l { grid-column: 1; border-right: 1px dashed var(--pq-line); }
.margin.r { grid-column: 3; border-left: 1px dashed var(--pq-line); }
@media print {
  /* Chromium shrinks a page that is too wide by itself; a transform would be cut at page ends. */
  .fit { width: auto !important; height: auto !important; margin: 0 !important; }
  .sheet { transform: none !important; }
  .margin { background: none; border-color: transparent; }
  .wm-body [data-segment-index], .wm-body .pic { break-inside: avoid; }
}
`;

/** What buildSheet() returns. */
export interface Sheet {
  /** The sheet itself, margins included: the element that is scaled. */
  el: HTMLElement;
  /** The content column. */
  body: HTMLElement;
  /** Current scale: screen pixels per sheet pixel. */
  readonly scale: number;
  /** Margin widths in sheet pixels; 0 removes one. */
  setMargins(left: number, right: number): void;
  /** Fit to the window. Also done by itself whenever the window or the sheet changes size. */
  fit(): void;
  /** Stop watching sizes. The elements stay until the shadow root is emptied. */
  destroy(): void;
}

/**
 * Build the sheet around `frame` (the watermarked content) and keep it fitted.
 * Called by: buildFrame() in pages/viewer/[id].vue, on every render.
 * @param host the shadow host, whose width is what's available
 * @param opts.shrink false for a picture item: it keeps its real size, as before, and scrolls
 * @param root its shadow root, which the sheet is added to
 * @param frame the watermark frame, the grid's middle column
 * @param body the content in the frame, handed back as `body`
 */
export function buildSheet(
  host: HTMLElement,
  root: ShadowRoot,
  frame: HTMLElement,
  body: HTMLElement,
  opts: { shrink: boolean },
): Sheet {
  /** A div with a class. */
  const div = (cls: string) => {
    const d = document.createElement("div");
    d.className = cls;
    return d;
  };
  const style = document.createElement("style");
  style.textContent = SHEET_STYLE;
  const fitBox = div("fit");
  const el = div("sheet");
  const left = div("margin l");
  const right = div("margin r");
  left.hidden = right.hidden = true;
  el.append(left, frame, right);
  fitBox.append(el);
  root.append(style, fitBox);

  let scale = 1;
  // The transform doesn't change the space the sheet takes in the page, so the
  // box around it is given the scaled size.
  const fit = () => {
    const room = host.clientWidth;
    const w = el.offsetWidth;
    if (!room || !w) return;
    scale = opts.shrink ? Math.min(1, room / w) : 1;
    el.style.transform = scale === 1 ? "" : `scale(${scale})`;
    fitBox.style.width = `${w * scale}px`;
    fitBox.style.height = `${el.offsetHeight * scale}px`;
    // Pictures stay at the left edge, where they always were.
    fitBox.style.margin = opts.shrink ? "0 auto" : "0";
  };
  const watch = new ResizeObserver(fit);
  watch.observe(host);
  watch.observe(el);
  return {
    el,
    body,
    get scale() {
      return scale;
    },
    setMargins(l, r) {
      el.style.setProperty("--ml", `${l}px`);
      el.style.setProperty("--mr", `${r}px`);
      left.hidden = !l;
      right.hidden = !r;
      fit();
    },
    fit,
    destroy: () => watch.disconnect(),
  };
}
