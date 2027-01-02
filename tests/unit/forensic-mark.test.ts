/**
 * @module tests/unit/forensic-mark.test
 * The hidden marks (utils/forensic-mark.ts), reading them and the visible ones back, and what a
 * trace concludes. Real browser screenshots are in tests/e2e/leak-trace.spec.ts.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { makePng } from "../lib/drm.mjs";
import {
  morseStrip,
  watermarkStyle,
} from "../../server/app/utils/text-watermark";

vi.mock("../../server/server/db/index.ts", () => ({ db: {} }));
vi.mock("../../server/server/utils/metrics.ts", () => ({
  timed: (_op: string, fn: () => unknown) => fn(),
}));
vi.mock("../../server/server/utils/kms.ts", () => ({
  unwrapKey: vi.fn(),
  wrapKey: vi.fn(),
}));
vi.mock("../../server/server/utils/s3.ts", () => ({ getObject: vi.fn() }));

const fromServer = createRequire(
  new URL("../../server/package.json", import.meta.url),
);
const sharp = fromServer("sharp") as typeof import("sharp");
const {
  addPicturePattern,
  CELL,
  CHARSET,
  gridSigns,
  LETTER_SHIFT,
  letterSigns,
  personMark,
} = await import("../../server/server/utils/forensic-mark.ts");
const { bestMatch, chanceOf, pictureEvidence, textEvidence } =
  await import("../../server/server/utils/forensic-trace.ts");
const { generateSessionFont, getBaseFont } =
  await import("../../server/server/utils/glyphfont.ts");
const { markTile } = await import("../../server/server/utils/watermark.ts");
const { readMorse, readSides } =
  await import("../../server/server/utils/visible-trace.ts");
const { runTracer, TRACE_LIMITS, weigh, wordsOf } =
  await import("../../server/server/utils/leak-trace.ts");

const key = Buffer.alloc(32, 9);
const people = Array.from({ length: 200 }, (_, i) => ({
  id: `person-${i}`,
  mark: personMark(key, `person-${i}`),
}));
const hasFont = existsSync(
  process.env.BASE_FONT_PATH ??
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
);

describe("hidden marks", () => {
  it("are the same each time, and differ by person, item, font and picture", () => {
    expect(personMark(key, "bob")).toEqual(personMark(key, "bob"));
    expect(personMark(key, "bob")).not.toEqual(personMark(key, "carol"));
    expect(personMark(key, "bob")).not.toEqual(
      personMark(Buffer.alloc(32, 8), "bob"),
    );
    const m = personMark(key, "bob");
    expect(letterSigns(m, "sans")).not.toEqual(letterSigns(m, "serif"));
    expect(gridSigns(m, 0, 0, 0, 20, 20)).not.toEqual(
      gridSigns(m, 1, 0, 0, 20, 20),
    );
    expect(gridSigns(m, null, 0, 0, 20, 20)).not.toEqual(
      gridSigns(m, 0, 0, 0, 20, 20),
    );
  });

  it("stay as they were made: a change would make earlier leaks untraceable", () => {
    const m = personMark(key, "bob");
    expect(m.toString("hex")).toMatchInlineSnapshot(
      `"77949286e4241ff69573e186e38fab7e945b47e0875658c5482cd2f70f2b679c"`,
    );
    expect(letterSigns(m, "sans").slice(0, 12).join()).toMatchInlineSnapshot(
      `"1,-1,-1,-1,1,1,1,1,-1,-1,1,1"`,
    );
    expect([...gridSigns(m, 2, 300, 7, 12, 1)].join()).toMatchInlineSnapshot(
      `"1,1,1,1,1,1,1,1,-1,-1,-1,1"`,
    );
  });

  it("run on across the edge of a tile", () => {
    const { mark } = people[0];
    const paint = (w: number, h: number, left: number) => {
      const px = Buffer.alloc(w * h * 4, 128);
      for (let i = 3; i < px.length; i += 4) px[i] = 255;
      addPicturePattern(px, w, h, mark, 1, left, 0);
      return px;
    };
    const whole = paint(1024, 64, 0),
      left = paint(512, 64, 0),
      right = paint(512, 64, 512);
    for (let y = 0; y < 64; y++) {
      expect(whole.subarray(y * 4096, y * 4096 + 2048)).toEqual(
        left.subarray(y * 2048, (y + 1) * 2048),
      );
      expect(whole.subarray(y * 4096 + 2048, (y + 1) * 4096)).toEqual(
        right.subarray(y * 2048, (y + 1) * 2048),
      );
    }
    expect(() => addPicturePattern(whole, 8, 8, mark, 1, CELL / 2, 0)).toThrow(
      "grid",
    );
  });

  it("change no pixel by more than two levels", () => {
    const px = Buffer.alloc(256 * 256 * 4);
    for (let i = 0; i < px.length; i++)
      px[i] = i % 4 === 3 ? 255 : (i * 7919) % 251;
    const was = Buffer.from(px);
    addPicturePattern(px, 256, 256, people[0].mark, null, 0, 0);
    let most = 0;
    px.forEach((v, i) => (most = Math.max(most, Math.abs(v - was[i]))));
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(2);
  });

  it.skipIf(!hasFont)(
    "move letters without changing a width, or the shared base font",
    async () => {
      const opentype = fromServer("opentype.js");
      const wawoff2 = fromServer("wawoff2");
      for (const family of ["sans", "serif", "mono"] as const) {
        const base = getBaseFont(family);
        const before = JSON.stringify(
          CHARSET.map((c) => base.charToGlyph(c).path.commands),
        );
        const { woff2, charMap } = await generateSessionFont(
          `widths-${family}`,
          people[3].mark,
          family,
        );
        const font = opentype.parse(
          Uint8Array.from(await wawoff2.decompress(woff2)).buffer,
        );
        const signs = letterSigns(people[3].mark, family),
          shift = Math.round(LETTER_SHIFT * base.unitsPerEm);
        CHARSET.forEach((c, i) => {
          const was = base.charToGlyph(c),
            is = font.charToGlyph(String.fromCodePoint(charMap[c]));
          expect(is.advanceWidth).toBe(was.advanceWidth);
          expect(
            Math.abs(
              is.getBoundingBox().x1 -
                was.getBoundingBox().x1 -
                signs[i] * shift,
            ),
          ).toBeLessThan(2);
          expect(
            Math.abs(
              is.getBoundingBox().y1 -
                was.getBoundingBox().y1 -
                signs[CHARSET.length + i] * shift,
            ),
          ).toBeLessThan(2);
        });
        expect(
          JSON.stringify(CHARSET.map((c) => base.charToGlyph(c).path.commands)),
        ).toBe(before);
      }
    },
  );

  it.skipIf(!hasFont)(
    "fonts made at the same moment are all intact",
    async () => {
      const fonts = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          generateSessionFont(`together-${i}`, people[i].mark),
        ),
      );
      for (const f of fonts)
        expect(f.woff2.toString("latin1", 0, 4)).toBe("wOF2");
    },
  );
});

/** A picture with some shapes and some empty space. */
const drawing = (n: number) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700"><rect width="900" height="700" fill="#e8e2d4"/>` +
        Array.from(
          { length: 40 },
          (_, i) =>
            `<circle cx="${(i * 337 * n) % 900}" cy="${(i * 211 * n) % 700}" r="${10 + ((i * 13) % 50)}" fill="hsl(${i * 40}, 50%, ${30 + (i % 5) * 10}%)"/>`,
        ).join("") +
        "</svg>",
    ),
  )
    .png()
    .toBuffer();
