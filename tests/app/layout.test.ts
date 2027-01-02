/**
 * The viewer's layout and drawing code. happy-dom lays nothing out, so each test says where things
 * are: what is checked is what the code works out from those places. Real layout is in e2e/.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearSpaces,
  insertSpaces,
  Measure,
  textLength,
  type Block,
} from "../../server/app/utils/annotations/anchors";
import {
  arrowPath,
  blockOf,
  penPath,
  Renderer,
  shapePath,
  textRange,
  type Scene,
} from "../../server/app/utils/annotations/render";
import { buildSheet } from "../../server/app/utils/annotations/sheet";
import { paginate } from "../../server/app/utils/paginate";
import { pageGeometry, PAGE_GAP } from "../../server/shared/page";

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

/** Paragraphs of 10-letter lines, each character 10 x 20 px, one paragraph under another from `top`. */
function paragraphs(...texts: string[]) {
  const body = document.body.appendChild(document.createElement("div"));
  let top = 0;
  const blocks: (Block & { top: number })[] = texts.map((text, index) => {
    const el = body.appendChild(document.createElement("p"));
    el.textContent = text;
    const block = { ids: [`s${index}`], el, picture: false, index, top };
    el.getBoundingClientRect = () =>
      rect(
        0,
        block.top,
        PER_LINE * CHAR,
        Math.ceil(text.length / PER_LINE) * LINE,
      );
    top += Math.ceil(text.length / PER_LINE) * LINE;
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
              owner.top + Math.floor(i / PER_LINE) * LINE,
              CHAR,
              LINE,
            ),
        );
      },
    } as never;
  });
  return { body, blocks };
}
beforeEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("measuring text", () => {
  const sheet = () => {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => rect(0, 0, 0, 0);
    return el;
  };

  it("splits a paragraph into its lines, and finds the line at an offset or a height", () => {
    const { blocks } = paragraphs("a".repeat(25), "b".repeat(5));
    const m = new Measure(sheet(), () => 1);
    expect(m.lines(blocks[0]!).map((l) => [l.start, l.end, l.y])).toEqual([
      [0, 10, 0],
      [10, 20, 20],
      [20, 25, 40],
    ]);
    expect(m.lineAt(blocks[0]!, 12).y).toBe(20);
    expect(m.lineAt(blocks[0]!, 99).y).toBe(40);
    expect(m.nearest(blocks, 63)).toMatchObject({
      block: blocks[1],
      line: { y: 60 },
    });
    expect(m.rects(blocks[0]!.el, 8, 12)).toEqual([
      { x: 80, y: 0, w: 20, h: 20 },
      { x: 0, y: 20, w: 20, h: 20 },
    ]);
  });

  it("takes a scaled sheet back to its own size, and a picture or an empty block as one line", () => {
    const { blocks } = paragraphs("", "x");
    const scaled = new Measure(sheet(), () => 2);
    expect(scaled.toSheet(40, 20)).toEqual({ x: 20, y: 10 });
    expect(scaled.lines(blocks[0]!)).toMatchObject([{ start: 0, end: 0 }]);
    const picture = { ...blocks[1]!, picture: true };
    expect(scaled.lines({ ...picture, el: picture.el })).toMatchObject([
      { start: 0, end: 0, w: 50 },
    ]);
  });

  it("opens space in the text without adding a character, and takes it away again", () => {
    const { body, blocks } = paragraphs("abcdefghij", "klm");
    const made = insertSpaces(blocks, [
      { id: "1", s: "s0", o: 4, lines: 2 },
      { id: "2", s: "s0", o: 99, lines: 1 },
    ]);
    expect(made.size).toBe(2);
    expect(textLength(blocks[0]!.el)).toBe(10);
    expect(blocks[0]!.el.lastChild).toBe(made.get("2"));
    const picture = { ...blocks[1]!, picture: true };
    const around = insertSpaces(
      [picture],
      [
        { id: "a", s: "s1", o: 0, lines: 1 },
        { id: "b", s: "s1", o: 1, lines: 1 },
      ],
    );
    expect([picture.el.firstChild, picture.el.lastChild]).toEqual([
      around.get("a"),
      around.get("b"),
    ]);
    clearSpaces(body);
    expect(body.querySelector(".ann-space")).toBeNull();
    expect(blocks[0]!.el.childNodes).toHaveLength(1);
  });
});

