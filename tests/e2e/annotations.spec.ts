/**
 * @module tests/e2e/annotations.spec
 *
 * A viewer's private annotations in a real Chrome/Edge (site/verify/test-plan.md
 * phase 19, P19-20 to P19-31): every tool, saving and coming back, leaving the
 * window in the middle of a note, two window sizes, clips and shares unchanged,
 * printing with and without them.
 *
 * The viewer draws in closed shadow roots, which Playwright can't see into, so
 * each page records them as they are made (`watch`).
 *
 * Runs with `npm run test:e2e` in tests/. In the selectors below, `.text[class*=c-]` is a note's
 * or label's text (`c-` is its color class), `.tint` a highlight, `.ann-space` inserted blank space,
 * `.grip` the handle that resizes such a space, and `[data-segment-index]` a paragraph of the item.
 */
import type { Page } from "@playwright/test";
import { emails, fixture, http } from "../lib/drm.mjs";
import { api, expect, psql, shot, test } from "./fixtures";

/** A rectangle in viewport coordinates, as the mouse helpers use. */
type Box = { x: number; y: number; width: number; height: number };

/**
 * Create an item as alice, addressed to bob on Tier D.
 * Called by: each test in this file.
 * @param file - fixture in tests/manual/fixtures
 * @param policy - fields to add to the Tier D policy
 * @param overrides - other fields of the request body
 * @returns the item's id
 */
async function make(file = "text-basic.json", policy = {}, overrides = {}) {
  const res = await http(
    "alice",
    "POST",
    "/api/content",
    fixture(file, {
      title: `Annotations ${Date.now()}`,
      policies: [
        {
          tier: "D",
          canView: true,
          canShare: true,
          canClipWord: true,
          ...policy,
        },
      ],
      recipients: [{ email: emails.bob(), allowedTiers: ["D"] }],
      allowedTiers: ["D"],
      ...overrides,
    }),
  );
  expect(res.status, JSON.stringify(res.data)).toBe(200);
  return res.data.id as string;
}

/**
 * Record closed shadow roots, and stop print dialogs. Before the first goto.
 * Called by: open(). In the page it defines `all(selector)`, which queries every live recorded
 * root, and `prints`, a snapshot of what was on the page at each window.print().
 */
const watch = (page: Page) =>
  page.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    w.prints = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
    w.all = (sel: string) => {
      w.roots = w.roots.filter((r: ShadowRoot) => r.host.isConnected);
      return w.roots.flatMap((r: ShadowRoot) => [...r.querySelectorAll(sel)]);
    };
    window.print = () =>
      w.prints.push({
        notes: w.all(".text[class*=c-]").map((e: Element) => e.textContent),
        spaces: w.all(".ann-space").length,
        tools: w.all(".grip").length,
        dialogs: document.querySelectorAll("[role=dialog]").length,
      });
  });

/**
 * Open the viewer with its shadow roots recorded, and wait for the content.
 * Called by: each test in this file.
 */
async function open(page: Page, id: string) {
  await watch(page);
  await page.goto(`/viewer/${id}`);
  await rendered(page);
}
/** Wait for the item's content and for the Annotate button. Called by: open(), and after each reload. */
const rendered = (page: Page) =>
  expect
    .poll(() => count(page, "[data-segment-index], .pic"))
    .toBeGreaterThan(0)
    .then(() =>
      expect(page.getByRole("button", { name: "Annotate" })).toBeEnabled(),
    );
/** Number of elements that match in the recorded shadow roots. Called by: the tests and helpers here. */
const count = (page: Page, sel: string) =>
  page.evaluate((s) => (window as any).all(s).length as number, sel);
/** The texts of all notes, labels and spaces, sorted. Called by: the tests in this file. */
const texts = (page: Page) =>
  page.evaluate(
    () =>
      (window as any)
        .all(".text[class*=c-]")
        .map((e: Element) => e.textContent)
        .sort() as string[],
  );
/**
 * Where the nth match in the recorded shadow roots is. Called by: the tests and helpers here.
 * @param sel - CSS selector
 * @param n - index among the matches
 */
const box = (page: Page, sel: string, n = 0) =>
  page.evaluate(
    ([s, i]) => {
      const r = (window as any).all(s)[i as number].getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    },
    [sel, n] as const,
  ) as Promise<Box>;