const grey = async (png: Buffer) => {
  const { data, info } = await sharp(png)
    .greyscale()
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};

describe("tracing a picture", () => {
  it("finds the person after a crop, a 50% resize and JPEG 70", async () => {
    const original = await drawing(1);
    const tiles = await Promise.all(
      [
        [0, 0],
        [512, 0],
        [0, 512],
        [512, 512],
      ].map(async ([left, top]) => ({
        left,
        top,
        input: await markTile(
          await sharp(original)
            .extract({
              left,
              top,
              width: Math.min(512, 900 - left),
              height: Math.min(512, 700 - top),
            })
            .png()
            .toBuffer(),
          { mark: people[42].mark, block: 5, left, top },
          "bob@rudrm.test",
        ),
      })),
    );
    const shown = await sharp({
      create: { width: 900, height: 700, channels: 3, background: "#fff" },
    })
      .composite(tiles)
      .png()
      .toBuffer();
    const item = { block: 5, grey: await grey(original) };
    const leaks = await Promise.all([
      sharp(shown).png().toBuffer(),
      sharp(shown).resize(450).jpeg({ quality: 70 }).toBuffer(),
      sharp(shown)
        .extract({ left: 203, top: 91, width: 520, height: 480 })
        .jpeg({ quality: 70 })
        .toBuffer(),
    ]);
    for (const leak of leaks) {
      const evidence = await pictureEvidence(await grey(leak), item);
      const found = bestMatch([evidence!], people)!;
      expect(found.id).toBe("person-42");
      expect(found.chance).toBeLessThan(1e-4);
    }
  }, 240_000);

  it("names nobody in an unmarked copy, or in another picture", async () => {
    const original = await drawing(1);
    const item = { block: 5, grey: await grey(original) };
    for (const leak of [original, await drawing(3)]) {
      const evidence = await pictureEvidence(await grey(leak), item);
      const found = evidence && bestMatch([evidence], people);
      expect(found?.chance ?? 1).toBeGreaterThan(1e-4);
    }
  }, 240_000);

  it("finds a tile cut from an even grid, where many places look alike", async () => {
    const original = makePng(1200, 800);
    const tile = await markTile(
      await sharp(original)
        .extract({ left: 512, top: 0, width: 512, height: 512 })
        .png()
        .toBuffer(),
      { mark: people[42].mark, block: null, left: 512, top: 0 },
      "bob@rudrm.test",
    );
    const evidence = await pictureEvidence(await grey(tile), {
      block: null,
      grey: await grey(original),
    });
    const found = bestMatch([evidence!], people)!;
    expect(found.id).toBe("person-42");
    expect(found.chance).toBeLessThan(1e-4);
  });

  it("the false-match chance holds for people whose mark isn't there", () => {
    // Uneven evidence, as real letters give: a few signs count for most of it.
    const values = Float64Array.from(
      { length: 188 },
      (_, i) => 1 / (1 + (i % 47)),
    );
    const strangers = Array.from({ length: 20_000 }, (_, i) =>
      personMark(key, `stranger-${i}`),
    );
    const over = strangers.filter(
      (mark) =>
        bestMatch(
          [{ values, signsFor: (m) => letterSigns(m, "sans") }],
          [{ id: "x", mark }],
        )!.chance < 0.01,
    ).length;
    expect(over).toBeLessThan(20_000 * 0.01);
    expect(chanceOf(5, 200)).toBeCloseTo(200 * chanceOf(5, 1), 10);
    expect(bestMatch([], people)).toBeNull();
  });
});

