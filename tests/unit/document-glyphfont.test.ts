/**
 * @module tests/unit/document-glyphfont.test
 * Phase 1 unit tests: document.ts text path (allowlist, marks, limits) and
 * glyphfont.ts scramble core. Image/segmentation stays integration
 * (p8-documents, word/ppt-pictures) - it needs sharp + the full pipeline.
 * Integration: P8-40..47 (documents), P4-17 (session font map).
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/server/db/index.ts", () => ({ db: {} }));
vi.mock("../../server/server/utils/metrics.ts", () => ({
  metrics: () => ({ auditEvents: { inc: () => {} } }),
  timed: (_op: string, fn: () => unknown) => fn(),
}));

const { segmentDocument, mergeMarks, DocumentError, DOC_LIMITS } =
  await import("../../server/server/utils/document.ts");
const { seededPermutation, scrambleText } =
  await import("../../server/server/utils/glyphfont.ts");

/**
 * Segments a document.
 * Called by: the "document allowlist (text path)" tests.
 */
const texts = (html: string) => segmentDocument(html);

describe("document allowlist (text path)", () => {
  it("doesn't mark a whole code block as inline code", async () => {
    const [block] = (await texts(
      "<pre><code>let a = 1;</code></pre>",
    )) as any[];
    expect(block.text).toEqual({ b: "code", t: "let a = 1;", m: [] });
  });

  it("keeps a list item's type when its text is wrapped in a paragraph (Tiptap's HTML)", async () => {
    const blocks = await texts(
      "<ul><li><p>one</p></li><li><p>two</p><ol><li><p>nested</p></li></ol></li></ul><p>after</p>",
    );
    expect(blocks.map((b: any) => [b.text.b, b.text.t])).toEqual([
      ["bullet", "one"],
      ["bullet", "two"],
      ["ordered", "nested"],
      ["p", "after"],
    ]);
  });

  it("keeps paragraph text, drops script/style contents entirely", async () => {
    const blocks = await texts(
      `<p>Hello <script>alert(1)</script>world</p><style>.x{}</style><p>Second</p>`,
    );
    expect(blocks.map((b) => (b.kind === "text" ? b.text.t : b.kind))).toEqual([
      "Hello world",
      "Second",
    ]);
    for (const b of blocks) {
      expect(b.kind).toBe("text");
      if (b.kind === "text") expect(b.text.t).not.toContain("alert");
    }
  });

  it("maps inline tags to marks over UTF-16 offsets, merging touching runs", async () => {
    const [b] = await texts(
      `<p>plain <strong>bold</strong> and <em>ital</em>ic</p>`,
    );
    expect(b.kind).toBe("text");
    if (b.kind !== "text") return;
    expect(b.text.t).toBe("plain bold and italic");
    const byFlag = Object.fromEntries(
      b.text.m.map(([s, e, f]) => [f, b.text.t.slice(s, e)]),
    );
    expect(byFlag.b).toBe("bold");
    expect(byFlag.i).toBe("ital");
    // 'italic' is <em>ital</em> + plain 'ic': mark must cover only 'ital'.
    const ital = b.text.m.find(([, , f]) => f === "i")!;
    expect(b.text.t.slice(ital[0], ital[1])).toBe("ital");
  });

  it("headings, lists and quotes become typed blocks", async () => {
    const blocks = await texts(
      `<h1>Title</h1><ul><li>one</li><li>two</li></ul><blockquote>quoted</blockquote><ol><li data-list="bullet">quill bullet</li></ol>`,
    );
    const kinds = blocks.map((b) => (b.kind === "text" ? b.text.b : b.kind));
    expect(kinds).toEqual(["h1", "bullet", "bullet", "quote", "bullet"]);
  });

  it("title, subtitle, headings 4 to 6 and the two quotes are block types", async () => {
    const blocks = await texts(
      `<p data-style="title">t</p><p data-style="subtitle">s</p><h4>4</h4><h5>5</h5><h6>6</h6>` +
        `<blockquote data-style="intense"><p>i</p></blockquote><blockquote><p data-style="title">q</p></blockquote><p data-style="nope">p</p>`,
    );
    expect(blocks.map((b) => (b.kind === "text" ? b.text.b : b.kind))).toEqual([
      "title",
      "subtitle",
      "h4",
      "h5",
      "h6",
      "intense",
      "quote",
      "p",
    ]);
  });

  it("script styles are block types", async () => {
    const blocks = await texts(
      ["character", "dialogue", "direction", "lyric", "scene", "song"]
        .map((s) => `<p data-style="${s}">x</p>`)
        .join(""),
    );
    expect(blocks.map((b) => (b.kind === "text" ? b.text.b : b.kind))).toEqual([
      "character",
      "dialogue",
      "direction",
      "lyric",
      "scene",
      "song",
    ]);
  });

  it("keeps sizes up to 72 pt", async () => {
    const [b] = (await texts(
      '<p><span style="font-size: 96px">a</span><span style="font-size: 97px">b</span></p>',
    )) as any[];
    expect(b.text.m).toEqual([[0, 1, "z:96"]]);
  });

  it("refuses linked images (the server never fetches) and empty documents", async () => {
    await expect(
      texts(`<p>x</p><img src="https://evil.test/a.png">`),
    ).rejects.toBeInstanceOf(DocumentError);
    await expect(
      texts(`<p>x</p><img src="https://evil.test/a.png">`),
    ).rejects.toThrow(/must be uploaded/);
    await expect(texts(``)).rejects.toThrow(/document is empty/);
    await expect(texts(`<script>only script</script>`)).rejects.toThrow(
      /document is empty/,
    );
  });

  it("enforces block char limit and trims with mark shifting", async () => {
    await expect(
      texts(`<p>${"a".repeat(DOC_LIMITS.maxBlockChars + 1)}</p>`),
    ).rejects.toThrow(/characters/);
    const [b] = await texts(`<p>  <strong>hi</strong>  </p>`);
    if (b.kind !== "text") throw new Error("expected text");
    expect(b.text.t).toBe("hi");
    expect(b.text.m).toEqual([[0, 2, "b"]]);
  });

  it("mergeMarks joins touching/overlapping same-flag runs, keeps others separate", () => {
    expect(
      mergeMarks([
        [0, 3, "b"],
        [3, 5, "b"],
        [7, 9, "b"],
      ]),
    ).toEqual([
      [0, 5, "b"],
      [7, 9, "b"],
    ]);
    expect(
      mergeMarks([
        [0, 5, "b"],
        [2, 3, "i"],
      ]).sort(),
    ).toEqual(
      [
        [0, 5, "b"],
        [2, 3, "i"],
      ].sort(),
    );
    expect(mergeMarks([])).toEqual([]);
  });
});