/** A button of the annotation toolbar, which is outside the shadow roots. Called by: the tests here. */
const tool = (page: Page, name: string) =>
  page
    .getByRole("toolbar", { name: "Annotation tools" })
    .getByRole("button", { name, exact: true });
/** Wait for the toolbar to say that everything is saved. Called by: the tests in this file. */
const saved = (page: Page) =>
  expect(page.locator(".ann-bar [role=status]")).toHaveText("Saved");
/**
 * Press at one point, move to another by way of the middle, and release.
 * Called by: selectIn(), and the drawing, moving, erasing and clip steps.
 */
const drag = async (page: Page, a: [number, number], b: [number, number]) => {
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
  await page.mouse.move(...b, { steps: 4 });
  await page.mouse.up();
};
/**
 * Select across the start of paragraph `n`.
 * Called by: the tests in this file, before using a tool that needs a selection.
 * @param n - index of the paragraph
 * @param from - start, in pixels from the paragraph's left edge
 * @param to - end, in pixels from the paragraph's left edge
 */
const selectIn = async (page: Page, n: number, from = 5, to = 160) => {
  const p = await box(page, "[data-segment-index]", n);
  await drag(page, [p.x + from, p.y + 14], [p.x + to, p.y + 14]);
};
/**
 * Type in the editor that just opened, and close it.
 * Called by: the tests in this file, after a tool that opens an editor.
 * @param close - false leaves the editor open, for the tests that interrupt someone mid-note
 */
const write = async (page: Page, text: string, close = true) => {
  await expect.poll(() => count(page, "textarea")).toBe(1);
  await page.keyboard.type(text);
  if (close) {
    await page.keyboard.press("Escape");
    await expect.poll(() => count(page, "textarea")).toBe(0);
  }
};
/** The item's own text in the DOM (scrambled), by paragraph. Called by: test P19-20 to P19-24. */
const segmentTexts = (page: Page) =>
  page.evaluate(
    () =>
      (window as any)
        .all("[data-segment-index]")
        .map((e: Element) => e.textContent) as string[],
  );