describe("reading the Morse", () => {
  const lines = async (
    ink: string,
    paper: string,
    number: string,
    code: string,
  ) => {
    const strips = [morseStrip(number, ink, 0), morseStrip(code, ink, 1)];
    const rows = Array.from({ length: 8 }, (_, i) => {
      const { url, width } = strips[i % 2];
      const rects = decodeURIComponent(url)
        .match(/<rect[^>]*>/g)!
        .map((r) => r.match(/x="(\d+)" y="\d+" width="(\d+)"/)!);
      return Array.from({ length: 3 }, (_, k) =>
        rects
          .map(
            ([, x, w]) =>
              `<rect x="${Number(x) + k * width}" y="${i * 30 + 28}" width="${w}" height="1.2"/>`,
          )
          .join(""),
      ).join("");
    });
    return grey(
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="796" height="250"><rect width="796" height="250" fill="${paper}"/><g transform="translate(40 0)" fill="${ink}">${rows.join("")}</g></svg>`,
        ),
      )
        .png()
        .toBuffer(),
    );
  };
  it("reads number and code in the light and the dark theme", async () => {
    for (const [ink, paper] of [
      ["rgba(17,17,17,0.38)", "#fff"],
      ["rgba(242,242,238,0.38)", "#1b1b19"],
    ]) {
      expect(
        readMorse(await lines(ink, paper, "4821937", "301544")),
      ).toMatchObject({ userNumber: "4821937", viewCode: "301544" });
    }
  });
  it("reads nothing where there is nothing", async () => {
    expect(readMorse(await grey(await drawing(2)))).toMatchObject({
      userNumber: null,
      viewCode: null,
    });
  });
});

describe("reading the side strips", () => {
  /** Both sides of an item, drawn from the viewer's own tile: the left one upside down. */
  async function sides(userNumber: string, viewCode: string, theme: 0 | 1 = 0) {
    const tiles = [
      ...watermarkStyle({ userNumber, viewCode }).matchAll(
        /url\("data:image\/svg\+xml,(%3Csvg[^"]*%3Ccircle[^"]*)"\)/g,
      ),
    ];
    const tile = decodeURIComponent(tiles[theme]![1]!);
    const height = Number(tile.match(/height="(\d+)"/)![1]);
    const inner = tile.replace(/^<svg[^>]*>|<\/svg>$/g, "");
    const column = Array.from(
      { length: 4 },
      (_, i) => `<g transform="translate(0 ${i * height})">${inner}</g>`,
    ).join("");
    const paper = theme ? "#1b1b19" : "#fff";
    return grey(
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="${3 * height}"><rect width="300" height="${3 * height}" fill="${paper}"/>` +
            `<g transform="translate(21 ${3 * height}) rotate(180)">${column}</g><g transform="translate(279 0)">${column}</g></svg>`,
        ),
      )
        .png()
        .toBuffer(),
    );
  }

  it("reads number and code in the light and the dark theme", async () => {
    for (const theme of [0, 1] as const) {
      expect(
        readSides(await sides("4821937", "301544", theme), null),
      ).toMatchObject({ userNumber: "4821937", viewCode: "301544" });
    }
  });

  it("reads nothing from a blank page, or from one too small to make out", async () => {
    const blank = {
      data: new Uint8Array(200 * 400).fill(255),
      width: 200,
      height: 400,
    };
    expect(readSides(blank, null)).toMatchObject({ userNumber: null });
    expect(readSides(blank, { scale: 0.5, top: 0, bottom: 100 })).toMatchObject(
      { userNumber: null, seen: 0 },
    );
  });
});