describe("glyphfont seededPermutation / scrambleText (P4-17 pure core)", () => {
  it("is a true permutation, deterministic per seed, different across seeds", () => {
    const p1 = seededPermutation(94, "lease-1");
    const p2 = seededPermutation(94, "lease-1");
    const p3 = seededPermutation(94, "lease-2");
    expect(p1).toEqual(p2);
    expect(p3).not.toEqual(p1);
    expect(new Set(p1).size).toBe(94);
    expect(Math.min(...p1)).toBe(0);
    expect(Math.max(...p1)).toBe(93);
    expect(seededPermutation(0, "x")).toEqual([]);
    expect(seededPermutation(1, "x")).toEqual([0]);
  });

  it("scrambleText maps via charMap, passes unknown chars through, keeps space", () => {
    const map: Record<string, number> = { " ": 0x20, a: 0xe001, b: 0xe002 };
    expect(scrambleText("ab ba", map)).toBe("\ue001\ue002 \ue002\ue001");
    // Non-charset characters (the documented limitation) pass through.
    expect(scrambleText("aé", map)).toBe("\ue001é");
    expect(scrambleText("", map)).toBe("");
  });
});

describe("document formatting (Tiptap's HTML)", () => {
  const rt = async (html: string) =>
    ((await texts(html)) as any[]).map((b) => b.text);

  it("keeps color, highlight, size and font as valued marks, and drops what it can't draw", async () => {
    const [b] = await rt(
      '<p><span style="color: rgb(192, 57, 43); font-size: 20px; font-family: serif">ab</span>' +
        '<mark style="background-color: #ffe08a">cd</mark><sub>e</sub><sup>f</sup><a href="https://x.test">g</a>' +
        '<span style="color: #000000; font-size: 900px; font-family: Wingdings; position: fixed">h</span></p>',
    );
    expect(b.t).toBe("abcdefgh");
    expect(b.m).toEqual(
      expect.arrayContaining([
        [0, 2, "k:#c0392b"],
        [0, 2, "z:20"],
        [0, 2, "f:serif"],
        [2, 4, "h:#ffe08a"],
        [4, 5, "sub"],
        [5, 6, "sup"],
        [6, 7, "a"],
      ]),
    );
    expect(b.m).toHaveLength(7); // nothing for "h": near-black text stays the reader's ink
    expect(JSON.stringify(b)).not.toContain("x.test");
  });

  it("keeps alignment, line spacing, indent and list depth; refuses other values", async () => {
    const out = await rt(
      '<p style="text-align: center; line-height: 2" data-indent="2">a</p>' +
        '<h2 style="text-align: evil; line-height: 9" data-indent="99">b</h2>' +
        "<ul><li><p>c</p><ul><li><p>d</p></li></ul></li></ul>",
    );
    expect(out.map((b) => b.a)).toEqual([
      { al: "center", lh: 2, in: 2 },
      undefined,
      undefined,
      { in: 1 },
    ]);
  });

  it("keeps task items and their ticks", async () => {
    const out = await rt(
      '<ul data-type="taskList">' +
        '<li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked><span></span></label><div><p>done it</p></div></li>' +
        '<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>to do</p></div></li></ul>',
    );
    expect(out.map((b) => [b.b, b.t])).toEqual([
      ["done", "done it"],
      ["task", "to do"],
    ]);
  });

  it("makes each table cell a block that knows its place, and marks where rows start", async () => {
    const out = await rt(
      "<table><colgroup><col></colgroup><tbody>" +
        '<tr><th colspan="2" colwidth="120,80"><p>head</p></th></tr>' +
        "<tr><td><p>a</p><p>more</p></td><td><p>b</p></td></tr></tbody></table><p>after</p>" +
        "<table><tbody><tr><td><p>x</p></td></tr></tbody></table>",
    );
    expect(out.map((b) => [b.b, b.t, b.a?.cell])).toEqual([
      ["row", "head", [1, 0, 0, 2, 1, 1, 200]],
      ["row", "a", [1, 1, 0, 1, 1, 0, 0]],
      ["p", "more", [1, 1, 0, 1, 1, 0, 0]],
      ["cell", "b", [1, 1, 1, 1, 1, 0, 0]],
      ["p", "after", undefined],
      ["row", "x", [2, 0, 0, 1, 1, 0, 0]],
    ]);
  });

  const columns = (...cols: string[]) =>
    `<div data-columns="${cols.length}">${cols.map((c) => `<div data-column="">${c}</div>`).join("")}</div>`;

  it("puts each block of a column layout in its column, and keeps its type", async () => {
    const out = (await texts(
      columns("<h2>left</h2><ul><li><p>point</p></li></ul>", "<p>right</p>") +
        "<p>after</p>" +
        columns("<p></p>", "<p>b</p>", "<p>c</p>"),
    )) as any[];
    expect(out.map((b) => [b.text.b, b.text.t, b.place])).toEqual([
      ["h2", "left", [1, 0, 2]],
      ["bullet", "point", [1, 0, 2]],
      ["p", "right", [1, 1, 2]],
      ["p", "after", undefined],
      ["p", "b", [2, 1, 3]],
      ["p", "c", [2, 2, 3]],
    ]);
  });

  it("keeps a picture in its column", async () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const [, picture] = (await texts(
      columns("<p>a</p>", `<img src="data:image/png;base64,${png}">`),
    )) as any[];
    expect([picture.kind, picture.place]).toEqual(["image", [1, 1, 2]]);
  });

  it.each([
    [
      "columns in columns",
      columns(columns("<p>a</p>", "<p>b</p>"), "<p>c</p>"),
    ],
    [
      "a table in a column",
      columns(
        "<table><tbody><tr><td><p>a</p></td></tr></tbody></table>",
        "<p>b</p>",
      ),
    ],
    [
      "columns in a table",
      `<table><tbody><tr><td>${columns("<p>a</p>", "<p>b</p>")}</td></tr></tbody></table>`,
    ],
    ["four columns", columns("<p>a</p>", "<p>b</p>", "<p>c</p>", "<p>d</p>")],
  ])("refuses %s", async (_, html) => {
    await expect(texts(html)).rejects.toThrow(/column/);
  });

  it("refuses a picture inside a table", async () => {
    await expect(
      texts(
        '<table><tbody><tr><td><img src="data:image/png;base64,AAAA"></td></tr></tbody></table>',
      ),
    ).rejects.toThrow(/table/);
  });

  it("puts a page break on the block after it", async () => {
    const out = await rt("<p>a</p><div data-page-break></div><p>b</p>");
    expect(out.map((b) => b.a)).toEqual([undefined, { brk: 1 }]);
  });
});