describe("drawing annotations", () => {
  function scene(more: Partial<Scene> = {}) {
    const { blocks } = paragraphs("a".repeat(25), "b".repeat(5));
    const sheetEl = document.createElement("div");
    sheetEl.getBoundingClientRect = () => rect(0, 0, 0, 0);
    const roots: ShadowRoot[] = [];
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
    const full: Scene = {
      blocks,
      m: new Measure(sheetEl, () => 1),
      column: { x: 0, y: 0, w: 100, h: 80 },
      width: 400,
      margins: { l: 150, r: 150 },
      spaces: new Map(),
      tools: true,
      selected: null,
      editing: null,
      onInput: vi.fn(),
      onLeave: vi.fn(),
      ...more,
    };
    const all = (sel: string) =>
      roots.flatMap((r) => [...r.querySelectorAll(sel)]) as HTMLElement[];
    return { blocks, full, all, renderer: new Renderer(full) };
  }
  const from = { s: "s0", o: 2 },
    to = { s: "s1", o: 3 };

  it("covers a range across paragraphs, and nothing for a block that isn't shown", () => {
    const { full } = scene();
    expect(
      textRange(full, from, to).map((p) => [p.block.index, p.boxes.length]),
    ).toEqual([
      [0, 3],
      [1, 1],
    ]);
    expect(textRange(full, from, { s: "gone", o: 0 })).toEqual([]);
    expect(blockOf(full.blocks, "s1")?.index).toBe(1);
  });

  it("draws each kind, keeping where it drew for selecting it", () => {
    const space = document.createElement("span");
    space.getBoundingClientRect = () => rect(0, 100, 100, 40);
    const { renderer, all } = scene({
      spaces: new Map([["gap", space]]),
      selected: "mark",
    });
    renderer.draw([
      ["mark", { k: "mark", style: "highlight", color: "amber", from, to }],
      ["line", { k: "mark", style: "underline", color: "blue", from, to }],
      [
        "call",
        { k: "callout", color: "red", text: "look", from, to, dx: 120, dy: 80 },
      ],
      [
        "point",
        {
          k: "callout",
          color: "red",
          text: "here",
          from,
          to,
          at: { s: "s0", o: 12, x: 30, y: 5 },
          dx: 0,
          dy: 60,
        },
      ],
      [
        "pen",
        {
          k: "ink",
          shape: "box",
          color: "green",
          w: 2,
          at: { s: "s0", o: 0 },
          pts: [0, 0, 20, 10],
        },
      ],
      [
        "ring",
        {
          k: "ink",
          shape: "circle",
          color: "green",
          w: 2,
          at: { s: "s0", o: 0 },
          pts: [0, 0, 20, 10],
        },
      ],
      [
        "gap",
        {
          k: "space",
          color: "mono",
          text: "more",
          at: { s: "s0", o: 4 },
          lines: 2,
        },
      ],
      [
        "n1",
        {
          k: "note",
          side: "l",
          color: "purple",
          text: "first",
          at: { s: "s0", o: 0 },
          dy: 0,
        },
      ],
      [
        "n2",
        {
          k: "note",
          side: "l",
          color: "purple",
          text: "second",
          at: { s: "s0", o: 0 },
          dy: 0,
        },
      ],
      [
        "n3",
        {
          k: "note",
          side: "r",
          color: "purple",
          text: "right",
          at: { s: "s1", o: 0 },
          dy: 0,
        },
      ],
      [
        "lost",
        {
          k: "note",
          side: "r",
          color: "purple",
          text: "lost",
          at: { s: "gone", o: 0 },
          dy: 0,
        },
      ],
      ["margins", { k: "margins", l: 100, r: 100 }],
    ]);
    expect([...renderer.drawn.keys()].sort()).toEqual([
      "call",
      "gap",
      "line",
      "mark",
      "n1",
      "n2",
      "n3",
      "pen",
      "point",
      "ring",
    ]);
    expect(renderer.drawn.get("pen")!.points).toHaveLength(10);
    expect(renderer.drawn.get("gap")!.boxes[0]).toEqual({
      x: 0,
      y: 100,
      w: 100,
      h: 40,
    });
    // Notes in one margin never overlap.
    const [a, b] = [
      renderer.drawn.get("n1")!.boxes[0]!,
      renderer.drawn.get("n2")!.boxes[0]!,
    ];
    expect(b.y).toBeGreaterThanOrEqual(a.y + a.h + 8);
    expect(renderer.drawn.get("n3")!.boxes[0]!.x).toBe(400 - 150 + 14);
    expect(all(".grip")).toHaveLength(1);
    expect(all(".ring").length).toBeGreaterThan(0);
  });

  it("edits one label in a text area, and only reads with the tools off", () => {
    const onInput = vi.fn(),
      onLeave = vi.fn();
    const { renderer, full, all } = scene({
      editing: { id: "n", text: "typing" },
      onInput,
      onLeave,
    });
    renderer.draw([
      [
        "n",
        { k: "note", side: "l", color: "amber", text: "old", at: from, dy: 0 },
      ],
    ]);
    expect(renderer.area!.value).toBe("typing");
    renderer.area!.dispatchEvent(new Event("input"));
    renderer.area!.dispatchEvent(new Event("blur"));
    expect(onInput).toHaveBeenCalledWith(renderer.area);
    expect(onLeave).toHaveBeenCalled();
    expect(all(".movable")).toHaveLength(1);
    Renderer.clear(full.blocks[0]!.el.parentElement!);
    expect(document.querySelector(".ann-host")).toBeNull();

    const reading = scene({ tools: false });
    reading.renderer.draw([
      [
        "n",
        { k: "note", side: "l", color: "amber", text: "kept", at: from, dy: 0 },
      ],
    ]);
    expect(reading.all(".movable")).toHaveLength(0);
    expect(reading.all(".note")[0]!.textContent).toBe("kept");
  });

  it("shapes pen strokes, arrows, boxes and circles", () => {
    expect(penPath([0, 0, 1, 2])).toBe("M0 0 L1 2");
    expect(penPath([0, 0, 2, 2, 4, 0])).toBe("M0 0 Q2 2 3 1 L4 0");
    expect(arrowPath(0, 0, 100, 0)).toContain("Q50 12 100 0");
    expect(shapePath("box", [10, 10, 0, 0])).toMatch(/^M-1 1 L11 -1/);
    expect(shapePath("circle", [0, 0, 20, 10])).toContain("A10 5");
    expect(shapePath("arrow", [0, 0, 1, 1])).toBe(arrowPath(0, 0, 1, 1));
    expect(shapePath("pen", [0, 0, 1, 1])).toBe(penPath([0, 0, 1, 1]));
  });
});

