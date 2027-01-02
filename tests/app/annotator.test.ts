/** The annotation tools on the viewer's sheet (utils/annotations/annotator.ts). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import {
  createAnnotator,
  type TextSelection,
} from "../../server/app/utils/annotations/annotator";
import type { Block } from "../../server/app/utils/annotations/anchors";
import type { Sheet } from "../../server/app/utils/annotations/sheet";
import type { Annotation } from "../../server/shared/annotations";
import { fakeServer } from "./setup";

const rect = (x: number, y: number, w: number, h: number) =>
  ({
    left: x,
    top: y,
    width: w,
    height: h,
    right: x + w,
    bottom: y + h,
  }) as DOMRect;
const realAttach = Element.prototype.attachShadow;
const PER_LINE = 10,
  CHAR = 10,
  LINE = 20;

/** Paragraphs of 10-letter lines, each character 10 x 20 px, one under another from the top. */
function paragraphs(...texts: string[]) {
  const body = document.body.appendChild(document.createElement("div"));
  let top = 0;
  const blocks: Block[] = texts.map((text, index) => {
    const el = body.appendChild(document.createElement("p"));
    el.textContent = text;
    const block = { ids: [`s${index}`], el, picture: false, index };
    el.getBoundingClientRect = () =>
      rect(0, top, PER_LINE * CHAR, Math.ceil(text.length / PER_LINE) * LINE);
    top += Math.ceil(text.length / PER_LINE) * LINE;
    (block as any).top = el.getBoundingClientRect().top;
    return block;
  });
  vi.spyOn(document, "createRange").mockImplementation(() => {
    let node: Text,
      a = 0,
      b = 0;
    return {
      setStart: (n: Text, o: number) => {
        node = n;
        a = o;
      },
      setEnd: (_n: Text, o: number) => {
        b = o;
      },
      insertNode: (el: Node) => {
        const after = node.splitText(a);
        node.parentNode!.insertBefore(el, after);
      },
      selectNodeContents: (n: Text) => {
        node = n;
        a = 0;
        b = n.data.length;
      },
      getClientRects: () => {
        const owner = blocks.find((x) => x.el.contains(node))!;
        let before = 0;
        for (const child of owner.el.childNodes) {
          if (child === node) break;
          if (child.nodeType === 3) before += (child as Text).data.length;
        }
        return Array.from({ length: b - a }, (_, i) => before + a + i).map(
          (i) =>
            rect(
              (i % PER_LINE) * CHAR,
              (owner as any).top + Math.floor(i / PER_LINE) * LINE,
              CHAR,
              LINE,
            ),
        );
      },
    } as never;
  });
  return { body, blocks };
}

/** A stand-in sheet: the element and body the annotator draws on, without a real browser layout. */
function fakeSheet(
  body: HTMLElement,
): Sheet & { setMargins: ReturnType<typeof vi.fn> } {
  const el = document.createElement("div");
  el.getBoundingClientRect = () => rect(0, 0, 0, 0);
  Object.defineProperty(el, "offsetWidth", { get: () => 400 });
  el.setPointerCapture = vi.fn();
  return {
    el,
    body,
    scale: 1,
    setMargins: vi.fn(),
    fit: vi.fn(),
    destroy: vi.fn(),
  };
}

let roots: ShadowRoot[] = [];
let selection: TextSelection | null = null;
const clearSelection = vi.fn(() => {
  selection = null;
});

beforeEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  roots = [];
  selection = null;
  clearSelection.mockClear();
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init,
  ) {
    const root = realAttach.call(this, init);
    roots.push(root);
    return root;
  });
  vi.stubGlobal(
    "CSSStyleSheet",
    class {
      replaceSync() {}
    },
  );
  Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", {
    configurable: true,
    set() {},
    get: () => [],
  });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load: () => Promise.resolve([]) },
  });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("requestAnimationFrame", (fn: (t: number) => void) => {
    const id = Math.random();
    queueMicrotask(() => fn(0));
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

function makeAnnotator(blocks?: Block[]) {
  const { body, blocks: made } = paragraphs("a".repeat(25), "b".repeat(5));
  const sheet = fakeSheet(body);
  const list = document.body.appendChild(document.createElement("div"));
  const beforeMeasure = vi.fn();
  const api = createAnnotator({
    leaseId: () => "lease-1",
    selection: () => selection,
    clearSelection,
    list: () => list,
    readOnly: false,
    beforeMeasure,
  });
  return { api, sheet, list, blocks: blocks ?? made, beforeMeasure, body };
}

const pointer = (type: string, x: number, y: number, extra: object = {}) => {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as any;
  Object.assign(ev, {
    clientX: x,
    clientY: y,
    button: 0,
    pointerId: 1,
    ...extra,
  });
  return ev;
};
const key = (k: string, extra: object = {}) =>
  new KeyboardEvent("keydown", {
    key: k,
    bubbles: true,
    cancelable: true,
    ...extra,
  });

describe("the annotator's state and tools", () => {
  it("opens, picks tools and colors, shows the list, resizes margins, hides and detaches", async () => {
    fakeServer({
      "POST /api/annotations": { revs: {}, keptUntil: "2999-01-01" },
    });
    const { api, sheet, list, blocks, beforeMeasure } = makeAnnotator();
    expect(api.state).toMatchObject({
      attached: false,
      open: false,
      tool: "select",
      color: "amber",
      count: 0,
    });

    api.attach(sheet, blocks, false);
    expect(api.state.attached).toBe(true);
    expect(beforeMeasure).toHaveBeenCalled();

    api.toggleOpen();
    expect(api.state.open).toBe(true);
    api.setTool("highlight");
    expect(api.state.tool).toBe("highlight");
    api.setTool("pen");
    expect(api.state.tool).toBe("pen");
    await flushPromises();
    expect(sheet.el.classList.contains("drawing")).toBe(true);
    api.setColor("red");
    expect(api.state.color).toBe("red");
    api.setColor("not-a-color" as never);
    expect(api.state.color).toBe("red");

    api.toggleMargin("l");
    await flushPromises();
    expect(api.state.marginL).toBe(240);
    expect(sheet.setMargins).toHaveBeenCalledWith(240, 0);
    api.toggleMargin("l");
    await flushPromises();
    expect(api.state.marginL).toBe(0);

    api.toggleList();
    await flushPromises();
    expect(api.state.listed).toBe(true);
    expect(
      roots.some((r) => r.textContent?.includes("No annotations yet.")),
    ).toBe(true);
    api.toggleList();
    expect(api.state.listed).toBe(false);

    api.setVisible(false);
    await flushPromises();
    expect(api.state.visible).toBe(false);
    expect(api.state.marginL).toBe(0);
    api.setVisible(true);

    api.setTool("select");
    api.setTool("note-r");
    expect(api.state.tool).toBe("note-r");
    api.toggleOpen();
    expect([api.state.open, api.state.tool]).toEqual([false, "select"]);

    api.detach();
    expect(api.state.attached).toBe(false);
    expect(await api.finish()).toBe("2999-01-01");
    expect(list).toBeTruthy();
  });

  it("marks a selected range, opens a callout to type in, and undoes and redoes", async () => {
    fakeServer({
      "POST /api/annotations": { revs: {}, keptUntil: "2999-01-01" },
    });
    const { api, sheet, blocks } = makeAnnotator();
    api.attach(sheet, blocks, false);
    api.toggleOpen();

    selection = { startIndex: 0, endIndex: 0, startOffset: 0, endOffset: 3 };
    api.setTool("underline");
    await flushPromises();
    expect(clearSelection).toHaveBeenCalled();
    expect(api.state.count).toBe(1);
    expect(api.state.tool).toBe("underline");

    api.undo();
    await flushPromises();
    expect(api.state.count).toBe(0);
    expect(api.state.canRedo).toBe(true);
    api.redo();
    await flushPromises();
    expect(api.state.count).toBe(1);

    selection = { startIndex: 0, endIndex: 1, startOffset: 2, endOffset: 3 };
    api.setTool("callout");
    await flushPromises();
    expect(api.state.tool).toBe("select");
    expect(api.state.selected).not.toBeNull();
    const area = roots.flatMap((r) => [
      ...r.querySelectorAll("textarea"),
    ])[0] as HTMLTextAreaElement;
    expect(area).toBeTruthy();
    area.value = "Note";
    area.dispatchEvent(new Event("input"));
    document.dispatchEvent(key("Escape"));
    await flushPromises();
    expect(api.state.count).toBe(2);
    expect(api.state.selected).toBeNull();
    expect(roots.some((r) => r.textContent?.includes("Note"))).toBe(true);
    await api.finish();
  });

  it("makes a margin note at a point, inserts space, draws a pen stroke and erases it", async () => {
    fakeServer({
      "POST /api/annotations": { revs: {}, keptUntil: "2999-01-01" },
    });
    const { api, sheet, blocks } = makeAnnotator();
    api.attach(sheet, blocks, false);
    api.toggleOpen();
    const el = sheet.el;

    // A margin note placed at a height in the text.
    api.setTool("note-l");
    el.dispatchEvent(pointer("pointerdown", 5, 10));
    window.dispatchEvent(pointer("pointerup", 5, 10));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();
    expect(api.state.marginL).toBe(240);
    expect(api.state.count).toBe(1);
    let area = roots.flatMap((r) => [
      ...r.querySelectorAll("textarea"),
    ])[0] as HTMLTextAreaElement;
    area.value = "Margin";
    area.dispatchEvent(new Event("input"));
    document.dispatchEvent(key("Escape"));
    await flushPromises();
    expect(api.state.count).toBe(1);
    expect(roots.some((r) => r.textContent?.includes("Margin"))).toBe(true);

    // Space opened at a line gap.
    api.setTool("space");
    el.dispatchEvent(pointer("pointerdown", 5, 30));
    window.dispatchEvent(pointer("pointerup", 5, 30));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();
    expect(api.state.count).toBe(2);
    area = roots.flatMap((r) => [
      ...r.querySelectorAll("textarea"),
    ])[0] as HTMLTextAreaElement;
    document.dispatchEvent(key("Escape"));
    await flushPromises();
    expect(api.state.count).toBe(2);

    // A pen stroke keeps its points, simplified.
    api.setTool("pen");
    el.dispatchEvent(pointer("pointerdown", 0, 2));
    window.dispatchEvent(pointer("pointermove", 20, 8));
    window.dispatchEvent(pointer("pointermove", 40, 14));
    window.dispatchEvent(pointer("pointerup", 40, 14));
    await flushPromises();
    expect(api.state.count).toBe(3);

    // Erasing where the stroke is removes it in one step.
    api.setTool("eraser");
    el.dispatchEvent(pointer("pointerdown", 20, 8));
    window.dispatchEvent(pointer("pointerup", 20, 8));
    await flushPromises();
    expect(api.state.count).toBe(2);
    api.undo();
    await flushPromises();
    expect(api.state.count).toBe(3);
    await api.finish();
  });

  it("selects from the list, moves and deletes with the keyboard, and types with Enter", async () => {
    fakeServer({
      "POST /api/annotations": { revs: {}, keptUntil: "2999-01-01" },
    });
    const { api, sheet, blocks } = makeAnnotator();
    const callout: Annotation = {
      k: "callout",
      color: "amber",
      text: "hi",
      from: { s: "s0", o: 1 },
      to: { s: "s0", o: 2 },
      dx: 100,
      dy: -50,
    };
    api.load([{ id: "c1", rev: 1, data: callout }]);
    api.attach(sheet, blocks, false);
    api.toggleOpen();
    expect(api.state.count).toBe(1);
    const againClick = () => {
      const root = roots.find((r) => r.querySelector("button"))!;
      (root.querySelector("button") as HTMLButtonElement).click();
    };

    api.toggleList();
    await flushPromises();
    const listRoot = roots.find((r) => r.querySelector("ol"))!;
    const button = listRoot.querySelector("button") as HTMLButtonElement;
    expect(button.textContent).toContain("Callout");
    expect(button.textContent).toContain("hi");
    button.click();
    expect(api.state.selected).toBe("c1");

    // Arrow keys move a selected callout.
    document.dispatchEvent(key("ArrowRight"));
    await flushPromises();
    document.dispatchEvent(key("ArrowDown"));
    await flushPromises();
    expect(api.state.count).toBe(1);

    // Enter opens the editor on it; Escape closes it.
    document.dispatchEvent(key("Enter"));
    await flushPromises();
    expect(roots.some((r) => r.querySelector("textarea"))).toBe(true);
    document.dispatchEvent(key("Escape"));
    await flushPromises();

    // Select it again from the list, and delete: keys typed into a form control leave it alone.
    againClick();
    const input = document.createElement("input");
    document.body.append(input);
    input.dispatchEvent(key("Delete"));
    await flushPromises();
    expect(api.state.count).toBe(1);
    document.dispatchEvent(key("Delete"));
    await flushPromises();
    expect(api.state.count).toBe(0);

    // Undo, redo with both shortcuts.
    document.dispatchEvent(key("z", { ctrlKey: true }));
    await flushPromises();
    expect(api.state.count).toBe(1);
    document.dispatchEvent(key("y", { ctrlKey: true }));
    await flushPromises();
    expect(api.state.count).toBe(0);
    document.dispatchEvent(key("z", { ctrlKey: true }));
    await flushPromises();
    document.dispatchEvent(key("z", { ctrlKey: true, shiftKey: true }));
    await flushPromises();
    expect(api.state.count).toBe(0);

    // Escape picks the select tool; delete removes a selected annotation.
    api.setTool("pen");
    document.dispatchEvent(key("Escape"));
    expect(api.state.tool).toBe("select");
    api.undo();
    await flushPromises();
    againClick();
    document.dispatchEvent(key("Delete"));
    await flushPromises();
    expect(api.state.count).toBe(0);
    await api.finish();
  });

  it("deletes the whole layer through the server, and reports a refusal", async () => {
    const calls = fakeServer({
      "POST /api/annotations": { revs: {}, keptUntil: "2999-01-01" },
      "DELETE /api/annotations/content-1": {},
    });
    const { api, sheet, blocks } = makeAnnotator();
    api.attach(sheet, blocks, false);
    await api.deleteAll("content-1");
    expect(
      calls.some(
        (c) => c.method === "DELETE" && c.url === "/api/annotations/content-1",
      ),
    ).toBe(true);

    fakeServer({
      "POST /api/annotations": { revs: {}, keptUntil: "2999-01-01" },
      "DELETE /api/annotations/content-1": () =>
        new Response('{"statusMessage":"gone"}', { status: 404 }),
    });
    await expect(api.deleteAll("content-1")).rejects.toThrow("gone");
    await api.finish();
  });

  it("shows read-only annotations without the tools, and prints them too", async () => {
    fakeServer({
      "POST /api/annotations": { revs: {}, keptUntil: "2999-01-01" },
    });
    const { body } = paragraphs("a".repeat(25));
    const sheet = fakeSheet(body);
    const api = createAnnotator({
      leaseId: () => "L",
      selection: () => null,
      clearSelection,
      list: () => null,
      readOnly: true,
    });
    api.load([
      {
        id: "n",
        rev: 1,
        data: {
          k: "note",
          side: "r",
          color: "blue",
          text: "read me",
          at: { s: "s0", o: 0 },
          dy: 0,
        },
      },
    ]);
    api.attach(
      sheet,
      [
        {
          ids: ["s0"],
          el: body.firstElementChild as HTMLElement,
          picture: false,
          index: 0,
        },
      ],
      true,
    );
    expect(api.state.readOnly).toBe(true);
    expect(roots.some((r) => r.textContent?.includes("read me"))).toBe(true);
    // No tools in a print or when read-only: no drag handles.
    expect(roots.some((r) => r.querySelector(".movable"))).toBe(false);
    await api.finish();
  });
});
