/**
 * @module utils/annotations/annotator
 * Annotating on the viewer's sheet: tools, selecting, moving, typing. The
 * viewer page attaches it after each render and detaches it before each clear;
 * what the person made stays in the store in between.
 *
 * What the toolbar shows is `state` (reactive). Positions are worked out again
 * from segments and offsets on every layout (utils/annotations/anchors.ts).
 */
import { reactive } from "vue";
import {
  ANNOTATION_COLORS,
  ANNOTATION_LIMITS,
  MARGINS_ID,
  type Annotation,
  type AnnotationColor,
  type AnnotationShape,
  type Place,
} from "../../../shared/annotations";
import {
  type Block,
  type Box,
  clearSpaces,
  insertSpaces,
  Measure,
  type SpaceAt,
} from "./anchors";
import { blockOf, type Drawn, Renderer, type Scene, shapePath } from "./render";
import type { Sheet } from "./sheet";
import { AnnotationStore, type Change, type SaveStatus } from "./store";

export type Tool =
  | "select"
  | "highlight"
  | "underline"
  | "callout"
  | "note-l"
  | "note-r"
  | "space"
  | AnnotationShape
  | "eraser";
const SHAPES: readonly Tool[] = ["pen", "arrow", "circle", "box"];
const MARGIN = 240;
/** A side with notes on it can't be narrower. */
const MIN_MARGIN = 120;
const SPACE_LINES = 3;

/** The person's text selection, as segment indexes and offsets (selectedSegmentRange in the viewer). */
export interface TextSelection {
  startIndex: number;
  endIndex: number;
  startOffset: number;
  endOffset: number;
}

export interface AnnotatorOptions {
  leaseId: () => string;
  selection: () => TextSelection | null;
  clearSelection: () => void;
  /** Where the list of annotations is drawn. */
  list: () => HTMLElement | null;
  readOnly: boolean;
  /** Called before a layout measures the page, so that pages can move first. */
  beforeMeasure?: () => void;
}

const KINDS: Record<string, string> = {
  highlight: "Highlight",
  underline: "Underline",
  callout: "Callout",
  note: "Margin note",
  space: "Space",
  pen: "Drawing",
  arrow: "Arrow",
  circle: "Circle",
  box: "Box",
};

/**
 * The annotation tools for one open item: the current tool and its state, drawing on the pages,
 * the list beside them, and saving.
 * Called by: pages/viewer/[id].vue, as it is set up.
 * @param opts - how to reach the viewer's lease, selection and list.
 * @returns the reactive state and the actions that the viewer and AnnotationToolbar use.
 */
