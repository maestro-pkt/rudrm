/**
 * @module utils/annotations/render
 * Draws annotations on the sheet, in the hand-drawn look of Neat Annotations
 * (https://github.com/syabro/neat-annotations, MIT): its colors, label font,
 * tilt, and arrow line. Its stylesheet isn't used, because it wraps the target
 * in an inline block, which would re-wrap the text and break the watermark.
 *
 * Each block that has annotations gets two hosts, one under its text (tints)
 * and one over it, each with its own closed shadow root: text in there is
 * invisible to the offsets that clips and shares count, and the drawings move
 * with their block when a print breaks across pages. All text is set with
 * textContent or a textarea's value.
 *
 * Used by utils/annotations/annotator.ts, for every layout.
 */
import type {
  Annotation,
  AnnotationColor,
  AnnotationShape,
  Place,
} from "../../../shared/annotations";
import type { Block, Box, Measure } from "./anchors";

const SVG = "http://www.w3.org/2000/svg";
/** Widest a callout's label gets, in sheet pixels. */
export const LABEL_WIDTH = 190;
/** How far a callout's label leans, in degrees. */
const TILT = -4;

/**
 * Styles inside each host's shadow root. --c is an annotation's line and text color, --m its tint.
 * pointer-events is off, so presses reach the text; only what can be dragged or typed in turns it
 * on. The same colors are in AnnotationToolbar.vue.
 */
const CSS = `
:host { position: absolute; top: 0; left: 0; width: 0; height: 0; user-select: none; pointer-events: none;
  text-align: left; text-indent: 0; white-space: normal; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
:host(.under) { z-index: -1; }
:host(.over) { z-index: 2; }
.c-amber { --c: light-dark(#b8751a, #f0b45a); --m: light-dark(color-mix(in oklch, #ffb000 30%, transparent), color-mix(in oklch, #ffb000 28%, transparent)); }
.c-blue { --c: light-dark(#3b72c4, #78a9ef); }
.c-green { --c: light-dark(#2f8f5b, #67c792); }
.c-red { --c: light-dark(#c45a38, #ee8a6e); }
.c-purple { --c: light-dark(#8657c8, #b998ef); }
.c-mono { --c: light-dark(#000, #fff); }
.c-blue, .c-green, .c-red, .c-purple, .c-mono { --m: color-mix(in oklch, var(--c) 24%, transparent); }
svg { position: absolute; top: 0; left: 0; width: 1px; height: 1px; overflow: visible; }
path, ellipse { fill: none; stroke: var(--c); stroke-linecap: round; stroke-linejoin: round; opacity: 0.9; }
.tint { fill: var(--m); stroke: none; opacity: 1; }
.thread { stroke-width: 1; stroke-dasharray: 2 4; opacity: 0.6; }
.text { position: absolute; box-sizing: border-box; color: var(--c); font: 400 15px/1.2 "Shantell Sans", cursive;
  font-style: normal; overflow-wrap: anywhere; white-space: pre-wrap; }
.label { width: max-content; max-width: ${LABEL_WIDTH}px; transform: rotate(${TILT}deg);
  text-shadow: 0 0 3px var(--pq-paper), 0 0 3px var(--pq-paper), 0 0 5px var(--pq-paper); }
/* On a picture, whose colors can be anything. */
.label.on-picture { padding: 1px 6px; border-radius: 4px; background: color-mix(in srgb, var(--pq-paper) 82%, transparent); }
.note { padding: 5px 8px; border-left: 2px solid var(--c); background: var(--m); border-radius: 3px; }
/* Black and white: a solid bubble, not a tint of its color. */
.note.c-mono { background: light-dark(#fff, #000); border: 1px solid var(--c); }
.space { padding: 2px 6px; font-size: 16px; line-height: 28.5px; }
.space.edges { outline: 1px dashed color-mix(in oklch, var(--c) 60%, transparent); outline-offset: -2px; border-radius: 4px; }
.grip { position: absolute; left: calc(50% - 20px); bottom: 2px; width: 40px; height: 4px; border-radius: 2px;
  background: var(--c); opacity: 0.6; cursor: ns-resize; pointer-events: auto; }
.on { outline: 2px solid var(--c); outline-offset: 2px; border-radius: 4px; }
.movable { cursor: move; pointer-events: auto; }
.ring { fill: none; stroke: var(--c); stroke-width: 1; stroke-dasharray: 3 3; }
textarea { display: block; width: 100%; box-sizing: border-box; margin: 0; padding: 0; border: 0; outline: 0; resize: none;
  overflow: hidden; background: none; color: inherit; font: inherit; pointer-events: auto; user-select: text; field-sizing: content; min-height: 1.2em; }
.label textarea { min-width: 120px; max-width: ${LABEL_WIDTH}px; }
.label.editing, .note.editing, .space.editing { outline: 2px solid var(--c); outline-offset: 2px; border-radius: 4px; }
`;

