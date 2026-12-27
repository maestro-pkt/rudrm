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

const { segmentDocument, mergeMarks, DocumentError, DOC_LIMITS } = await import("../../server/server/utils/document.ts");
const { seededPermutation, scrambleText } = await import("../../server/server/utils/glyphfont.ts");

/**
 * Segments a document.
 * Called by: the "document allowlist (text path)" tests.
 */
const texts = (html: string) => segmentDocument(html);

describe("document allowlist (text path)", () => {
  it("doesn't mark a whole code block as inline code", async () => {
    const [block] = await texts("<pre><code>let a = 1;</code></pre>") as any[];
    expect(block.text).toEqual({ b: "code", t: "let a = 1;", m: [] });
  });

  it("keeps a list item's type when its text is wrapped in a paragraph (Tiptap's HTML)", async () => {
    const blocks = await texts(
      "<ul><li><p>one</p></li><li><p>two</p><ol><li><p>nested</p></li></ol></li></ul><p>after</p>");
    expect(blocks.map((b: any) => [b.text.b, b.text.t])).toEqual(
      [["bullet", "one"], ["bullet", "two"], ["ordered", "nested"], ["p", "after"]]);
  });

  it("keeps paragraph text, drops script/style contents entirely", async () => {
    const blocks = await texts(`<p>Hello <script>alert(1)</script>world</p><style>.x{}</style><p>Second</p>`);
    expect(blocks.map((b) => (b.kind === "text" ? b.text.t : b.kind))).toEqual(["Hello world", "Second"]);
    for (const b of blocks) {
      expect(b.kind).toBe("text");
      if (b.kind === "text") expect(b.text.t).not.toContain("alert");
    }
  });

  it("maps inline tags to marks over UTF-16 offsets, merging touching runs", async () => {
    const [b] = await texts(`<p>plain <strong>bold</strong> and <em>ital</em>ic</p>`);
    expect(b.kind).toBe("text");
    if (b.kind !== "text") return;
    expect(b.text.t).toBe("plain bold and italic");
    const byFlag = Object.fromEntries(b.text.m.map(([s, e, f]) => [f, b.text.t.slice(s, e)]));
    expect(byFlag.b).toBe("bold");
    expect(byFlag.i).toBe("ital");
    // 'italic' is <em>ital</em> + plain 'ic': mark must cover only 'ital'.
    const ital = b.text.m.find(([, , f]) => f === "i")!;
    expect(b.text.t.slice(ital[0], ital[1])).toBe("ital");
  });

  it("headings, lists and quotes become typed blocks", async () => {
    const blocks = await texts(`<h1>Title</h1><ul><li>one</li><li>two</li></ul><blockquote>quoted</blockquote><ol><li data-list="bullet">quill bullet</li></ol>`);
    const kinds = blocks.map((b) => (b.kind === "text" ? b.text.b : b.kind));
    expect(kinds).toEqual(["h1", "bullet", "bullet", "quote", "bullet"]);
  });

  it("refuses linked images (the server never fetches) and empty documents", async () => {
    await expect(texts(`<p>x</p><img src="https://evil.test/a.png">`)).rejects.toBeInstanceOf(DocumentError);
    await expect(texts(`<p>x</p><img src="https://evil.test/a.png">`)).rejects.toThrow(/must be uploaded/);
    await expect(texts(``)).rejects.toThrow(/document is empty/);
    await expect(texts(`<script>only script</script>`)).rejects.toThrow(/document is empty/);
  });

  it("enforces block char limit and trims with mark shifting", async () => {
    await expect(texts(`<p>${"a".repeat(DOC_LIMITS.maxBlockChars + 1)}</p>`)).rejects.toThrow(/characters/);
    const [b] = await texts(`<p>  <strong>hi</strong>  </p>`);
    if (b.kind !== "text") throw new Error("expected text");
    expect(b.text.t).toBe("hi");
    expect(b.text.m).toEqual([[0, 2, "b"]]);
  });

  it("mergeMarks joins touching/overlapping same-flag runs, keeps others separate", () => {
    expect(mergeMarks([[0, 3, "b"], [3, 5, "b"], [7, 9, "b"]])).toEqual([[0, 5, "b"], [7, 9, "b"]]);
    expect(mergeMarks([[0, 5, "b"], [2, 3, "i"]]).sort()).toEqual([[0, 5, "b"], [2, 3, "i"]].sort());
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