test("P19-20 to P19-24 mark up a text, and find it again", async ({
  as,
  problems,
}, testInfo) => {
  const id = await make(
    "text-basic.json",
    {},
    { metadata: [{ tag: "Project", value: "Falcon" }] },
  );
  const bob = await as("bob");
  await open(bob, id);
  const plain = await segmentTexts(bob);

  // P4-14: the user number rings the text, on all four sides of its frame.
  const frame = await box(bob, ".wm");
  const [left, right, top, bottom] = [
    await box(bob, ".wm-left"),
    await box(bob, ".wm-right"),
    await box(bob, ".wm-top"),
    await box(bob, ".wm-bottom"),
  ];
  const text = await box(bob, ".wm-body");
  expect(top.y, "top strip").toBeCloseTo(frame.y, 0);
  expect(bottom.y + bottom.height, "bottom strip").toBeCloseTo(
    frame.y + frame.height,
    0,
  );
  expect(
    top.y + top.height,
    "the top strip is clear of the text",
  ).toBeLessThanOrEqual(text.y);
  expect(
    bottom.y,
    "the bottom strip is clear of the text",
  ).toBeGreaterThanOrEqual(text.y + text.height);
  expect(top.x, "the ring closes at the corners").toBeCloseTo(
    left.x + left.width,
    0,
  );
  expect(top.x + top.width, "the ring closes at the corners").toBeCloseTo(
    right.x,
    0,
  );

  await test.step("P19-20 highlight, underline, callout and margin notes on a selection", async () => {
    await bob.getByRole("button", { name: "Annotate" }).click();
    const bar = bob.getByRole("toolbar", { name: "Annotation tools" });
    await expect(bar).toBeVisible();
    expect(
      (await bar.boundingBox())!.y,
      "the annotation bar is below the metadata",
    ).toBeGreaterThanOrEqual(
      await bob
        .locator(".viewer-meta")
        .boundingBox()
        .then((m) => m!.y + m!.height),
    );
    expect(
      await bar.locator("button:not([title])").allTextContents(),
      "buttons without a tooltip",
    ).toEqual([]);
    await selectIn(bob, 0);
    await tool(bob, "Highlight").click();
    await expect.poll(() => count(bob, ".tint")).toBe(1);
    // Highlighting goes on with the next selection.
    await selectIn(bob, 1);
    await expect.poll(() => count(bob, ".tint")).toBe(2);
    await tool(bob, "blue").click();
    await expect
      .poll(
        () => count(bob, ".tint.c-amber"),
        "a new color is for what comes next",
      )
      .toBe(2);
    await tool(bob, "Underline").click();
    await selectIn(bob, 2);
    await expect.poll(() => count(bob, "path.c-blue")).toBe(1);

    await tool(bob, "Select").click();
    await selectIn(bob, 3, 5, 90);
    await tool(bob, "Callout").click();
    await write(bob, "Slower here");
    await selectIn(bob, 1);
    await tool(bob, "Right note").click();
    await write(bob, "Ask Dana about this");
    await tool(bob, "Left note").click();
    const p = await box(bob, "[data-segment-index]", 0);
    await bob.mouse.click(p.x + 300, p.y + 14);
    await write(bob, "Cue 12");
    await expect
      .poll(() => texts(bob))
      .toEqual(["Ask Dana about this", "Cue 12", "Slower here"]);
    const sheet = await box(bob, ".sheet");
    const notes = [await box(bob, ".note", 0), await box(bob, ".note", 1)].sort(
      (a, b) => a.x - b.x,
    );
    expect(notes[0]!.x - sheet.x, "in the left margin").toBeLessThan(40);
    expect(
      sheet.x + sheet.width - notes[1]!.x - notes[1]!.width,
      "in the right margin",
    ).toBeLessThan(40);
  });

  await test.step("P19-21 blank space between lines, in whole lines, with text in it", async () => {
    const before = await box(bob, "[data-segment-index]", 2);
    await tool(bob, "Insert space").click();
    await bob.mouse.click(before.x + 200, before.y + 2);
    await expect.poll(() => count(bob, ".ann-space")).toBe(1);
    await write(bob, "Blocking: cross left");
    const p = await box(bob, "[data-segment-index]", 2);
    const line = (await box(bob, "[data-segment-index]", 3)).height; // at the same scale
    expect(p.height / line).toBeCloseTo(4, 1); // three blank lines and its own
    expect(
      await segmentTexts(bob),
      "nothing is added to the item's own text",
    ).toEqual(plain);
  });

  await test.step("P19-22 undo and redo", async () => {
    await bob.keyboard.press("Control+z"); // the text
    await bob.keyboard.press("Control+z"); // the space
    await expect.poll(() => count(bob, ".ann-space")).toBe(0);
    await bob.keyboard.press("Control+y");
    await bob.keyboard.press("Control+y");
    await expect.poll(() => texts(bob)).toContain("Blocking: cross left");
    await saved(bob);
    await shot(bob, testInfo, "p19-text-tools");
  });

  await test.step("P19-23 reload, and another window size: everything is on the same words", async () => {
    /** Where a highlight, a label and a space are, as fractions of the sheet, so that sizes compare. */
    const where = async (page: Page) => {
      const s = await box(page, ".sheet");
      const rel = (b: Box) => [(b.x - s.x) / s.width, (b.y - s.y) / s.height];
      return [
        ...rel(await box(page, ".tint")),
        ...rel(await box(page, ".label")),
        ...rel(await box(page, ".ann-space")),
      ];
    };
    const wide = await where(bob);
    const all = await texts(bob);
    await bob.reload();
    await rendered(bob);
    await expect.poll(() => texts(bob)).toEqual(all);
    (await where(bob)).forEach((v, i) => expect(v).toBeCloseTo(wide[i]!, 2));
    await bob.setViewportSize({ width: 620, height: 900 });
    await expect
      .poll(async () => (await box(bob, ".sheet")).width)
      .toBeLessThan(620);
    (await where(bob)).forEach((v, i) => expect(v).toBeCloseTo(wide[i]!, 2));
    await bob.setViewportSize({ width: 1280, height: 900 });
  });

  await test.step("P19-24 nobody else sees them", async () => {
    const alice = await as("alice");
    await open(alice, id);
    expect(await texts(alice)).toEqual([]);
    expect(await count(alice, ".tint, .ann-space")).toBe(0);
    await expect
      .poll(() => alice.evaluate(() => document.body.innerText))
      .not.toContain("Dana");
  });
  expect(problems).toEqual([]);
});

