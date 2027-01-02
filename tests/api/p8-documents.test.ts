/**
 * @module tests/api/p8-documents.test
 * site/verify/test-plan.md phase 8 - documents: text and images together, from the
 * console editor's HTML (server/utils/document.ts). Checks what the server
 * stores (only encrypted blocks, no HTML), what a client decrypts back, and
 * the parser's guards.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  aesGcmDecrypt,
  clipLease,
  decodePng,
  deviceKeyFor,
  deviceSigned,
  fixture,
  http,
  lease,
  makePng,
  pngSize,
  emails,
} from "../lib/drm.mjs";
import {
  createContent,
  deviceId,
  expectStatus,
  getJson,
  license,
  psql,
} from "./util";

/**
 * A picture as the data: URL the editor puts in its HTML.
 * Called by: P8-45, P8-46, P8-49 and this module, as it loads.
 */
const png = (w: number, h: number) =>
  `data:image/png;base64,${makePng(w, h).toString("base64")}`;
/**
 * A create request for a document with this HTML.
 * Called by: create() and P8-45.
 */
const docBody = (html: string, overrides: Record<string, unknown> = {}) => ({
  ...fixture("text-basic.json"),
  title: "P8 document",
  contentType: "document",
  text: undefined,
  html,
  ...overrides,
});
/**
 * Creates a document as alice; returns the response unchecked.
 * Called by: beforeAll, P8-44, P8-45, P8-46 and P8-49.
 */
const create = (html: string, overrides: Record<string, unknown> = {}) =>
  http("alice", "POST", "/api/content", docBody(html, overrides));

/** One block of every kind, with every mark, and script that must not survive. */
const HTML = [
  "<h1>Quarterly <em>outlook</em></h1>",
  "<p>Revenue rose <strong>12%</strong>, with <u>margins</u> <s>flat</s> <code>steady</code>.</p>",
  `<p><img src="${png(700, 300)}"></p>`,
  '<ol><li data-list="bullet">First point</li><li data-list="ordered">Step one</li></ol>',
  "<blockquote>Quoted line</blockquote>",
  '<div class="ql-code-block-container"><div class="ql-code-block">let x = 1;</div></div>',
  '<p>Ends here.<script>alert(1)</script><span onclick="x()">!</span></p>',
].join("");