describe("document limits on formatting (T-31)", () => {
  const cellHtml = '<td colspan="100" rowspan="100"><p>a</p></td>';

  it("refuses tables whose spans add up to an enormous grid", async () => {
    const started = Date.now();
    await expect(
      texts(
        `<table><tbody>${`<tr>${cellHtml.repeat(50)}</tr>`.repeat(50)}</tbody></table>`,
      ),
    ).rejects.toThrow(/table/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("clamps a row span to the rows that are there", async () => {
    const [cell] = (await texts(
      `<table><tbody><tr>${cellHtml}</tr></tbody></table>`,
    )) as any[];
    expect(cell.text.a.cell.slice(3, 5)).toEqual([100, 1]);
  });

  it("lets the inner color, size or font replace the outer one", async () => {
    const [b] = (await texts(
      '<p><span style="color: #c0392b; font-size: 20px"><span style="color: #2e86c1; font-size: 30px">x</span></span></p>',
    )) as any[];
    expect(b.text.m.map((m: any) => m[2]).sort()).toEqual([
      "k:#2e86c1",
      "z:30",
    ]);
  });

  it("refuses a paragraph with far too many marked runs", async () => {
    const html = `<p>${Array.from({ length: 6000 }, (_, i) => `<span style="color: #${(0x400000 + i).toString(16)}">x</span>`).join("")}</p>`;
    await expect(texts(html)).rejects.toThrow(/formatting/);
  });
});

describe("footnotes", () => {
  it("drops a draft's comment marks", async () => {
    const [b] = (await texts(
      '<p>a <span data-comment="t1">noted</span> word</p>',
    )) as any[];
    expect(b.text).toEqual({ b: "p", t: "a noted word", m: [] });
  });

  const note = (t: string) => `<sup data-footnote="${t}"></sup>`;

  it("keeps each note with its paragraph, at its place, outside the text", async () => {
    const [b] = (await texts(
      `<p>  Fact${note("Source A")} and more${note("Source B")}.</p>`,
    )) as any[];
    expect(b.text).toEqual({
      b: "p",
      t: "Fact and more.",
      m: [],
      n: [
        [4, "Source A"],
        [13, "Source B"],
      ],
    });
  });

  it("refuses an over-long note or too many of them", async () => {
    await expect(texts(`<p>x${note("n".repeat(1001))}</p>`)).rejects.toThrow(
      /footnote/,
    );
    await expect(texts(`<p>x${note("n").repeat(201)}</p>`)).rejects.toThrow(
      /footnote/,
    );
  });
});

describe("suggested changes (T-51)", () => {
  it.each([
    '<p>a <ins data-change-id="1">new</ins></p>',
    '<p>a <del data-change-id="1">old</del></p>',
    '<p><span data-format-change="true" data-change-id="1"><strong>a</strong></span></p>',
    '<p data-tracked="[{&quot;id&quot;:&quot;1&quot;}]">a</p>',
    '<table><tbody><tr><td><p><del data-change-id="1">x</del></p></td></tr></tbody></table>',
  ])("refuses a document with an unresolved one: %s", async (html) => {
    await expect(texts(html)).rejects.toThrow(/suggest/);
  });
});

describe("tab indents", () => {
  it("keeps the tabs a paragraph starts with, and moves marks with the rest of the trim", async () => {
    const [b] = (await texts(
      "<p>  \t\t<strong>in</strong>dented  </p>",
    )) as any[];
    expect(b.text).toEqual({ b: "p", t: "\t\tindented", m: [[2, 4, "b"]] });
  });
  it("still drops a paragraph of nothing but tabs", async () => {
    expect(await texts("<p>\t</p><p>x</p>")).toHaveLength(1);
  });
});

describe("a long run of spaces", () => {
  it("is collapsed in time proportional to its length", async () => {
    const started = Date.now();
    const [b] = (await texts(`<p>a${" ".repeat(200_000)}b</p>`)) as any[];
    expect(b.text.t).toBe("a b");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