export function createAnnotator(opts: AnnotatorOptions) {
  const state = reactive({
    /** On a page: false while it is loading or blanked. */
    attached: false,
    open: false,
    readOnly: opts.readOnly,
    visible: true,
    listed: false,
    tool: "select" as Tool,
    color: "amber" as AnnotationColor,
    selected: null as string | null,
    count: 0,
    canUndo: false,
    canRedo: false,
    marginL: 0,
    marginR: 0,
    status: "saved" as SaveStatus,
    message: "",
  });

  const store = new AnnotationStore({
    leaseId: opts.leaseId,
    onChange: () => schedule(),
    onStatus: (status, message = "") =>
      Object.assign(state, { status, message }),
  });

  let sheet: Sheet | null = null;
  let blocks: Block[] = [];
  let scene: Scene | null = null;
  let drawn = new Map<string, Drawn>();
  let frame = 0;
  let listRoot: ShadowRoot | null = null;
  // Text being typed: the annotation, what it was before, and the text so far.
  // `also` is what came with a new one (the margin it opened): one step for undo.
  let editing: {
    id: string;
    before?: Annotation;
    text: string;
    caret: number;
    also: Change[];
  } | null = null;
  let typing: ReturnType<typeof setTimeout> | undefined;
  let printing = false;
  let drawing = false; // a layout is running: ignore the blur it causes

  // ---------------------------------------------------------------- layout

  function schedule() {
    if (!frame && sheet) frame = requestAnimationFrame(layout);
  }

  function margins(): { l: number; r: number } {
    const set = store.items.get(MARGINS_ID);
    const out = set?.k === "margins" ? { l: set.l, r: set.r } : { l: 0, r: 0 };
    for (const a of store.items.values())
      if (a.k === "note") out[a.side] = Math.max(out[a.side], MIN_MARGIN);
    return out;
  }

  /** Put everything where it belongs, from scratch. */
  function layout() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!sheet) return;
    drawing = true;
    const { body } = sheet;
    Renderer.clear(body);
    clearSpaces(body);
    const shown = state.visible ? [...store.items] : [];
    const m0 = state.visible ? margins() : { l: 0, r: 0 };
    const tools = state.open && state.visible && !printing;
    sheet.setMargins(m0.l, m0.r);
    sheet.el.classList.toggle("annotating", tools && !state.readOnly);
    sheet.el.classList.toggle(
      "drawing",
      tools && (SHAPES.includes(state.tool) || state.tool === "eraser"),
    );
    sheet.el.classList.toggle(
      "placing",
      tools && ["callout", "note-l", "note-r", "space"].includes(state.tool),
    );
    const spaces = insertSpaces(
      blocks,
      shown.flatMap(([id, a]): SpaceAt[] =>
        a.k === "space" ? [{ id, ...a.at, lines: a.lines }] : [],
      ),
    );
    opts.beforeMeasure?.(); // the viewer re-pages around the inserted space
    sheet.fit();
    const m = new Measure(sheet.el, () => sheet?.scale ?? 1);
    scene = {
      blocks,
      m,
      spaces,
      tools,
      editing,
      column: m.of(body),
      width: sheet.el.offsetWidth,
      margins: m0,
      selected: state.selected,
      onInput,
      onLeave: () => {
        if (!drawing) endEdit();
      },
    };
    const r = new Renderer(scene);
    r.draw(shown);
    drawn = r.drawn;
    if (r.area && editing) {
      r.area.focus({ preventScroll: true });
      r.area.setSelectionRange(editing.caret, editing.caret);
    }
    drawing = false;
    Object.assign(state, {
      count: store.items.size - (store.items.has(MARGINS_ID) ? 1 : 0),
      canUndo: store.canUndo,
      canRedo: store.canRedo,
      marginL: m0.l,
      marginR: m0.r,
    });
    drawList();
  }

  // ---------------------------------------------------------------- typing

  function onInput(area: HTMLTextAreaElement) {
    if (!editing) return;
    editing.text = area.value;
    editing.caret = area.selectionStart;
    // Saved as it is typed, but drawn again only at the end.
    clearTimeout(typing);
    typing = setTimeout(keepText, 800);
  }

  /** Put the text typed so far into the store, so it is saved whatever happens next. */
  function keepText() {
    clearTimeout(typing);
    const a = editing && store.items.get(editing.id);
    if (editing && a && "text" in a && a.text !== editing.text)
      store.draft(editing.id, { ...a, text: editing.text }, true);
  }

  /** Open the editor. `made`: the annotation is new, and came with these changes. */
  function edit(id: string, made?: Change[]) {
    const a = store.items.get(id);
    if (!a || !("text" in a) || state.readOnly) return;
    if (editing) endEdit();
    editing = {
      id,
      before: made ? undefined : a,
      text: a.text,
      caret: a.text.length,
      also: made ?? [],
    };
    state.selected = id;
    layout(); // now, so the first letter typed lands in it
  }

  /** Close the editor. A note or callout left empty goes away again. */
  function endEdit() {
    if (!editing) return;
    keepText();
    const { id, before, also } = editing;
    editing = null;
    const now = store.items.get(id);
    const empty = now && "text" in now && now.k !== "space" && !now.text.trim();
    if (empty) {
      store.draft(id, undefined);
      if (before) store.record([{ id, before }]);
      else for (const c of also) store.draft(c.id, c.before);
    } else if (now && now !== before)
      store.record([...also, { id, before, after: now }]);
    // So the next color picked is for the next annotation, not this one.
    if (state.selected === id) state.selected = null;
    schedule();
  }

  // ---------------------------------------------------------------- making

  const clampText = (b: Block, o: number): Place => ({ s: b.ids[0]!, o });

  /** The selected text as two places, or null. */
  function selected(): { from: Place; to: Place } | null {
    const s = opts.selection();
    if (!s) return null;
    const a = blocks.find((b) => b.index === s.startIndex);
    const b = blocks.find((x) => x.index === s.endIndex);
    return a && b
      ? { from: clampText(a, s.startOffset), to: clampText(b, s.endOffset) }
      : null;
  }

  function add(a: Annotation): string {
    const id = crypto.randomUUID();
    store.change([{ id, after: a }]);
    return id;
  }

  function mark(style: "highlight" | "underline"): boolean {
    const sel = selected();
    if (!sel) return false;
    add({ k: "mark", style, color: state.color, ...sel });
    opts.clearSelection();
    return true;
  }

  /** Make something to type in, and open it. Undo takes the whole thing back in one step. */
  function addAndEdit(a: Annotation, also: Change[] = []) {
    const id = crypto.randomUUID();
    for (const c of also) store.draft(c.id, c.after);
    store.draft(id, a);
    opts.clearSelection();
    state.tool = "select";
    edit(id, also);
  }

  function callout(at?: { x: number; y: number }): boolean {
    const sel = selected();
    if (sel) {
      addAndEdit({
        k: "callout",
        color: state.color,
        text: "",
        ...sel,
        dx: 120,
        dy: -58,
      });
      return true;
    }
    const near = at && scene?.m.nearest(blocks, at.y);
    if (!near) return false;
    const place = { s: near.block.ids[0]!, o: near.line.start };
    addAndEdit({
      k: "callout",
      color: state.color,
      text: "",
      from: place,
      to: place,
      at: { ...place, x: at.x - scene!.column.x, y: at.y - near.line.y },
      dx: 90,
      dy: -58,
    });
    return true;
  }

  function note(side: "l" | "r", at?: { y: number }): boolean {
    const near = at && scene?.m.nearest(blocks, at.y);
    const place =
      selected()?.from ??
      (near && { s: near.block.ids[0]!, o: near.line.start });
    if (!place) return false;
    const now = margins();
    const more: Change[] = [];
    if (!now[side])
      more.push({
        id: MARGINS_ID,
        before: store.items.get(MARGINS_ID),
        after: { k: "margins", ...now, [side]: MARGIN },
      });
    addAndEdit(
      { k: "note", side, color: state.color, text: "", at: place, dy: 0 },
      more,
    );
    return true;
  }

  /** The gap between lines nearest a height: where space would open. */
  function gapAt(y: number): { block: Block; o: number; y: number } | null {
    const near = scene?.m.nearest(blocks, y);
    if (!near) return null;
    const { block, line } = near;
    if (y < line.y + line.h / 2) return { block, o: line.start, y: line.y };
    return { block, o: block.picture ? 1 : line.end, y: line.y + line.h };
  }

  function space(y: number) {
    const gap = gapAt(y);
    if (!gap) return;
    const at = { s: gap.block.ids[0]!, o: gap.o };
    const there = [...store.items].find(
      ([, a]) =>
        a.k === "space" &&
        blockOf(blocks, a.at.s) === gap.block &&
        a.at.o === gap.o,
    );
    state.tool = "select";
    if (there) return edit(there[0]);
    const id = add({
      k: "space",
      color: state.color,
      text: "",
      at,
      lines: SPACE_LINES,
    });
    edit(id);
  }

  function setMargin(side: "l" | "r", width: number) {
    const now = margins();
    const needs = [...store.items.values()].some(
      (a) => a.k === "note" && a.side === side,
    );
    const w = Math.round(
      Math.min(
        Math.max(width, needs ? MIN_MARGIN : 0),
        ANNOTATION_LIMITS.margin,
      ),
    );
    store.change([
      { id: MARGINS_ID, after: { k: "margins", ...now, [side]: w } },
    ]);
  }

  // ---------------------------------------------------------------- touching

  function near(d: Drawn, x: number, y: number, slack: number): boolean {
    if (!d.points)
      return d.boxes.some(
        (b) =>
          x >= b.x - slack &&
          x <= b.x + b.w + slack &&
          y >= b.y - slack &&
          y <= b.y + b.h + slack,
      );
    for (let i = 0; i + 3 < d.points.length; i += 2) {
      const [x0, y0, x1, y1] = d.points.slice(i, i + 4) as [
        number,
        number,
        number,
        number,
      ];
      const len = (x1 - x0) ** 2 + (y1 - y0) ** 2;
      const t = len
        ? Math.min(
            1,
            Math.max(0, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / len),
          )
        : 0;
      if (
        Math.hypot(x - x0 - t * (x1 - x0), y - y0 - t * (y1 - y0)) <=
        slack + 4
      )
        return true;
    }
    return false;
  }

  /** What is at a point: things on top first, marks on the text last. */
  function hit(x: number, y: number): string | null {
    const order = {
      ink: 0,
      callout: 1,
      note: 1,
      space: 2,
      mark: 3,
      margins: 4,
    };
    const found = [...drawn]
      .filter(([id, d]) => store.items.has(id) && near(d, x, y, 3))
      .map(([id]) => id);
    found.sort(
      (a, b) => order[store.items.get(a)!.k] - order[store.items.get(b)!.k],
    );
    return found[0] ?? null;
  }

  /** The same annotation, moved. */
  function moved(a: Annotation, dx: number, dy: number): Annotation {
    if (a.k === "callout") return { ...a, dx: a.dx + dx, dy: a.dy + dy };
    if (a.k === "note") return { ...a, dy: a.dy + dy };
    if (a.k === "ink")
      return { ...a, pts: a.pts.map((v, i) => round(v + (i % 2 ? dy : dx))) };
    return a;
  }

  const round = (n: number) => Math.round(n * 10) / 10;

  /** Fewer points along nearly the same line (Ramer-Douglas-Peucker). */
  function simplify(p: number[], tolerance: number): number[] {
    const keep = new Set([0, p.length / 2 - 1]);
    const todo: [number, number][] = [[0, p.length / 2 - 1]];
    while (todo.length) {
      const [a, b] = todo.pop()!;
      const [ax, ay, bx, by] = [
        p[a * 2]!,
        p[a * 2 + 1]!,
        p[b * 2]!,
        p[b * 2 + 1]!,
      ];
      const len = Math.hypot(bx - ax, by - ay);
      let far = 0;
      let at = -1;
      for (let i = a + 1; i < b; i++) {
        const [x, y] = [p[i * 2]! - ax, p[i * 2 + 1]! - ay];
        const d = len
          ? Math.abs(x * (by - ay) - y * (bx - ax)) / len
          : Math.hypot(x, y);
        if (d > far) [far, at] = [d, i];
      }
      if (far > tolerance) {
        keep.add(at);
        todo.push([a, at], [at, b]);
      }
    }
    return [...keep]
      .sort((a, b) => a - b)
      .flatMap((i) => [p[i * 2]!, p[i * 2 + 1]!]);
  }

  function finishInk(shape: AnnotationShape, raw: number[]) {
    let p = raw;
    if (shape === "pen") {
      if (p.length === 2) p = [p[0]!, p[1]!, p[0]! + 0.5, p[1]!]; // a dot
      let t = 0.6;
      let out = simplify(p, t);
      while (out.length > ANNOTATION_LIMITS.points)
        out = simplify(p, (t *= 1.6));
      p = out;
    } else {
      p = [p[0]!, p[1]!, p[p.length - 2]!, p[p.length - 1]!];
      if (Math.hypot(p[2]! - p[0]!, p[3]! - p[1]!) < 6) return; // a click, not a shape
    }
    if (!scene) return;
    const top = Math.min(...p.filter((_, i) => i % 2));
    // An arrow is about what it points at; anything else about where it starts.
    const place = scene.m.nearest(blocks, shape === "arrow" ? p[3]! : top);
    if (!place) return;
    const { block, line } = place;
    add({
      k: "ink",
      shape,
      color: state.color,
      w: shape === "pen" ? 2.5 : 2,
      at: { s: block.ids[0]!, o: line.start },
      pts: p.map((v, i) => round(v - (i % 2 ? line.y : scene!.column.x))),
    });
  }

  let block = false; // stop the browser from selecting text during this press

  function onPointerDown(e: PointerEvent) {
    block = false;
    if (
      !sheet ||
      !scene ||
      !state.open ||
      !state.visible ||
      state.readOnly ||
      e.button !== 0
    )
      return;
    // Inside the open editor: that's typing.
    if (
      editing &&
      drawn
        .get(editing.id)
        ?.boxes.some((b) => within(b, scene!.m.toSheet(e.clientX, e.clientY)))
    )
      return;
    const start = scene.m.toSheet(e.clientX, e.clientY);
    const el = sheet.el;
    const { tool } = state;
    if (editing) endEdit();

    // Follow the pointer until it is let go.
    const track = (
      move: (x: number, y: number, dx: number, dy: number) => void,
      up: (moved: boolean) => void,
      capture = true,
    ) => {
      if (capture) {
        block = true;
        el.setPointerCapture(e.pointerId);
      }
      let went = false;
      /** Pass each position on, from the first move of 3 pixels. */
      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId || !scene) return;
        // A pen reports more positions than frames: use them all.
        for (const c of ev.getCoalescedEvents?.().length
          ? ev.getCoalescedEvents()
          : [ev]) {
          const { x, y } = scene.m.toSheet(c.clientX, c.clientY);
          if (!went && Math.hypot(x - start.x, y - start.y) < 3) continue;
          went = true;
          move(x, y, x - start.x, y - start.y);
        }
      };
      /** The pointer was let go, or taken away. */
      const done = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId) return;
        stop();
        // Cancelled means the browser took over (scrolling by touch): a tap tool does nothing.
        if (ev.type === "pointerup" || capture) up(went);
      };
      /** Stop following. */
      const stop = () => {
        cancelTrack = null;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", done);
        window.removeEventListener("pointercancel", done);
      };
      cancelTrack?.();
      cancelTrack = stop;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", done);
      window.addEventListener("pointercancel", done);
    };

    if (SHAPES.includes(tool)) {
      const pts = [start.x, start.y];
      const live = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "svg",
      );
      live.setAttribute(
        "style",
        "position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none;z-index:3",
      );
      const path = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      path.setAttribute(
        "style",
        "fill:none;stroke:var(--pq-ink);stroke-width:2.5;stroke-linecap:round;opacity:.6",
      );
      live.append(path);
      el.append(live);
      track(
        (x, y) => {
          pts.push(x, y);
          const shape = tool as AnnotationShape;
          path.setAttribute(
            "d",
            shapePath(shape, shape === "pen" ? pts : [pts[0]!, pts[1]!, x, y]),
          );
        },
        () => {
          live.remove();
          finishInk(tool as AnnotationShape, pts);
        },
      );
      return;
    }
    if (tool === "eraser") {
      const gone: Change[] = [];
      /** Remove what is under the pointer; the whole stroke is one step for undo. */
      const erase = (x: number, y: number) => {
        const id = hit(x, y);
        if (!id) return;
        gone.push({ id, before: store.items.get(id) });
        store.draft(id, undefined);
      };
      erase(start.x, start.y);
      track(erase, () => {
        if (gone.length) store.record(gone);
        schedule();
      });
      return;
    }
    if (tool !== "select") {
      // Let the browser select text; act when the press ends.
      track(
        () => {},
        () => {
          // After the browser has settled the selection.
          setTimeout(() => {
            if (!scene || state.tool !== tool) return;
            if (tool === "highlight" || tool === "underline") mark(tool);
            else if (tool === "callout") callout(start);
            else if (tool === "space") space(start.y);
            else note(tool === "note-l" ? "l" : "r", start);
          });
        },
        tool === "space",
      );
      return;
    }

    // Select: a margin's edge, then a space's lower edge, then whatever is there.
    const width = sheet.el.offsetWidth;
    const side =
      state.marginL && start.x < 9
        ? "l"
        : state.marginR && start.x > width - 9
          ? "r"
          : null;
    if (side) {
      const before = margins()[side];
      const original = store.items.get(MARGINS_ID);
      track(
        (_x, _y, dx) => {
          const w = Math.round(
            Math.min(
              Math.max(before + (side === "l" ? -dx : dx), MIN_MARGIN),
              ANNOTATION_LIMITS.margin,
            ),
          );
          store.draft(MARGINS_ID, { k: "margins", ...margins(), [side]: w });
        },
        (went) => {
          if (went)
            store.record([
              {
                id: MARGINS_ID,
                before: original,
                after: store.items.get(MARGINS_ID),
              },
            ]);
        },
      );
      return;
    }
    const id = hit(start.x, start.y);
    if (!id) {
      if (state.selected) {
        state.selected = null;
        schedule();
      }
      return;
    }
    const original = store.items.get(id)!;
    if (original.k === "mark") {
      // Text can still be selected through a highlight: only a plain click picks it.
      track(
        () => {},
        (went) => {
          if (!went) select(id);
        },
        false,
      );
      return;
    }
    const line = 28.5;
    const box = drawn.get(id)!.boxes[0]!;
    const resize = original.k === "space" && start.y > box.y + box.h - 12;
    track(
      (_x, _y, dx, dy) => {
        if (original.k !== "space")
          store.draft(id, moved(original, round(dx), round(dy)));
        else if (resize) {
          const lines = Math.min(
            Math.max(original.lines + Math.round(dy / line), 1),
            ANNOTATION_LIMITS.spaceLines,
          );
          store.draft(id, { ...original, lines });
        }
      },
      (went) => {
        const now = store.items.get(id);
        if (went && now !== original) {
          store.record([{ id, before: original, after: now }]);
          select(id);
        } else if ("text" in original) edit(id);
        else select(id);
      },
    );
  }
  let cancelTrack: (() => void) | null = null;

  const within = (b: Box, p: { x: number; y: number }) =>
    p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

  const onMouseDown = (e: MouseEvent) => {
    if (block) e.preventDefault();
  };

  function select(id: string | null) {
    state.selected = id;
    const a = id && store.items.get(id);
    if (a && "color" in a) state.color = a.color;
    schedule();
  }

  function onKey(e: KeyboardEvent) {
    if (!state.open || !sheet || state.readOnly) return;
    if (editing) {
      if (e.key === "Escape") {
        e.preventDefault();
        endEdit();
      }
      return;
    }
    // Typing in one of the page's own dialogs.
    if (
      (e.target as HTMLElement | null)?.closest?.(
        "input, textarea, [role=dialog], [role=menu]",
      )
    )
      return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const a = state.selected ? store.items.get(state.selected) : undefined;
    const step = {
      arrowleft: [-5, 0],
      arrowright: [5, 0],
      arrowup: [0, -5],
      arrowdown: [0, 5],
    }[key];
    if (mod && key === "z") {
      if (e.shiftKey) api.redo();
      else api.undo();
    } else if (mod && key === "y") api.redo();
    else if (mod) return;
    else if (key === "escape") api.setTool("select");
    else if ((key === "delete" || key === "backspace") && a) api.remove();
    else if (
      key === "enter" &&
      a &&
      "text" in a &&
      !(e.target as HTMLElement | null)?.closest?.("button, a")
    )
      edit(state.selected!);
    else if (step && a && moved(a, 1, 1) !== a)
      store.change([
        { id: state.selected!, after: moved(a, step[0]!, step[1]!) },
      ]);
    else return;
    e.preventDefault();
  }

  // ---------------------------------------------------------------- the list

  /** In a closed shadow root like the page, since notes may quote it. */
  function drawList() {
    const host = opts.list();
    if (!host) return;
    listRoot ??= host.attachShadow({ mode: "closed" });
    listRoot.replaceChildren();
    if (!state.listed || !scene) return;
    const css = document.createElement("style");
    css.textContent = `
      ol { list-style: none; margin: 0; padding: 0; }
      button { display: grid; gap: 0.1rem; width: 100%; padding: 0.5rem 0.75rem; border: 0; border-bottom: 1px solid var(--pq-line);
        background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
      button:hover { background: var(--pq-wash); }
      button:focus-visible { outline: 2px solid var(--pq-ink); outline-offset: -2px; }
      small { color: var(--pq-steel); }
      span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      p { margin: 0; padding: 0.75rem; color: var(--pq-steel); }`;
    const ol = document.createElement("ol");
    const rows = [...drawn]
      .filter(([id]) => store.items.has(id))
      .sort((a, b) => a[1].boxes[0]!.y - b[1].boxes[0]!.y);
    for (const [id, d] of rows) {
      const a = store.items.get(id)!;
      const kind =
        KINDS[a.k === "mark" ? a.style : a.k === "ink" ? a.shape : a.k]!;
      const at =
        a.k === "mark" || a.k === "callout" ? a.from : "at" in a ? a.at! : null;
      const n = at ? blocks.indexOf(blockOf(blocks, at.s)!) + 1 : 0;
      const b = document.createElement("button");
      b.type = "button";
      const where = document.createElement("small");
      where.textContent = `${kind}, part ${n}`;
      b.append(where);
      if ("text" in a && a.text.trim()) {
        const t = document.createElement("span");
        t.textContent = a.text.trim().slice(0, 120);
        b.append(t);
      }
      b.addEventListener("click", () => {
        if (!sheet) return;
        const top =
          sheet.el.getBoundingClientRect().top + d.boxes[0]!.y * sheet.scale;
        window.scrollTo({
          top: window.scrollY + top - window.innerHeight / 3,
          behavior: "smooth",
        });
        select(id);
      });
      const li = document.createElement("li");
      li.append(b);
      ol.append(li);
    }
    if (!rows.length) {
      const none = document.createElement("p");
      none.textContent = "No annotations yet.";
      listRoot.append(css, none);
    } else listRoot.append(css, ol);
  }

  const onExit = () => {
    keepText();
    store.saveOnExit();
  };

  /** Ask before leaving with changes the server doesn't have. */
  const onLeavePage = (e: BeforeUnloadEvent) => {
    keepText();
    if (!store.unsaved) return;
    store.save();
    e.preventDefault();
  };

  const api = {
    state,
    load: (items: { id: string; rev: number; data: Annotation }[]) =>
      store.load(items),

    /** Start drawing on a freshly rendered sheet. `forPrint`: only the annotations, none of the tools. */
    attach(on: Sheet, at: Block[], forPrint = false) {
      api.detach();
      printing = forPrint;
      sheet = on;
      state.attached = true;
      blocks = at;
      sheet.el.addEventListener("pointerdown", onPointerDown);
      sheet.el.addEventListener("mousedown", onMouseDown);
      document.addEventListener("keydown", onKey);
      window.addEventListener("pagehide", onExit);
      window.addEventListener("beforeunload", onLeavePage);
      layout();
      // Labels are measured: draw again once their font is here.
      document.fonts.load('15px "Shantell Sans"').then(schedule, () => {});
    },

    /** Before the page is blanked: keep what is being typed, save, and let go of the page. */
    detach() {
      if (editing) endEdit();
      cancelTrack?.();
      cancelTrack = null;
      cancelAnimationFrame(frame);
      frame = 0;
      sheet?.el.removeEventListener("pointerdown", onPointerDown);
      sheet?.el.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("pagehide", onExit);
      window.removeEventListener("beforeunload", onLeavePage);
      sheet = null;
      state.attached = false;
      scene = null;
      blocks = [];
      drawn = new Map();
      listRoot?.replaceChildren();
      store.save();
    },

    /** The view ended. See AnnotationStore.finish. */
    finish() {
      api.detach();
      return store.finish();
    },

    toggleOpen() {
      if (editing) endEdit();
      state.open = !state.open;
      state.tool = "select";
      state.selected = null;
      if (!state.open) state.listed = false;
      schedule();
    },
    toggleList() {
      state.listed = !state.listed;
      nextFrame(drawList);
    },
    setVisible(on: boolean) {
      if (editing) endEdit();
      state.visible = on;
      schedule();
    },

    /** Pick a tool. With text selected, a text tool acts on it at once. */
    setTool(tool: Tool) {
      if (editing) endEdit();
      state.selected = null;
      const done =
        tool === "highlight" || tool === "underline"
          ? mark(tool)
          : tool === "callout"
            ? callout()
            : tool === "note-l" || tool === "note-r"
              ? note(tool === "note-l" ? "l" : "r")
              : false;
      // Highlighting goes on until another tool is picked; the rest are for one use.
      if (!done || tool === "highlight" || tool === "underline")
        state.tool = tool;
      schedule();
    },
    /** The color for what comes next, and for what is selected. */
    setColor(color: AnnotationColor) {
      if (!ANNOTATION_COLORS.includes(color)) return;
      keepText();
      state.color = color;
      const a = state.selected ? store.items.get(state.selected) : undefined;
      if (!a || !("color" in a) || a.color === color) return;
      // While typing it is part of the same step.
      if (editing) store.draft(state.selected!, { ...a, color });
      else store.change([{ id: state.selected!, after: { ...a, color } }]);
    },
    toggleMargin(side: "l" | "r") {
      if (editing) endEdit();
      setMargin(side, margins()[side] ? 0 : MARGIN);
    },
    remove() {
      const id = state.selected;
      if (editing) endEdit();
      state.selected = null;
      if (id && store.items.has(id)) store.change([{ id }]);
      else schedule();
    },
    undo() {
      if (editing) endEdit();
      state.selected = null;
      store.undo();
    },
    redo() {
      if (editing) endEdit();
      state.selected = null;
      store.redo();
    },
    /** Delete them all, here and on the server. Throws if the server didn't. */
    async deleteAll(contentId: string) {
      if (editing) endEdit();
      // A save still under way would make the layer again after the deletion.
      await store.save();
      const res = await fetch(`/api/annotations/${contentId}`, {
        method: "DELETE",
      });
      if (!res.ok)
        throw new Error(
          (await res.json().catch(() => ({}))).statusMessage ??
            `HTTP ${res.status}`,
        );
      state.selected = null;
      store.reset();
    },
  };

  const nextFrame = (fn: () => void) => requestAnimationFrame(fn);
  return api;
}

export type Annotator = ReturnType<typeof createAnnotator>;