describe("P8 documents", () => {
  let id: string;
  let meta: any;
  /** What bob's lease decrypts, by segmentIndex. */
  let plain: Map<number, Buffer>;

  beforeAll(async () => {
    const r = await create(HTML);
    expectStatus(r, 200);
    id = r.data.id;
    meta = await getJson("bob", `/api/content/${id}`);
    const segs = [...meta.segments].sort(
      (a: any, b: any) => a.segmentIndex - b.segmentIndex,
    );
    const lic = await license("bob", id);
    expectStatus(lic, 200);
    const l = await lease(
      "bob",
      lic.data.licenseId,
      segs.map((s: any) => s.id),
    );
    expect(l.error).toBeUndefined();
    plain = new Map();
    for (const s of segs) {
      const res = await http(
        "bob",
        "GET",
        `/api/segment/${s.id}?leaseId=${l.leaseId}`,
        undefined,
        { raw: true },
      );
      expectStatus(res, 200);
      plain.set(s.segmentIndex, aesGcmDecrypt(l.deks.get(s.id), res.data));
    }
  });

  /**
   * The text blocks in order, decrypted and parsed.
   * Called by: P8-41.
   */
  const texts = () =>
    meta.segments
      .filter((s: any) => s.kind === "rich_text")
      .sort((a: any, b: any) => a.blockIndex - b.blockIndex)
      .map((s: any) => JSON.parse(plain.get(s.segmentIndex)!.toString("utf8")));

  it("P8-40 a document is blocks in order: rich_text per block, an image as tiles sharing one block", () => {
    expect(meta.contentType).toBe("document");
    const blocks = [...new Set(meta.segments.map((s: any) => s.blockIndex))];
    expect(blocks).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const img = meta.segments.filter((s: any) => s.kind === "image_tile");
    expect(new Set(img.map((s: any) => s.blockIndex))).toEqual(new Set([2]));
    expect(img).toHaveLength(2); // 700x300 -> two 512px columns
    expect(Math.max(...img.map((s: any) => s.tileLeft + s.tileWidth))).toBe(
      700,
    );
  });

  it("P8-41 text blocks decrypt to block type, text and marks; scripts and handlers are gone", () => {
    expect(texts()).toEqual([
      { b: "h1", t: "Quarterly outlook", m: [[10, 17, "i"]] },
      {
        b: "p",
        t: "Revenue rose 12%, with margins flat steady.",
        m: [
          [13, 16, "b"],
          [23, 30, "u"],
          [31, 35, "s"],
          [36, 42, "c"],
        ],
      },
      { b: "bullet", t: "First point", m: [] },
      { b: "ordered", t: "Step one", m: [] },
      { b: "quote", t: "Quoted line", m: [] },
      { b: "code", t: "let x = 1;", m: [] },
      { b: "p", t: "Ends here.!", m: [] },
    ]);
  });

  it("P8-42 image tiles are watermarked PNGs of the right size", () => {
    const tile = meta.segments.find(
      (s: any) => s.kind === "image_tile" && s.tileLeft === 0,
    );
    expect(pngSize(plain.get(tile.segmentIndex)!)).toEqual({
      width: 512,
      height: 300,
    });
  });

  it("P8-43 nothing of the HTML is stored in the clear", () => {
    const row = psql(
      `select title, coalesce(image_width::text, '') from content where id = '${id}'`,
    );
    expect(row).toBe("P8 document|");
    // segment rows carry only kind/size/position; the plaintext is only in the encrypted blobs
    const cols = psql(
      `select string_agg(kind::text || ':' || coalesce(block_index::text,''), ',' order by segment_index) from segments where content_id = '${id}'`,
    );
    expect(cols).toBe(
      "rich_text:0,rich_text:1,image_tile:2,image_tile:2,rich_text:3,rich_text:4,rich_text:5,rich_text:6,rich_text:7",
    );
  });

  it("P8-44 linked images are refused; the server never fetches them", async () => {
    expectStatus(
      await create('<p>x</p><img src="https://example.com/a.png">'),
      400,
      "uploaded into the document, not linked",
    );
    expectStatus(
      await create('<p>x</p><img src="file:///etc/passwd">'),
      400,
      "not linked",
    );
  });

  it("P8-45 bad documents are refused before anything is stored", async () => {
    const before = psql("select count(*) from content");
    expectStatus(
      await create("<p>   </p><script>only()</script>"),
      400,
      "the document is empty",
    );
    expectStatus(
      await create('<img src="data:image/png;base64,bm90IGFuIGltYWdl">'),
      400,
      "couldn't be read",
    );
    expectStatus(
      await create(`<p>x</p>${('<img src="' + png(4, 4) + '">').repeat(501)}`),
      400,
      "over 500 images",
    );
    expectStatus(
      await http("alice", "POST", "/api/content", {
        ...docBody(""),
        html: undefined,
      }),
      400,
      "html is required",
    );
    expect(psql("select count(*) from content")).toBe(before);
  });

  it("P8-46 a document clips to Office with its pictures: watermarked tiles, text blocks, in order", async () => {
    // alice made it, so she may clip it; device-01 redeems, as any enrolled device could.
    const clipHtml = `<h1>Clip <em>title</em></h1><p>${'<img src="' + png(600, 100) + '">'}</p><p>After the image.</p>`;
    const r = await create(clipHtml, {
      policies: [
        { tier: "D", canView: true, canClipWord: true, canClipPpt: false },
        { tier: "E", canView: true },
      ],
    });
    expectStatus(r, 200);
    const docId = r.data.id;
    const segs = [
      ...(await getJson("alice", `/api/content/${docId}`)).segments,
    ].sort((a: any, b: any) => a.segmentIndex - b.segmentIndex);
    const tiles = segs.filter((s: any) => s.kind === "image_tile");
    expect(tiles.length).toBeGreaterThan(1);
    /** Asks for a clip of the document, for Word on Tier D by default. */
    const clipReq = (body: Record<string, unknown>) =>
      http("alice", "POST", "/api/clip", {
        contentId: docId,
        tier: "D",
        targetApp: "word",
        ...body,
      });

    // Policy still decides: PowerPoint is off for D.
    expectStatus(
      await clipReq({ targetApp: "ppt" }),
      403,
      "does not allow clipping to ppt",
    );
    // A range of only picture tiles is a valid clip now.
    const t0 = tiles[0].segmentIndex,
      t1 = tiles[tiles.length - 1].segmentIndex;
    expectStatus(
      await clipReq({ range: { kind: "range", startIndex: t0, endIndex: t1 } }),
      200,
    );

    const g = await clipReq({ range: { kind: "whole" } });
    expectStatus(g, 200);
    const dev = await deviceId();
    const fields = await deviceSigned(
      dev,
      deviceKeyFor(),
      `clip-redeem\n${g.data.grantId}`,
    );
    const red = await http("alice", "POST", "/api/clip/redeem", {
      ...fields,
      grantId: g.data.grantId,
    });
    expectStatus(red, 200);
    // Every segment in reading order: text blocks and the picture's tiles, with positions.
    const kinds = red.data.segments.map((s: any) => s.kind);
    expect(kinds[0]).toBe("rich_text");
    expect(kinds.filter((k: string) => k === "image_tile").length).toBe(
      tiles.length,
    );
    expect(kinds[kinds.length - 1]).toBe("rich_text");
    const l = await clipLease(
      dev,
      deviceKeyFor(),
      red.data.licenseId,
      red.data.segments.map((s: any) => s.segmentId),
    );
    expect(l.error).toBeUndefined();
    /** A redeemed segment, decrypted. */
    const plainOf = (s: any) =>
      aesGcmDecrypt(
        l.deks.get(s.segmentId),
        Buffer.from(s.ciphertext, "base64"),
      );
    const blocks = red.data.segments
      .filter((s: any) => s.kind === "rich_text")
      .map((s: any) => JSON.parse(plainOf(s).toString("utf8")));
    expect(blocks.map((b: any) => [b.b, b.t])).toEqual([
      ["h1", "Clip title"],
      ["p", "After the image."],
    ]);

    // Tiles are valid PNGs at their stored position and size.
    const sent = red.data.segments.filter((s: any) => s.kind === "image_tile");
    for (const s of sent) {
      const meta0 = tiles.find((t: any) => t.id === s.segmentId);
      expect([s.left, s.top, s.width, s.height]).toEqual([
        meta0.tileLeft,
        meta0.tileTop,
        meta0.tileWidth,
        meta0.tileHeight,
      ]);
      const sz = pngSize(plainOf(s));
      expect([sz.width, sz.height]).toEqual([s.width, s.height]);
    }
    // The source is known (makePng, 600x100), so compare each tile's pixels with its region:
    // the watermark must have changed some of them.
    const src = decodePng(makePng(600, 100));
    let changed = 0;
    for (const s of sent) {
      const t = decodePng(plainOf(s));
      for (let y = 0; y < t.height; y++)
        for (let x = 0; x < t.width; x++)
          for (let c = 0; c < 3; c++) {
            const a = t.data[(y * t.width + x) * t.channels + c];
            const b =
              src.data[
                ((s.top + y) * src.width + s.left + x) * src.channels + c
              ];
            // One channel off by more than rounding counts the pixel, once.
            if (Math.abs(a - b) > 2) {
              changed++;
              break;
            }
          }
    }
    expect(changed).toBeGreaterThan(50);
  });

  it("P8-48 an image item clips to Office as watermarked tiles; the browser lease route still refuses its clip license", async () => {
    const item = await createContent("alice", "image-basic.json", {
      policies: [{ tier: "D", canView: true, canClipWord: true }],
    });
    const g = await http("alice", "POST", "/api/clip", {
      contentId: item.id,
      tier: "D",
      targetApp: "word",
    });
    expectStatus(g, 200);
    const dev = await deviceId();
    const fields = await deviceSigned(
      dev,
      deviceKeyFor(),
      `clip-redeem\n${g.data.grantId}`,
    );
    const red = await http("alice", "POST", "/api/clip/redeem", {
      ...fields,
      grantId: g.data.grantId,
    });
    expectStatus(red, 200);
    expect(red.data.segments.length).toBeGreaterThan(0);
    expect(
      red.data.segments.every(
        (s: any) => s.kind === "image_tile" && s.width > 0 && s.height > 0,
      ),
    ).toBe(true);
    const browser = await lease(
      "alice",
      red.data.licenseId,
      red.data.segments.map((s: any) => s.segmentId),
    );
    expect(browser.error).toBeDefined();
  });

  it("P8-49 a clip over the picture limits is refused at the grant", async () => {
    const many = Array.from(
      { length: 11 },
      () => `<p><img src="${png(8, 8)}"></p>`,
    ).join("");
    const r = await create(many, {
      policies: [
        { tier: "D", canView: true, canClipWord: true },
        { tier: "E", canView: true },
      ],
    });
    expectStatus(r, 200);
    expectStatus(
      await http("alice", "POST", "/api/clip", {
        contentId: r.data.id,
        tier: "D",
        targetApp: "word",
      }),
      413,
      "at most 10 pictures",
    );
  });
});