// One style sheet that all hosts adopt: there can be two hosts for every block.
let shared: CSSStyleSheet | undefined;
/**
 * The shared style sheet, made on first use.
 * Called by: Renderer.host().
 */
function styleSheet(): CSSStyleSheet {
  if (!shared) {
    shared = new CSSStyleSheet();
    shared.replaceSync(CSS);
  }
  return shared;
}

/** What a drawn annotation covers, for clicking and erasing. */
export interface Drawn {
  boxes: Box[];
  points?: number[];
}

/** Everything one pass needs to know, put together by layout() in annotator.ts. */
export interface Scene {
  blocks: Block[];
  m: Measure;
  /** The content column. */
  column: Box;
  /** The whole sheet's width and its margins. */
  width: number;
  margins: { l: number; r: number };
  /** The gaps opened for `space` annotations, by id. */
  spaces: Map<string, HTMLElement>;
  /** Editing marks (outlines, grips) are shown. */
  tools: boolean;
  selected: string | null;
  /** The annotation being typed in, and its text so far. */
  editing: { id: string; text: string } | null;
  /** Something was typed. */
  onInput: (area: HTMLTextAreaElement) => void;
  /** The editor lost focus. */
  onLeave: () => void;
}

/**
 * A repeatable random number per annotation, so its wobble doesn't change when it is drawn again.
 * An FNV-1a hash of the id seeds it.
 * Called by: Renderer.tint() and Renderer.mark().
 * @param id - the annotation
 * @returns a function giving the next number between -amount and amount
 */
function wobble(id: string) {
  let h = 2166136261;
  for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (amount: number) => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) ^ (h >>> 13);
    return (((h >>> 0) % 1000) / 1000 - 0.5) * 2 * amount;
  };
}

/** A coordinate with one decimal, to keep paths short. */
const f = (n: number) => Math.round(n * 10) / 10;

/**
 * A smooth line through points: quadratic curves between their midpoints.
 * Called by: shapePath().
 * @param p - x and y of each point, at least two points
 */
export function penPath(p: number[]): string {
  if (p.length < 6) return `M${f(p[0]!)} ${f(p[1]!)} L${f(p[2]!)} ${f(p[3]!)}`;
  let d = `M${f(p[0]!)} ${f(p[1]!)}`;
  for (let i = 2; i < p.length - 2; i += 2) {
    d += ` Q${f(p[i]!)} ${f(p[i + 1]!)} ${f((p[i]! + p[i + 2]!) / 2)} ${f((p[i + 1]! + p[i + 3]!) / 2)}`;
  }
  return `${d} L${f(p[p.length - 2]!)} ${f(p[p.length - 1]!)}`;
}

/**
 * An arrow with a slight bend and an open head, as Neat draws them.
 * Called by: shapePath(); Renderer.callout().
 * @param x0 - the tail
 * @param y0 - the tail
 * @param x1 - the point
 * @param y1 - the point
 */