test("P19-20 a black and white bubble in a margin", async ({
  as,
  problems,
}) => {
  const id = await make("text-basic.json");
  const bob = await as("bob");
  await open(bob, id);
  await bob.getByRole("button", { name: "Annotate" }).click();
  await tool(bob, "black and white").click();
  await selectIn(bob, 1);
  await tool(bob, "Right note").click();
  await write(bob, "Plain note");
  await saved(bob);
  const look = () =>
    bob.evaluate(() => {
      const css = getComputedStyle((window as any).all(".note")[0]);
      return [css.color, css.backgroundColor];
    });
  await bob.emulateMedia({ colorScheme: "light" });
  await expect
    .poll(look, "black on white")
    .toEqual(["rgb(0, 0, 0)", "rgb(255, 255, 255)"]);
  await bob.evaluate(() =>
    document.documentElement.classList.add("rudrm-dark"),
  );
  await expect
    .poll(look, "white on black in the dark theme")
    .toEqual(["rgb(255, 255, 255)", "rgb(0, 0, 0)"]);
  expect(problems).toEqual([]);
});

test("P19-25 clips and shares cover the same text with annotations and space in it", async ({
  as,
  problems,
}) => {
  const id = await make();
  const bob = await as("bob");
  await open(bob, id);
  const ranges: any[] = [];
  await bob.route("**/api/clip", async (r) => {
    ranges.push(r.request().postDataJSON().range);
    await r.continue();
  });
  /** Clip the same words to Word; the route above records the range that was asked for. */
  const clip = async () => {
    // From inside paragraph 2 to inside paragraph 3, across the inserted space.
    const a = await box(bob, "[data-segment-index]", 1);
    const b = await box(bob, "[data-segment-index]", 2);
    await drag(bob, [a.x + 80, a.y + 14], [b.x + 120, b.y + b.height - 14]);
    await bob.getByRole("button", { name: "Copy to…" }).click();
    await bob.getByRole("menuitem", { name: "Word" }).click();
    await expect(bob.getByText(/Ready to insert/)).toBeVisible();
    await bob.mouse.click(5, 500);
  };
  await clip();
  await bob.getByRole("button", { name: "Annotate" }).click();
  await selectIn(bob, 1);
  await tool(bob, "Highlight").click();
  await tool(bob, "Select").click();
  await selectIn(bob, 2);
  await tool(bob, "Callout").click();
  await write(bob, "A long label over the text");
  const p = await box(bob, "[data-segment-index]", 2);
  await tool(bob, "Insert space").click();
  await bob.mouse.click(p.x + 200, p.y + 2);
  await write(bob, "In the space");
  await expect.poll(() => count(bob, ".ann-space")).toBe(1);
  await saved(bob);
  await bob.getByRole("button", { name: "Annotate" }).click();
  await clip();
  expect(ranges).toHaveLength(2);
  expect(ranges[0]).toMatchObject({
    kind: "range",
    startIndex: 1,
    endIndex: 2,
  });
  expect(ranges[1]).toEqual(ranges[0]);
  expect(problems).toEqual([]);
});

test("P19-26 and P19-27 leaving the window, and access ending, in the middle of a note", async ({
  as,
  problems,
}) => {
  const id = await make();
  const bob = await as("bob");
  await open(bob, id);
  await bob.getByRole("button", { name: "Annotate" }).click();

  await test.step("P19-26 the page goes blank, and the note is kept", async () => {
    await selectIn(bob, 0);
    await tool(bob, "Right note").click();
    await write(bob, "Half a sent", false);
    await bob.evaluate(() => window.dispatchEvent(new Event("blur")));
    expect(
      await count(bob, ".text[class*=c-], .ann-host, [data-segment-index]"),
    ).toBe(0);
    await bob.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => texts(bob)).toEqual(["Half a sent"]);
    await saved(bob);
  });

  await test.step("P19-27 a revoke wipes the page, but the last words are saved", async () => {
    await selectIn(bob, 1);
    await tool(bob, "Right note").click();
    await write(bob, "Last words", false);
    const lic = psql(
      `select id from licenses where content_id = '${id}' order by issued_at desc limit 1`,
    );
    expect(
      (await http("alice", "POST", `/api/license/${lic}/revoke`, {})).status,
    ).toBe(200);
    await expect(
      bob.getByRole("heading", { name: "This item is closed" }),
    ).toBeVisible();
    await expect(
      bob.getByText(/Your annotations are kept until/),
    ).toBeVisible();
    expect(await count(bob, ".text[class*=c-], .ann-host, li")).toBe(0);
    await bob.reload();
    await rendered(bob);
    await expect.poll(() => texts(bob)).toEqual(["Half a sent", "Last words"]);
  });
  expect(problems).toEqual([]);
});