describe("P8 creator role", () => {
  /**
   * bob's user id.
   * Called by: P8-47.
   */
  const bobId = async () =>
    (await getJson("alice", "/api/admin/users")).find(
      (u: any) => u.email === emails.bob(),
    ).id;

  it("P8-47 anyone can create by default; turning canCreate off stops it, and the session says so", async () => {
    expect((await getJson("bob", "/api/session")).canCreate).toBe(true);
    const id = await bobId();
    try {
      expectStatus(
        await http("alice", "PATCH", `/api/admin/users/${id}`, {
          canCreate: false,
        }),
        200,
      );
      expectStatus(
        await http("bob", "POST", "/api/content", fixture("text-basic.json")),
        403,
        "permission to create content",
      );
      expect((await getJson("bob", "/api/session")).canCreate).toBe(false);
      // still a recipient: can open what's sent to him
      const r = await http(
        "alice",
        "POST",
        "/api/content",
        fixture("text-basic.json"),
      );
      expectStatus(await license("bob", r.data.id), 200);
    } finally {
      expectStatus(
        await http("alice", "PATCH", `/api/admin/users/${id}`, {
          canCreate: true,
        }),
        200,
      );
    }
    expectStatus(
      await http("bob", "POST", "/api/content", fixture("text-basic.json")),
      200,
    );
  });
});