export function arrowPath(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): string {
  const [dx, dy] = [x1 - x0, y1 - y0];
  const len = Math.hypot(dx, dy) || 1;
  const bend = Math.min(len * 0.12, 14);
  const [cx, cy] = [
    (x0 + x1) / 2 - (dy / len) * bend,
    (y0 + y1) / 2 + (dx / len) * bend,
  ];
  const a = Math.atan2(y1 - cy, x1 - cx);
  const h = Math.min(9, len / 2);
  /** The end of one side of the head, at an angle to the line. */
  const wing = (t: number) =>
    `${f(x1 - h * Math.cos(a + t))} ${f(y1 - h * Math.sin(a + t))}`;
  return `M${f(x0)} ${f(y0)} Q${f(cx)} ${f(cy)} ${f(x1)} ${f(y1)} M${wing(0.6)} L${f(x1)} ${f(y1)} L${wing(-0.6)}`;
}

/**
 * The outline of a drawn shape from its points.
 * Called by: Renderer.ink(); onPointerDown() in annotator.ts, for the preview.
 * @param shape - the kind of drawing
 * @param p - x and y of each point; all but a pen line have two points, the ends of the drag
 * @returns an SVG path
 */
export function shapePath(shape: AnnotationShape, p: number[]): string {
  const [x0, y0, x1, y1] = p as [number, number, number, number];
  if (shape === "pen") return penPath(p);
  if (shape === "arrow") return arrowPath(x0, y0, x1, y1);
  const [l, r, t, b] = [
    Math.min(x0, x1),
    Math.max(x0, x1),
    Math.min(y0, y1),
    Math.max(y0, y1),
  ];
  // Corners that overshoot a little, and a circle that doesn't quite meet.
  if (shape === "box")
    return `M${f(l - 1)} ${f(t + 1)} L${f(r + 1)} ${f(t - 1)} L${f(r)} ${f(b + 1)} L${f(l + 1)} ${f(b)} L${f(l)} ${f(t - 2)}`;
  const [cx, cy, rx, ry] = [(l + r) / 2, (t + b) / 2, (r - l) / 2, (b - t) / 2];
  // A point on the ellipse at an angle; k moves it in or out.
  const at = (deg: number, k = 1) =>
    `${f(cx + rx * k * Math.cos((deg * Math.PI) / 180))} ${f(cy + ry * k * Math.sin((deg * Math.PI) / 180))}`;
  return `M${at(-70)} A${f(rx)} ${f(ry)} 0 1 1 ${at(-110)} Q${at(-85, 1.06)} ${at(-55, 1.05)}`;
}

/**
 * Where a line from the box's middle toward (x, y) leaves the box, `gap` farther out.
 * Called by: Renderer.callout(), for both ends of the arrow.
 * @param b - the box
 * @param x - what to aim at
 * @param y - what to aim at
 * @param gap - space to leave outside the box
 */
function edge(b: Box, x: number, y: number, gap: number): [number, number] {
  const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
  const [dx, dy] = [x - cx, y - cy];
  const len = Math.hypot(dx, dy) || 1;
  const t = Math.min(
    dx ? b.w / 2 / Math.abs(dx) : Infinity,
    dy ? b.h / 2 / Math.abs(dy) : Infinity,
  );
  const k = Math.min(t === Infinity ? 0 : t, 1) + gap / len;
  return [cx + dx * k, cy + dy * k];
}

/**
 * The block showing a segment, or undefined when it isn't on the page.
 * Called by: textRange() and Renderer; annotator.ts.
 * @param blocks - the blocks on the page
 * @param s - the segment id
 */
export const blockOf = (blocks: Block[], s: string) =>
  blocks.find((b) => b.ids.includes(s));

/**
 * The boxes of the text between two places, by block.
 * Called by: Renderer.mark() and Renderer.callout().
 * @param scene - the blocks and the measure
 * @param from - the first character
 * @param to - the character after the last
 * @returns empty when either end isn't on the page
 */
export function textRange(
  scene: Pick<Scene, "blocks" | "m">,
  from: Place,
  to: Place,
): { block: Block; boxes: Box[] }[] {
  const a = blockOf(scene.blocks, from.s);
  const b = blockOf(scene.blocks, to.s);
  if (!a || !b) return [];
  return scene.blocks
    .filter((x) => !x.picture && x.index >= a.index && x.index <= b.index)
    .map((block) => ({
      block,
      boxes: scene.m.rects(
        block.el,
        block === a ? from.o : 0,
        block === b ? to.o : Infinity,
      ),
    }))
    .filter((x) => x.boxes.length);
}