test("P19-28 offline: it says so, keeps trying, and a deletion isn't lost with an answer", async ({
  as,
}) => {
  const id = await make();
  const bob = await as("bob", { quiet: true });
  await open(bob, id);
  await bob.getByRole("button", { name: "Annotate" }).click();
  // The first save reaches the server, but its answer is lost; then the network is gone.
  let saves = 0;
  await bob.route("**/api/annotations", async (r) => {
    if (++saves === 1) await r.fetch();
    await r.abort();
  });
  await selectIn(bob, 0);
  await tool(bob, "Right note").click();
  await write(bob, "Gone again");
  await expect(bob.locator(".ann-bar [role=status]")).toHaveText(
    /Trying again/,
  );
  expect(
    psql(
      `select count(*) from annotations a join annotation_layers l on l.id = a.layer_id where l.content_id = '${id}'`,
    ),
  ).toBe("2"); // it and its margin
  await bob.keyboard.press("Control+z");
  await expect.poll(() => texts(bob)).toEqual([]);
  await bob.unroute("**/api/annotations");
  await expect(bob.locator(".ann-bar [role=status]")).not.toHaveText(
    /Saving|Trying/,
    { timeout: 15_000 },
  );
  await bob.reload();
  await rendered(bob);
  expect(await texts(bob)).toEqual([]);
});

test("P19-28 draw, move and erase", async ({ as, problems }, testInfo) => {
  const bob = await as("bob");
  await open(bob, await make());
  await bob.getByRole("button", { name: "Annotate" }).click();
  const p = await box(bob, "[data-segment-index]", 0);
  const q = await box(bob, "[data-segment-index]", 3);
  /** A point relative to the first paragraph. */
  const at = (dx: number, dy: number): [number, number] => [p.x + dx, p.y + dy];
  let n = 0;
  for (const [name, a, b] of [
    ["Pen", at(500, 0), at(620, 30)],
    ["Arrow", at(400, 150), at(300, 90)],
    ["Circle", at(10, 60), at(120, 95)],
    ["Box", at(200, 170), at(330, 210)],
  ] as const) {
    await tool(bob, name).click();
    await drag(bob, a, b);
    n++;
    await expect.poll(() => count(bob, "path[class^='c-amber']")).toBe(n);
  }
  await tool(bob, "Callout").click();
  await bob.mouse.click(q.x + 420, q.y + 10);
  await write(bob, "Point here");
  const label = await box(bob, ".label");
  await drag(bob, [label.x + 30, label.y + 12], [label.x + 90, label.y + 52]);
  await expect
    .poll(async () => Math.round((await box(bob, ".label")).x - label.x))
    .toBe(60);
  await shot(bob, testInfo, "p19-drawing");
  await tool(bob, "Eraser").click();
  await drag(bob, at(380, 150), at(330, 95)); // over the arrow
  await expect.poll(() => count(bob, "path[class^='c-amber']")).toBe(n); // one gone, the callout's arrow came
  await bob.keyboard.press("Control+z");
  await expect.poll(() => count(bob, "path[class^='c-amber']")).toBe(n + 1);
  await saved(bob);

  // The list finds them, and Delete all removes them for good.
  await tool(bob, "List (5)").click();
  await expect.poll(() => count(bob, "ol button")).toBe(5);
  await tool(bob, "Delete all…").click();
  await bob
    .getByRole("dialog")
    .getByRole("button", { name: "Delete all" })
    .click();
  await expect.poll(() => count(bob, ".label, path[class^='c-amber']")).toBe(0);
  await bob.reload();
  await rendered(bob);
  expect(await count(bob, ".label")).toBe(0);
  expect(problems).toEqual([]);
});