describe("tracing text", () => {
  const WORDS = (
    "the quick brown fox jumps over a lazy dog while seven wizards quietly mix black potions " +
    "for hungry judges who weigh every small detail of our report before they sign it off today"
  ).split(" ");
  /** Lines of different words, so that a run of five is found in one place only. */
  const lines = Array.from({ length: 24 }, (_, i) =>
    Array.from(
      { length: 9 },
      (_, k) => WORDS[(i * 7 + k * (1 + (i % 5))) % WORDS.length]!,
    ),
  );
  const words = lines
    .flat()
    .map((text) => ({ text, family: "sans" as const, skip: false }));

  /** The lines as the viewer would draw them for `mark`: every letter moved as the session font moves it. */
  async function page(mark: Buffer | null) {
    const font = getBaseFont("sans");
    const size = 32,
      em = font.unitsPerEm;
    const signs = mark && letterSigns(mark, "sans");
    const paths = lines.map((line, row) => {
      let x = 20;
      const y = 60 + row * 61;
      return [...line.join(" ")]
        .map((c) => {
          const glyph = font.charToGlyph(c);
          const i = CHARSET.indexOf(c);
          const dx = signs && i >= 0 ? signs[i]! * LETTER_SHIFT * size : 0;
          const dy =
            signs && i >= 0
              ? -signs[CHARSET.length + i]! * LETTER_SHIFT * size
              : 0;
          const path =
            c === " "
              ? ""
              : `<path d="${glyph.getPath(x + dx, y + dy, size).toPathData(3)}"/>`;
          x += (glyph.advanceWidth! / em) * size;
          return path;
        })
        .join("");
    });
    return grey(
      await sharp(
        Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="${lines.length * 61 + 60}">` +
            `<rect width="100%" height="100%" fill="#fff"/><g fill="#111">${paths.join("")}</g></svg>`,
        ),
      )
        .png()
        .toBuffer(),
    );
  }

  it.skipIf(!hasFont)(
    "finds the person from the letters' places",
    async () => {
      const found = await textEvidence(await page(people[1]!.mark), words);
      expect(found.letters).toBeGreaterThan(500);
      const best = bestMatch(found.evidence, people);
      expect(best?.id).toBe(people[1]!.id);
      expect(best!.chance).toBeLessThan(1e-4);
    },
    240_000,
  );

  it.skipIf(!hasFont)(
    "names nobody for unmoved letters or for other words",
    async () => {
      const plain = bestMatch(
        (await textEvidence(await page(null), words)).evidence,
        people,
      );
      expect(plain === null || plain.chance > 1e-4).toBe(true);
      const other = words.map((w) => ({ ...w, text: "zz" }));
      expect(
        (await textEvidence(await page(people[1]!.mark), other)).letters,
      ).toBe(0);
      const blank = {
        data: new Uint8Array(100 * 100).fill(255),
        width: 100,
        height: 100,
      };
      expect(await textEvidence(blank, words)).toEqual({
        evidence: [],
        letters: 0,
      });
    },
    240_000,
  );
});

describe("what a trace concludes", () => {
  const mark = (
    status: "issued" | "not-issued" | "number-only" | "none",
    userId: string | null = "bob",
  ) => ({ status, userId, userNumber: null, viewCode: null });
  const none = mark("none", null);
  it.each([
    ["hidden mark alone", "bob", [none, none], "strong", "bob"],
    [
      "hidden mark and matching pair",
      "bob",
      [mark("issued"), mark("issued")],
      "strong",
      "bob",
    ],
    [
      "hidden mark, visible ones altered",
      "bob",
      [mark("not-issued", "carol"), none],
      "strong",
      "bob",
    ],
    ["matching pair alone", null, [mark("issued"), none], "good", "bob"],
    ["number without a code", null, [mark("number-only"), none], "weak", "bob"],
    [
      "a pair we never issued",
      null,
      [mark("not-issued"), none],
      "altered-or-fake",
      null,
    ],
    [
      "a valid pair over another's hidden mark",
      "carol",
      [mark("issued"), none],
      "conflicting",
      null,
    ],
    [
      "two people's pairs",
      null,
      [mark("issued"), mark("issued", "carol")],
      "conflicting",
      null,
    ],
    [
      "one pair of ours and one that isn't",
      null,
      [mark("issued"), mark("not-issued")],
      "conflicting",
      null,
    ],
    ["nothing", null, [none, none], "inconclusive", null],
  ] as const)("%s", (_, hidden, visible, verdict, userId) => {
    expect(weigh(hidden, [...visible])).toMatchObject({ verdict, userId });
  });

  it("leaves letters drawn in a changed shape out of the measuring", () => {
    const rt = {
      b: "p",
      t: "one two three four",
      m: [
        [4, 7, "b"],
        [8, 13, "f:mono"],
        [14, 18, "u"],
      ] as [number, number, string][],
    };
    expect(wordsOf(rt)).toEqual([
      { text: "one", family: "sans", skip: false },
      { text: "two", family: "sans", skip: true },
      { text: "three", family: "mono", skip: false },
      { text: "four", family: "sans", skip: false },
    ]);
    expect(wordsOf({ b: "h2", t: "Title", m: [] })[0].skip).toBe(true);
  });
});

describe("the tracer's process", () => {
  it("reads a picture, refuses what isn't one, and is ended when it takes too long", async () => {
    const cwd = vi
      .spyOn(process, "cwd")
      .mockReturnValue(fileURLToPath(new URL("../../server", import.meta.url)));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const ms = TRACE_LIMITS.ms;
    try {
      const leak = await drawing(1);
      expect(
        await runTracer(
          leak,
          { kind: "read" },
          { left: 0.1, top: 0.1, width: 0.5, height: 0.5 },
        ),
      ).toMatchObject({
        morse: { userNumber: null },
        sides: { userNumber: null },
      });
      await expect(
        runTracer(leak.subarray(0, 300), { kind: "read" }),
      ).rejects.toMatchObject({ statusCode: 400 });
      // 100 million pixels in a small file.
      const huge = await sharp({
        create: {
          width: 10_000,
          height: 10_000,
          channels: 3,
          background: "#fff",
        },
      })
        .png()
        .toBuffer();
      await expect(runTracer(huge, { kind: "read" })).rejects.toMatchObject({
        statusCode: 400,
      });
      TRACE_LIMITS.ms = 20;
      await expect(runTracer(leak, { kind: "read" })).rejects.toMatchObject({
        statusCode: 504,
      });
    } finally {
      TRACE_LIMITS.ms = ms;
      cwd.mockRestore();
      log.mockRestore();
    }
  });
});