/**
 * Draws one pass. Make a new one each time; `clear` removes the last pass's drawings.
 * Called by: layout() in annotator.ts.
 */
export class Renderer {
  private readonly hosts = new Map<
    string,
    { root: ShadowRoot; g: SVGGElement; x: number; y: number }
  >();
  readonly drawn = new Map<string, Drawn>();
  /** The open editor, to focus once everything is drawn. */
  area: HTMLTextAreaElement | null = null;

  /** @param scene - what to draw on */
  constructor(private readonly scene: Scene) {}

  /**
   * Remove every drawing of the last pass.
   * Called by: layout() in annotator.ts.
   * @param body - the sheet's body
   */
  static clear(body: HTMLElement) {
    for (const h of body.querySelectorAll(".ann-host")) h.remove();
  }

  /**
   * The drawing layer of a block, made on first use.
   * Called by: path() and text().
   * @param block - the block to draw on
   * @param layer - under its text, or over it
   * @returns its shadow root, the group to add paths to, and where it is on the sheet
   */
  private host(block: Block, layer: "under" | "over") {
    const key = `${block.index}|${layer}`;
    let h = this.hosts.get(key);
    if (!h) {
      const el = document.createElement("span");
      el.className = `ann-host ${layer}`;
      const root = el.attachShadow({ mode: "closed" });
      root.adoptedStyleSheets = [styleSheet()];
      block.el.prepend(el);
      const { x, y } = this.scene.m.of(el);
      const svg = document.createElementNS(SVG, "svg");
      const g = document.createElementNS(SVG, "g");
      // So paths can use sheet coordinates whichever block they hang on.
      g.setAttribute("transform", `translate(${-x} ${-y})`);
      svg.append(g);
      root.append(svg);
      h = { root, g, x, y };
      this.hosts.set(key, h);
    }
    return h;
  }

  /**
   * Add a path.
   * Called by: every method that draws a line or tint.
   * @param d - the path, in sheet coordinates
   * @param cls - more classes, such as "tint"
   * @param width - the line's width
   */
  private path(
    block: Block,
    layer: "under" | "over",
    color: AnnotationColor,
    d: string,
    cls = "",
    width = 1.5,
  ) {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("class", `c-${color} ${cls}`);
    p.setAttribute("d", d);
    p.setAttribute("stroke-width", String(width));
    this.host(block, layer).g.append(p);
    return p;
  }

  /**
   * Text, or its editor while the person is typing. Returns the element and moves it with `put`.
   * Called by: callout(), space() and notes().
   * @param block - the block to hang it on
   * @param id - the annotation
   * @param color - its color
   * @param cls - "label", "note" or "space"
   * @param value - its text
   */
  private text(
    block: Block,
    id: string,
    color: AnnotationColor,
    cls: string,
    value: string,
  ) {
    const h = this.host(block, "over");
    const el = document.createElement("div");
    const { selected, editing, tools } = this.scene;
    el.className = `text ${cls} c-${color}${selected === id && tools ? " on" : ""}${tools ? " movable" : ""}`;
    if (editing?.id === id) {
      el.classList.add("editing");
      const area = document.createElement("textarea");
      area.value = editing.text;
      area.maxLength = 5000;
      area.setAttribute("aria-label", "Annotation text");
      area.addEventListener("input", () => this.scene.onInput(area));
      area.addEventListener("blur", () => this.scene.onLeave());
      el.append(area);
      this.area = area;
    } else el.textContent = value;
    h.root.append(el);
    return {
      el,
      put: (x: number, y: number) => {
        el.style.left = `${f(x - h.x)}px`;
        el.style.top = `${f(y - h.y)}px`;
      },
    };
  }

  /**
   * A wobbly filled patch behind each box.
   * Called by: mark() and callout().
   * @param boxes - the text's boxes, one per line
   */
  private tint(block: Block, id: string, color: AnnotationColor, boxes: Box[]) {
    const w = wobble(id);
    for (const b of boxes) {
      const [l, r, t, u] = [b.x - 4, b.x + b.w + 4, b.y, b.y + b.h];
      this.path(
        block,
        "under",
        color,
        `M${f(l + w(2))} ${f(t + w(1.5))} L${f(r + w(2))} ${f(t + w(1.5))} L${f(r + w(2))} ${f(u + w(1.5))} L${f(l + w(2))} ${f(u + w(1.5))} Z`,
        "tint",
      );
    }
  }