test("P19-28 a picture: drawing on it, a callout, a margin note", async ({
  as,
  problems,
}, testInfo) => {
  const bob = await as("bob");
  await open(bob, await make("image-basic.json"));
  await bob.getByRole("button", { name: "Annotate" }).click();
  await tool(bob, "Circle").click();
  let pic = await box(bob, ".pic");
  const top = 100; // clear of the toolbar, which stays in view
  await drag(bob, [pic.x + 40, pic.y + top], [pic.x + 160, pic.y + top + 80]);
  await expect.poll(() => count(bob, "path.c-amber")).toBe(1);
  await tool(bob, "Callout").click();
  pic = await box(bob, ".pic");
  await bob.mouse.click(pic.x + 260, pic.y + 330);
  await write(bob, "This corner");
  await tool(bob, "Left note").click();
  pic = await box(bob, ".pic");
  await bob.mouse.click(pic.x + 60, pic.y + 300);
  await write(bob, "Beside it");
  await expect.poll(() => texts(bob)).toEqual(["Beside it", "This corner"]);
  await saved(bob);
  /** Offsets of the circle and the label from the picture, in whole pixels. */
  const relative = async () => {
    const [c, l, p] = [
      await box(bob, "path.c-amber"),
      await box(bob, ".label"),
      await box(bob, ".pic"),
    ];
    return [c.x - p.x, c.y - p.y, l.x - p.x, l.y - p.y].map(Math.round);
  };
  const before = await relative();
  await shot(bob, testInfo, "p19-picture");
  await bob.reload();
  await rendered(bob);
  await expect.poll(() => texts(bob)).toEqual(["Beside it", "This corner"]);
  expect(await relative()).toEqual(before);
  expect(problems).toEqual([]);
});

test("P19-29 the creator turns annotating off: they stay, read-only", async ({
  as,
  problems,
}) => {
  const id = await make();
  const bob = await as("bob");
  await open(bob, id);
  await bob.getByRole("button", { name: "Annotate" }).click();
  await selectIn(bob, 0);
  await tool(bob, "Right note").click();
  await write(bob, "Mine");
  await saved(bob);
  const alice = await as("alice");
  await alice.goto("/content");
  expect(
    (
      await api(alice, `/api/content/${id}`, {
        method: "PATCH",
        body: { policies: [{ tier: "D", canView: true, canAnnotate: false }] },
      })
    ).status,
  ).toBe(200);
  await bob.reload();
  await rendered(bob);
  expect(await texts(bob)).toEqual(["Mine"]);
  await bob.getByRole("button", { name: "Annotate" }).click();
  await expect(
    bob.getByText("The owner has turned off annotating."),
  ).toBeVisible();
  await expect(tool(bob, "Highlight")).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("P19-30 printing asks whether to include them", async ({
  as,
  problems,
}) => {
  const id = await make("text-basic.json", { canRequestPrint: true });
  const bob = await as("bob");
  await open(bob, id);
  await bob.getByRole("button", { name: "Annotate" }).click();
  await selectIn(bob, 0);
  await tool(bob, "Right note").click();
  await write(bob, "For the printer");
  const p = await box(bob, "[data-segment-index]", 1);
  await tool(bob, "Insert space").click();
  await bob.mouse.click(p.x + 200, p.y + 2);
  await write(bob, "");
  await saved(bob);
  for (const include of [true, false]) {
    const asked = await http("bob", "POST", "/api/print-requests", {
      contentId: id,
      justification: "Rehearsal",
      clean: false,
    });
    expect(asked.status, JSON.stringify(asked.data)).toBe(200);
    expect(
      (
        await http(
          "alice",
          "POST",
          `/api/print-requests/${asked.data.requestId ?? asked.data.id}/decide`,
          { decision: "approve" },
        )
      ).status,
    ).toBe(200);
    await expect(bob.getByText("Print approved").first()).toBeVisible();
    await bob.getByRole("button", { name: "Print…" }).click();
    await bob
      .getByRole("menuitem", { name: "Protected document: print now" })
      .click();
    const dialog = bob.getByRole("dialog", { name: "Print" });
    await expect(dialog.getByLabel("Include my annotations")).toBeChecked();
    if (!include) await dialog.getByLabel("Include my annotations").uncheck();
    await dialog.getByRole("button", { name: "Print", exact: true }).click();
    await expect
      .poll(() => bob.evaluate(() => (window as any).prints.length))
      .toBe(include ? 1 : 2);
    const printed = await bob.evaluate(() => (window as any).prints.at(-1));
    expect(printed).toEqual(
      include
        ? { notes: ["", "For the printer"], spaces: 1, tools: 0, dialogs: 0 }
        : { notes: [], spaces: 0, tools: 0, dialogs: 0 },
    );
    // Back on screen afterwards.
    await expect.poll(() => texts(bob)).toEqual(["", "For the printer"]);
  }
  expect(problems).toEqual([]);
});
