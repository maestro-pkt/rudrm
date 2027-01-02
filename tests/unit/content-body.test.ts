/**
 * Splitting, encrypting and storing an item's content (utils/content-body.ts and
 * utils/content-crypto.ts), with the KMS and object store stubbed and sharp real.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const putObject = vi.fn(async (_key: string, _blob: Buffer) => {});
vi.mock("../../server/server/utils/kms.ts", () => ({
  wrapKey: async (dek: Buffer) => `w:${dek.toString("base64")}`,
  unwrapKey: async (wrapped: string) => Buffer.from(wrapped.slice(2), "base64"),
}));
vi.mock("../../server/server/utils/s3.ts", () => ({
  putObject: (key: string, blob: Buffer) => putObject(key, blob),
  getObject: async () => Buffer.alloc(0),
}));

const { plainContent, storeSegments } =
  await import("../../server/server/utils/content-body.ts");
const { decryptSegment, encryptSegment } =
  await import("../../server/server/utils/content-crypto.ts");
const { segmentText } = await import("../../server/server/utils/segmenting.ts");
const { FIXTURES } = await import("../lib/drm.mjs");

const image = readFileSync(`${FIXTURES}/test-image.png`);
const imageBase64 = image.toString("base64");
const badRequest = (message: RegExp) =>
  expect.objectContaining({
    statusCode: 400,
    statusMessage: expect.stringMatching(message),
  });

describe("content-crypto", () => {
  it("encrypts under a fresh DEK each time and decrypts only with that DEK", () => {
    const plain = Buffer.from("secret paragraph");
    const one = encryptSegment(plain);
    const two = encryptSegment(plain);
    expect(one.dek).toHaveLength(32);
    expect(one.dek).not.toEqual(two.dek);
    expect(one.blob).not.toEqual(two.blob);
    expect(decryptSegment(one.blob, one.dek)).toEqual(plain);
    expect(() => decryptSegment(one.blob, two.dek)).toThrow();
    const tampered = Buffer.from(one.blob);
    tampered[tampered.length - 1]! ^= 1;
    expect(() => decryptSegment(tampered, one.dek)).toThrow();
  });
});

describe("plainContent", () => {
  it("splits text into trimmed paragraphs", () => {
    expect(segmentText("  one \n\n\n two\nthree \n\n four ")).toEqual([
      "one",
      "two\nthree",
      "four",
    ]);
  });

  it("refuses a missing type or body, or text that makes no segments", async () => {
    for (const [body, message] of [
      [{ contentType: "pdf" }, /contentType/],
      [{ contentType: "document" }, /html is required/],
      [{ contentType: "text" }, /text is required/],
      [{ contentType: "text", text: "  \n\n  " }, /no segments/],
      [{ contentType: "image" }, /imageBase64 is required/],
    ] as const) {
      await expect(
        plainContent(body as never),
        JSON.stringify(body),
      ).rejects.toEqual(badRequest(message));
    }
  });

  it("segments text items with one segment per paragraph", async () => {
    const out = await plainContent({
      contentType: "text",
      text: "First.\n\nSecond.",
    });
    expect(out.segments.map((s) => [s.kind, s.buffer.toString()])).toEqual([
      ["text_paragraph", "First."],
      ["text_paragraph", "Second."],
    ]);
    expect(out.page).toBeUndefined();
    expect(out.imageWidth).toBeUndefined();
  });

  it("segments an image into tiles and records its size", async () => {
    const out = await plainContent({ contentType: "image", imageBase64 });
    expect(out.segments.length).toBeGreaterThan(0);
    expect(out.segments.every((s) => s.kind === "image_tile" && s.tile)).toBe(
      true,
    );
    expect([out.imageWidth, out.imageHeight]).toEqual([1200, 800]);
    const tiles = out.segments.map((s) => s.tile!);
    expect(Math.max(...tiles.map((t) => t.left + t.width))).toBe(1200);
    expect(Math.max(...tiles.map((t) => t.top + t.height))).toBe(800);
  });

  it("refuses an unreadable image", async () => {
    await expect(
      plainContent({
        contentType: "image",
        imageBase64: Buffer.from("not an image").toString("base64"),
      }),
    ).rejects.toEqual(badRequest(/./));
  });

  it("keeps who sings in a picture of music in an encrypted block, with no header or footer", async () => {
    const out = await plainContent({
      contentType: "document",
      html: `<p>Song</p><img data-sung='[[0,1,"ELSA"]]' src="data:image/png;base64,${imageBase64}">`,
    });
    expect(out.segments.at(-1)).toMatchObject({ kind: "page_text" });
    expect(JSON.parse(out.segments.at(-1)!.buffer.toString())).toEqual({
      header: "",
      footer: "",
      sung: { 1: [[0, 1, "ELSA"]] },
    });
  });

  it("segments a document, its page setup last, and refuses bad markup", async () => {
    const out = await plainContent({
      contentType: "document",
      html:
        '<h1>Title</h1><p>Body <strong>bold</strong></p><img src="data:image/png;base64,' +
        Buffer.from(image.subarray(0, image.length)).toString("base64") +
        '">',
      page: {
        size: "a4",
        landscape: false,
        margin: "normal",
        header: "Head",
        footer: "Foot",
      },
    });
    expect(out.segments[0]).toMatchObject({ kind: "rich_text", blockIndex: 0 });
    expect(JSON.parse(out.segments[0]!.buffer.toString())).toMatchObject({
      b: "h1",
      t: "Title",
    });
    expect(
      out.segments.some((s) => s.kind === "image_tile" && s.blockIndex === 2),
    ).toBe(true);
    expect(out.segments.at(-1)).toMatchObject({ kind: "page_text" });
    expect(JSON.parse(out.segments.at(-1)!.buffer.toString())).toEqual({
      header: "Head",
      footer: "Foot",
    });
    expect(out.page).toMatchObject({ setup: { size: "a4" } });

    const withoutPage = await plainContent({
      contentType: "document",
      html: "<p>plain</p>",
    });
    expect(withoutPage.segments.map((s) => s.kind)).toEqual(["rich_text"]);
    expect(withoutPage.page).toBeUndefined();

    for (const [body, message] of [
      [{ contentType: "document", html: "" }, /empty/],
      [
        {
          contentType: "document",
          html: '<p><img src="https://example.test/i.png"></p>',
        },
        /not linked/,
      ],
      [
        { contentType: "document", html: "<p>x</p>", page: { size: "a0" } },
        /page\.size/,
      ],
      [
        {
          contentType: "document",
          html: '<div data-change-id="1"><p>x</p></div>',
        },
        /suggested change/,
      ],
    ] as const) {
      await expect(
        plainContent(body as never),
        JSON.stringify(body),
      ).rejects.toEqual(badRequest(message));
    }
  });
});

describe("storeSegments", () => {
  it("encrypts and stores every segment in batches, recording each object key", async () => {
    putObject.mockClear();
    const uploaded: string[] = [];
    const plain = Array.from({ length: 33 }, (_, i) => ({
      kind: "text_paragraph" as const,
      buffer: Buffer.from(`paragraph ${i}`),
    }));
    const stored = await storeSegments("content/x", plain, uploaded);
    expect(stored.map((s) => s.objectKey)).toEqual(
      plain.map((_, i) => `content/x/${i}`),
    );
    expect(stored.map((s) => s.blockIndex)).toEqual(plain.map(() => undefined));
    expect(uploaded).toEqual(stored.map((s) => s.objectKey));
    expect(putObject).toHaveBeenCalledTimes(33);
    for (const [i, s] of stored.entries()) {
      expect(s.wrappedDek).toMatch(/^w:/);
      expect(
        decryptSegment(
          s.blob,
          Buffer.from(s.wrappedDek.slice(2), "base64"),
        ).toString(),
      ).toBe(`paragraph ${i}`);
    }
  });

  it("fails when an upload fails, after recording what was attempted", async () => {
    putObject.mockClear();
    putObject.mockImplementation(async (key) => {
      if (key === "content/y/1") throw new Error("store down");
    });
    const uploaded: string[] = [];
    await expect(
      storeSegments(
        "content/y",
        [0, 1, 2].map((i) => ({
          kind: "text_paragraph" as const,
          buffer: Buffer.from(`${i}`),
        })),
        uploaded,
      ),
    ).rejects.toThrow("store down");
    expect(uploaded).toContain("content/y/1");
    putObject.mockImplementation(async () => {});
  });
});