  /**
   * The dashed outline of what is selected.
   * Called by: mark() and ink().
   * @param b - what to go around
   */
  private ring(block: Block, color: AnnotationColor, b: Box) {
    this.path(
      block,
      "over",
      color,
      `M${f(b.x - 5)} ${f(b.y - 5)} h${f(b.w + 10)} v${f(b.h + 10)} h${f(-b.w - 10)} Z`,
      "ring",
    );
  }

  /**
   * Draw everything. An annotation whose segment isn't on the page is skipped.
   * Called by: layout() in annotator.ts.
   * @param items - the annotations by id
   */
  draw(items: Iterable<[string, Annotation]>) {
    const notes: {
      id: string;
      a: Extract<Annotation, { k: "note" }>;
      block: Block;
      y: number;
      mid: number;
    }[] = [];
    for (const [id, a] of items) {
      if (a.k === "mark") this.mark(id, a);
      else if (a.k === "callout") this.callout(id, a);
      else if (a.k === "ink") this.ink(id, a);
      else if (a.k === "space") this.space(id, a);
      else if (a.k === "note") {
        const block = blockOf(this.scene.blocks, a.at.s);
        if (!block) continue;
        const line = this.scene.m.lineAt(block, a.at.o);
        notes.push({
          id,
          a,
          block,
          y: line.y + a.dy,
          mid: line.y + line.h / 2,
        });
      }
    }
    // Last and sorted, because each note's place depends on the one above it.
    for (const side of ["l", "r"] as const)
      this.notes(
        side,
        notes.filter((n) => n.a.side === side).sort((p, q) => p.y - q.y),
      );
  }

  /**
   * A highlight or underline.
   * Called by: draw().
   */
  private mark(id: string, a: Extract<Annotation, { k: "mark" }>) {
    const boxes: Box[] = [];
    for (const part of textRange(this.scene, a.from, a.to)) {
      boxes.push(...part.boxes);
      if (a.style === "highlight")
        this.tint(part.block, id, a.color, part.boxes);
      else {
        const w = wobble(id);
        for (const b of part.boxes) {
          const y = b.y + b.h + 1;
          this.path(
            part.block,
            "over",
            a.color,
            `M${f(b.x - 1)} ${f(y + w(1))} Q${f(b.x + b.w / 2)} ${f(y + w(2.5))} ${f(b.x + b.w + 1)} ${f(y + w(1))}`,
            "",
            2,
          );
        }
      }
      if (this.scene.selected === id && this.scene.tools)
        for (const b of part.boxes) this.ring(part.block, a.color, b);
    }
    if (boxes.length) this.drawn.set(id, { boxes });
  }