describe("the sheet", () => {
  it("shrinks to fit a narrow window, and shows only the margins it is given", () => {
    const watched = vi.fn(),
      stopped = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = watched;
        disconnect = stopped;
      },
    );
    const host = document.body.appendChild(document.createElement("div"));
    let room = 400;
    Object.defineProperty(host, "clientWidth", { get: () => room });
    const root = host.attachShadow({ mode: "open" });
    const sheet = buildSheet(
      host,
      root,
      document.createElement("div"),
      document.createElement("div"),
      { shrink: true },
    );
    Object.defineProperty(sheet.el, "offsetWidth", { get: () => 800 });
    Object.defineProperty(sheet.el, "offsetHeight", { get: () => 1000 });
    sheet.fit();
    expect(sheet.scale).toBe(0.5);
    expect((sheet.el.parentElement as HTMLElement).style.height).toBe("500px");
    room = 900;
    sheet.setMargins(120, 0);
    expect(sheet.scale).toBe(1);
    const [left, right] = root.querySelectorAll<HTMLElement>(".margin");
    expect([left!.hidden, right!.hidden]).toEqual([false, true]);
    sheet.destroy();
    expect(stopped).toHaveBeenCalled();
  });
});

describe("pages", () => {
  const g = pageGeometry({ size: "a4", landscape: false, margin: "normal" });
  const step = g.contentHeight + 2 * g.margin + PAGE_GAP;
  /** A child of the flow that says it is at `top` and `height` px tall. */
  function at(top: number, height: number, html = "<p></p>") {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    const el = holder.firstElementChild as HTMLElement;
    Object.defineProperty(el, "offsetTop", { get: () => top });
    Object.defineProperty(el, "offsetHeight", { get: () => height });
    return el;
  }
  function flowOf(...children: HTMLElement[]) {
    const flow = document.createElement("div");
    const pages = document.createElement("div");
    flow.append(pages, ...children);
    return { flow, pages };
  }
  const text = { header: "Head", footer: "Foot" };

  it("makes as many pages as the content reaches, with header, footer and numbers", () => {
    const one = flowOf(at(g.margin, 100));
    expect(paginate(one.flow, one.pages, g, text)).toBe(1);
    expect(one.pages.textContent).toContain("Head");
    expect(one.flow.style.width).toBe(`${g.width}px`);
    const three = flowOf(at(g.margin, 100), at(g.margin + 2 * step, 100));
    expect(paginate(three.flow, three.pages, g, text, "PAGE")).toBe(3);
    expect(three.pages.querySelectorAll(".pg-gap")).toHaveLength(2);
    expect(
      [...three.pages.querySelectorAll("small")].map((s) => s.textContent),
    ).toEqual(["1 / 3", "2 / 3", "3 / 3"]);
    expect(paginate(three.flow, three.pages, g, text, "PAGE")).toBe(3); // drawn once, kept
  });

  it("pushes what follows a page break onto the next page", () => {
    const brk = at(g.margin + 100, 0, '<div data-page-break=""></div>');
    const { flow, pages } = flowOf(
      at(g.margin, 100),
      brk,
      at(g.margin + step, 50),
    );
    expect(paginate(flow, pages, g, text)).toBe(2);
    expect(brk.style.height).toBe(`${step - 100}px`);
  });

  it("keeps a document with something taller than a page as one page, its notes at the end", () => {
    const table = at(
      g.margin,
      g.contentHeight + 1,
      '<div class="table"><sup data-footnote="note"></sup></div>',
    );
    const { flow, pages } = flowOf(table);
    expect(paginate(flow, pages, g, text)).toBe(1);
    expect(pages.querySelector(".pg-notes")!.textContent).toBe("note");
  });

  it("puts each footnote at the foot of its page, numbered through", () => {
    const note = (top: number, what: string) =>
      at(top, 30, `<p><sup data-footnote="${what}"></sup></p>`);
    const first = note(g.margin, "one"),
      second = note(g.margin + step, "two");
    for (const p of [first, second]) {
      const mark = p.firstElementChild as HTMLElement;
      Object.defineProperty(mark, "offsetTop", { get: () => 0 });
      Object.defineProperty(mark, "offsetParent", { get: () => p });
    }
    const { flow, pages } = flowOf(first, second);
    Object.defineProperty(first, "offsetParent", { get: () => flow });
    Object.defineProperty(second, "offsetParent", { get: () => flow });
    expect(paginate(flow, pages, g, text)).toBe(2);
    expect(
      [...pages.querySelectorAll<HTMLElement>(".pg-notes p")].map((p) => [
        p.dataset.number,
        p.textContent,
      ]),
    ).toEqual([
      ["1", "one"],
      ["2", "two"],
    ]);
  });

  it("numbers the lines, from where asked and every so many, again on each page", () => {
    const { flow, pages } = flowOf(at(g.margin, 100), at(g.margin + step, 100));
    flow.children[1]!.textContent = "x";
    flow.children[2]!.textContent = "y";
    Object.defineProperty(flow, "offsetWidth", { get: () => 100 });
    flow.getBoundingClientRect = () => rect(0, 0, 100, 0);
    const tops = new Map([
      ["x", [g.margin, g.margin + 20, g.margin + 40]],
      ["y", [g.margin + step]],
    ]);
    vi.spyOn(document, "createRange").mockImplementation(() => {
      let text = "";
      return {
        selectNodeContents: (n: Node) => {
          text = n.textContent!;
        },
        getClientRects: () => tops.get(text)!.map((t) => rect(0, t, 10, 18)),
      } as never;
    });
    const numbers = (lines: object) => {
      paginate(
        flow,
        pages,
        { ...g, lines: lines as never },
        { header: "", footer: "" },
      );
      return [...pages.querySelectorAll(".pg-numbers > div")].map(
        (d) => d.textContent,
      );
    };
    expect(
      numbers({ start: 5, countBy: 1, distance: 0, restart: "continuous" }),
    ).toEqual(["5", "6", "7", "8"]);
    expect(
      numbers({ start: 1, countBy: 2, distance: 1, restart: "page" }),
    ).toEqual(["1", "3", "1"]);
    expect(pages.querySelectorAll(".pg-numbers")).toHaveLength(1);
  });
});