  /**
   * A label with an arrow to a point (`at`), or to the first line of the text it is about.
   * Called by: draw().
   */
  private callout(id: string, a: Extract<Annotation, { k: "callout" }>) {
    let block: Block | undefined;
    let target: Box | undefined;
    if (a.at) {
      block = blockOf(this.scene.blocks, a.at.s);
      if (!block) return;
      const line = this.scene.m.lineAt(block, a.at.o);
      target = {
        x: this.scene.column.x + a.at.x - 2,
        y: line.y + a.at.y - 2,
        w: 4,
        h: 4,
      };
    } else {
      const parts = textRange(this.scene, a.from, a.to);
      for (const p of parts) this.tint(p.block, id, a.color, p.boxes);
      block = parts[0]?.block;
      target = parts[0]?.boxes[0];
    }
    if (!block || !target) return;
    const { el, put } = this.text(
      block,
      id,
      a.color,
      block.picture ? "label on-picture" : "label",
      a.text,
    );
    const [w, h] = [el.offsetWidth, el.offsetHeight];
    const box = {
      x: target.x + target.w / 2 + a.dx - w / 2,
      y: target.y + target.h / 2 + a.dy - h / 2,
      w,
      h,
    };
    put(box.x, box.y);
    const from = edge(box, target.x + target.w / 2, target.y + target.h / 2, 6);
    const to = edge(target, box.x + w / 2, box.y + h / 2, 5);
    // Too close for an arrow: the label touches what it's about.
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) > 10)
      this.path(block, "over", a.color, arrowPath(...from, ...to));
    this.drawn.set(id, { boxes: [box] });
  }

  /**
   * A drawing: pen line, arrow, circle or box.
   * Called by: draw().
   */
  private ink(id: string, a: Extract<Annotation, { k: "ink" }>) {
    const block = blockOf(this.scene.blocks, a.at.s);
    if (!block) return;
    const { y } = this.scene.m.lineAt(block, a.at.o);
    const { x } = this.scene.column;
    const p = a.pts.map((v, i) => v + (i % 2 ? y : x));
    this.path(block, "over", a.color, shapePath(a.shape, p), "", a.w);
    const xs = p.filter((_, i) => !(i % 2));
    const ys = p.filter((_, i) => i % 2);
    const [l, t] = [Math.min(...xs), Math.min(...ys)];
    const box = { x: l, y: t, w: Math.max(...xs) - l, h: Math.max(...ys) - t };
    if (this.scene.selected === id && this.scene.tools)
      this.ring(block, a.color, box);
    // A circle or box is touched on its outline, like a pen line. For a circle
    // that is roughly the diamond through its four sides.
    const corners = [
      l,
      t,
      l + box.w,
      t,
      l + box.w,
      t + box.h,
      l,
      t + box.h,
      l,
      t,
    ];
    const mid = [
      l,
      t + box.h / 2,
      l + box.w / 2,
      t,
      l + box.w,
      t + box.h / 2,
      l + box.w / 2,
      t + box.h,
      l,
      t + box.h / 2,
    ];
    this.drawn.set(id, {
      boxes: [box],
      points: a.shape === "box" ? corners : a.shape === "circle" ? mid : p,
    });
  }

  /**
   * The text in an inserted space, which fills the gap insertSpaces() opened.
   * Called by: draw().
   */
  private space(id: string, a: Extract<Annotation, { k: "space" }>) {
    const gap = this.scene.spaces.get(id);
    const block = blockOf(this.scene.blocks, a.at.s);
    if (!gap || !block) return;
    const box = this.scene.m.of(gap);
    const { el, put } = this.text(
      block,
      id,
      a.color,
      this.scene.tools ? "space edges" : "space",
      a.text,
    );
    put(box.x, box.y);
    el.style.width = `${f(box.w)}px`;
    el.style.height = `${f(box.h)}px`;
    if (this.scene.tools) {
      const grip = document.createElement("div");
      grip.className = "grip";
      el.append(grip);
    }
    this.drawn.set(id, { boxes: [box] });
  }

  /**
   * One side's margin notes, top to bottom, each pushed below the one before it.
   * Called by: draw(), once per side.
   * @param side - which margin
   * @param list - its notes, sorted by the height they want (`y`); `mid` is their line's middle
   */
  private notes(
    side: "l" | "r",
    list: {
      id: string;
      a: Extract<Annotation, { k: "note" }>;
      block: Block;
      y: number;
      mid: number;
    }[],
  ) {
    const { margins, width, column } = this.scene;
    let free = -Infinity;
    for (const n of list) {
      const x = side === "l" ? 14 : width - margins.r + 14;
      const w = Math.max(margins[side] - 28, 60);
      const { el, put } = this.text(n.block, n.id, n.a.color, "note", n.a.text);
      el.style.width = `${w}px`;
      const box = { x, y: Math.max(n.y, free), w, h: el.offsetHeight };
      put(box.x, box.y);
      free = box.y + box.h + 8;
      const [from, to] =
        side === "l"
          ? [x + w + 2, column.x - 3]
          : [x - 2, column.x + column.w + 3];
      this.path(
        n.block,
        "over",
        n.a.color,
        `M${f(from)} ${f(box.y + 12)} L${f(to)} ${f(n.mid)}`,
        "thread",
      );
      this.drawn.set(n.id, { boxes: [box] });
    }
  }
}
