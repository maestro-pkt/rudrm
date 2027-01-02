/**
 * @module tests/e2e/viewer.spec
 *
 * The Tier D viewer (server/app/pages/viewer/[id].vue) in a real Chrome/Edge
 * (site/verify/test-plan.md phase 4 and the viewer rows of phases 7 to 9).
 * Ported from tests/manual/viewer-browser.mjs, which took a content ID; this
 * makes one item of each kind itself. Needs the stack up and seeded.
 *
 * Runs with `npm run test:e2e` in tests/.
 */
import { fixture, http, makePng, textLeft } from "../lib/drm.mjs";
import { expect, shot, test } from "./fixtures";
import type { Page } from "@playwright/test";

/**
 * Create an item as alice.
 * Called by: each test in this file.
 * @param body - the complete POST /api/content body, usually from `fixture()`
 * @returns the item's id
 */
async function create(body: Record<string, unknown>) {
  const res = await http("alice", "POST", "/api/content", body);
  expect(
    res.status,
    `create: HTTP ${res.status} ${JSON.stringify(res.data)}`,
  ).toBe(200);
  return res.data.id as string;
}

/**
 * Open the viewer and wait for the page to render (license, lease and decrypt done).
 * Called by: each test in this file except the Tier E-only one, which never gets a toolbar.
 */
async function openViewer(page: Page, id: string) {
  await page.goto(`/viewer/${id}`);
  await expect(page.locator(".viewer-toolbar")).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForTimeout(500);
}

/**
 * The text lives in a closed shadow root, so "drawn" means its host has height,
 * or the canvas has pixels.
 * Called by: checkBlanking().
 * @returns the text host's height in CSS pixels, and a sampled count of non-transparent canvas pixels
 */
const drawn = (page: Page) =>
  page.evaluate(() => {
    const host = document.querySelector(".viewer-surface > div");
    const c = document.querySelector<HTMLCanvasElement>(
      ".viewer-surface canvas",
    );
    let px = 0;
    if (c && c.width && c.height) {
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      // Alpha bytes only, of every 16th pixel: enough to tell drawn from blank.
      for (let i = 3; i < d.length; i += 64) if (d[i]) px++;
    }
    return { text: host ? host.getBoundingClientRect().height : 0, px };
  });
/** One reading of the surface by `drawn`. */
type Drawn = Awaited<ReturnType<typeof drawn>>;
/** Whether a reading shows any content. Called by: checkBlanking(). */
const isDrawn = (r: Drawn) => r.text > 0 || r.px > 0;

/**
 * P4-09: the page blanks when the window loses focus or the tab is hidden,
 * and comes back by itself when it's in front again.
 * Called by: the text, image and document tests.
 * @param page - a viewer page that has finished rendering
 */
async function checkBlanking(page: Page) {
  /**
   * Poll until the surface is blank (`want` false), or the whole page is back (`want` true: as
   * tall, or as many pixels, as `before`).
   * @param want - whether content should be drawn
   * @param before - the reading to get back to
   * @param ms - how long to try
   * @returns the last reading, whether or not it is the wanted one, so the caller's message can show it
   */
  const until = async (want: boolean, before: Drawn, ms = 5000) => {
    const end = Date.now() + ms;
    const done = (r: Drawn) =>
      want
        ? r.text >= before.text && r.px >= before.px && isDrawn(r)
        : !isDrawn(r);
    let r = await drawn(page);
    while (!done(r) && Date.now() < end) {
      await page.waitForTimeout(100);
      r = await drawn(page);
    }
    return r;
  };
  await page.waitForTimeout(300);
  const before = await drawn(page);
  expect(isDrawn(before), "something is drawn to start with").toBe(true);

  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const blurred = await until(false, before);
  expect(isDrawn(blurred), `blur blanks: ${JSON.stringify(blurred)}`).toBe(
    false,
  );
  await expect(page.locator(".hidden-notice")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const refocused = await until(true, before);
  expect(refocused.text, "focus brings it back").toBeGreaterThanOrEqual(
    before.text,
  );
  expect(refocused.px).toBeGreaterThanOrEqual(before.px);

  /**
   * Headless Chrome never hides a background tab, so play the browser's part: report the tab
   * hidden (or visible) and fire visibilitychange.
   */
  const setHidden = (hide: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => h,
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => (h ? "hidden" : "visible"),
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hide);
  await setHidden(true);
  const away = await until(false, before);
  await setHidden(false);
  const returned = await until(true, before);
  await page.evaluate(() => {
    // The own properties shadowed the prototype's getters: deleting them restores the real ones.
    delete (document as any).hidden;
    delete (document as any).visibilityState;
  });
  expect(isDrawn(away), `tab switch blanks: ${JSON.stringify(away)}`).toBe(
    false,
  );
  expect(returned.text, "returning brings it back").toBeGreaterThanOrEqual(
    before.text,
  );
  expect(returned.px).toBeGreaterThanOrEqual(before.px);
}

/**
 * Toolbar menus: the actions sit under "Copy to…", "Share with…" and "Print…".
 * True if the menu item is off (or the whole menu button is).
 * Called by: the text, image and document tests.
 * @param menu - the menu button's name
 * @param item - the item's name
 */
async function menuItemDisabled(page: Page, menu: string, item: string) {
  const top = page.getByRole("button", { name: menu });
  if (await top.isDisabled()) return true;
  await top.click();
  const off = await page.getByRole("menuitem", { name: item }).isDisabled();
  await page.keyboard.press("Escape");
  return off;
}

/** Open a toolbar menu and choose an item. Called by: the tests that copy to Office. */
async function clickMenuItem(page: Page, menu: string, item: string) {
  await page.getByRole("button", { name: menu }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

/**
 * The item's metadata as the signed-in person's browser gets it.
 * Called by: the image and document tests, to compare the page with the item's policy and tiles.
 */
const meta = (page: Page, id: string) =>
  page.evaluate(async (i) => (await fetch(`/api/content/${i}`)).json(), id);

test.describe("Tier D viewer", () => {
  test("a text item renders, blanks, can't be copied, and clips to Word", async ({
    as,
    problems,
  }, testInfo) => {
    const id = await create(
      fixture("text-clip-d.json", { title: `Viewer text ${Date.now()}` }),
    );
    const page = await as("alice");
    page.on("requestfailed", (r) =>
      problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`),
    );
    await openViewer(page, id);
    await shot(page, testInfo, "viewer");

    await checkBlanking(page);

    // The DOM must never hold readable plaintext: text sits in a closed shadow
    // root as Private Use Area code points, drawn by the per-lease font.
    const domText = await page.evaluate(
      () => document.documentElement.innerText,
    );
    expect(domText, "P4 no plaintext in page DOM text").not.toContain(
      "Viewer paragraph",
    );

    // Copy is blocked: a copy event is canceled before it reaches the clipboard.
    const copyCancelled = await page.evaluate(
      () =>
        !document.dispatchEvent(
          new ClipboardEvent("copy", { bubbles: true, cancelable: true }),
        ),
    );
    expect(copyCancelled, "P4 copy event canceled").toBe(true);

    // Clip the first paragraph only: drag-select inside it, then Copy to Word. Its line is 58px down,
    // under the padding and the strip of user numbers (utils/text-watermark.ts).
    const box = (await page
      .locator(".viewer-surface > div")
      .first()
      .boundingBox())!;
    await page.mouse.move(textLeft(box) + 5, box.y + 58);
    await page.mouse.down();
    await page.mouse.move(textLeft(box) + 200, box.y + 58, { steps: 5 });
    await page.mouse.up();
    await clickMenuItem(page, "Copy to…", "Word");
    const msg = page.locator(".clip-message");
    await msg.filter({ hasText: /Ready|failed/ }).waitFor({ timeout: 10_000 });
    expect(await msg.innerText(), "P7 viewer Copy to Word (selection)").toMatch(
      /^Ready to insert the selected text/,
    );

    // Without a selection: the whole item.
    await page.evaluate(() => document.getSelection()?.removeAllRanges());
    await page.mouse.click(5, 5);
    await clickMenuItem(page, "Copy to…", "Word");
    await msg
      .filter({ hasText: /whole item|failed/ })
      .waitFor({ timeout: 10_000 });
    expect(await msg.innerText(), "P7 viewer Copy to Word (whole)").toContain(
      "the whole item",
    );

    expect(
      await menuItemDisabled(page, "Copy to…", "PowerPoint"),
      "P7 PowerPoint button follows policy (canClipPpt is false for tier D in the fixture)",
    ).toBe(true);

    // P4-05/P4-06: drag-out and the context menu are blocked in the viewer.
    const dragCancelled = await page.evaluate(
      () =>
        !document.dispatchEvent(
          new DragEvent("dragstart", { bubbles: true, cancelable: true }),
        ),
    );
    expect(dragCancelled, "P4-05 dragstart canceled").toBe(true);
    const menuCancelled = await page.evaluate(
      () =>
        !document.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 10,
          }),
        ),
    );
    expect(menuCancelled, "P4-06 contextmenu canceled").toBe(true);

    // P4-07: Ctrl+S / Ctrl+P / Ctrl+X are blocked by the viewer's keydown handler.
    // A real Ctrl+S would offer a save dialog (and download the page); a
    // blocked one must not. Ctrl+P opens the print preview - headless Chrome
    // would hang or auto-print, so assert via the handler's observable effect:
    // dispatching the keydown is canceled and no print-media layout appears.
    for (const key of ["s", "p", "x"]) {
      const canceled = await page.evaluate((k) => {
        const e = new KeyboardEvent("keydown", {
          key: k,
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
        });
        return !document.dispatchEvent(e);
      }, key);
      expect(canceled, `P4-07 Ctrl+${key.toUpperCase()} keydown canceled`).toBe(
        true,
      );
    }

    // P12-25 (automated slice): without an approved print, the print-media
    // rendering is blank - @media print hides .viewer-root unless
    // data-printing is set. Emulate print media and confirm the content
    // surface is hidden (the actual print preview remains a manual check).
    await page.emulateMedia({ media: "print" });
    const printHidden = await page.evaluate(() => {
      const root = document.querySelector(".viewer-root");
      if (!root) return false;
      const cs = getComputedStyle(root);
      return cs.display === "none";
    });
    expect(
      printHidden,
      "P12-25 print media hides the viewer without approval",
    ).toBe(true);
    await page.emulateMedia({ media: null });

    expect(problems, "no console errors").toEqual([]);
  });

  test("P14-10 Copy to Outlook puts only a placeholder and a reference on the clipboard", async ({
    as,
  }) => {
    const body = fixture("text-clip-d.json", {
      title: `Viewer email ${Date.now()}`,
    });
    body.policies.find((p: any) => p.tier === "D").canClipOutlook = true;
    const id = await create(body);
    const page = await as("alice");
    await page.context().grantPermissions(["clipboard-write"]);
    await openViewer(page, id);
    await clickMenuItem(page, "Copy to…", "Outlook email");
    await page
      .locator(".clip-message")
      .filter({ hasText: /Copied|failed/ })
      .waitFor({ timeout: 10_000 });
    // The page may write the clipboard but not read it (Permissions-Policy), so paste it.
    await page.evaluate(() =>
      document.body.appendChild(document.createElement("textarea")).focus(),
    );
    await page.keyboard.press("Control+V");
    const clipboard = await page.locator("body > textarea").inputValue();
    expect(clipboard).toContain(`[RUDRM:${id}:whole]`);
    expect(clipboard).toContain("requires the RUDRM Outlook add-in");
    expect(clipboard, "no plaintext in the email text").not.toContain(
      "paragraph",
    );
  });

  test("P4-11 an image item draws every tile; clips are off for images", async ({
    as,
    problems,
  }, testInfo) => {
    const id = await create(
      fixture("image-basic.json", { title: `Viewer image ${Date.now()}` }),
    );
    const page = await as("bob");
    page.on("requestfailed", (r) =>
      problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`),
    );
    await openViewer(page, id);
    await shot(page, testInfo, "viewer");

    await checkBlanking(page);

    // Tiles are drawn onto one canvas at their stored offsets. Check the canvas
    // has the item's size and that every tile's area got pixels.
    const item = await meta(page, id);
    const size = await page.evaluate(() => {
      const c = document.querySelector("canvas")!;
      return { w: c.width, h: c.height };
    });
    expect(size, "P4-11 canvas sized to the image").toEqual({
      w: item.imageWidth,
      h: item.imageHeight,
    });
    const painted: boolean[] = await page.evaluate((segs) => {
      const ctx = document.querySelector("canvas")!.getContext("2d")!;
      return segs.map(
        (s: any) =>
          ctx.getImageData(
            s.tileLeft + s.tileWidth / 2,
            s.tileTop + s.tileHeight / 2,
            1,
            1,
          ).data[3]! > 0,
      );
    }, item.segments);
    expect(
      painted.every(Boolean),
      `P4-11 every tile drawn (${painted.filter(Boolean).length}/${painted.length} have pixels at their center)`,
    ).toBe(true);

    const imgPolicy =
      (item.policies ?? []).find((p: any) => p.tier === "D") ?? {};
    expect(
      await menuItemDisabled(page, "Copy to…", "Word"),
      "P7 clip buttons follow policy for images",
    ).toBe(!imgPolicy.canClipWord);
    expect(problems, "no console errors").toEqual([]);
  });

  test("P8 a document (text and an image) renders without plaintext, and clips by policy", async ({
    as,
    problems,
  }, testInfo) => {
    const png = `data:image/png;base64,${makePng(600, 400).toString("base64")}`;
    const id = await create({
      ...fixture("text-clip-d.json"),
      title: `Viewer document ${Date.now()}`,
      contentType: "document",
      text: undefined,
      html: `<h1>Quarterly report</h1><p>Revenue grew in the second paragraph.</p><p><img src="${png}"></p>`,
    });
    const page = await as("alice");
    page.on("requestfailed", (r) =>
      problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`),
    );
    await openViewer(page, id);
    await shot(page, testInfo, "viewer");

    await checkBlanking(page);

    // Blocks render inside the closed shadow root, so the page can't see them;
    // the screenshot is the check that they drew.
    const domText = await page.evaluate(
      () => document.documentElement.innerText,
    );
    expect(domText, "P8 document: no plaintext in page DOM text").not.toMatch(
      /Quarterly|Revenue|paragraph/i,
    );

    // A document's text and pictures can be clipped: the buttons follow the viewing
    // tier's policy, as for plain text.
    const item = await meta(page, id);
    const policy =
      (item.policies ?? []).find((p: { tier: string }) => p.tier === "D") ?? {};
    const wordOff = await menuItemDisabled(page, "Copy to…", "Word");
    const pptOff = await menuItemDisabled(page, "Copy to…", "PowerPoint");
    expect(wordOff, "Word button follows policy").toBe(!policy.canClipWord);
    expect(pptOff, "PowerPoint button follows policy").toBe(!policy.canClipPpt);

    if (!wordOff) {
      // A snippet: drag-select inside the first block, then Copy to Word.
      const b = (await page
        .locator(".viewer-surface > div")
        .first()
        .boundingBox())!;
      await page.mouse.move(textLeft(b) + 5, b.y + 58);
      await page.mouse.down();
      await page.mouse.move(textLeft(b) + 60, b.y + 58, { steps: 5 });
      await page.mouse.up();
      await clickMenuItem(page, "Copy to…", "Word");
      const msg = page.locator(".clip-message");
      await msg
        .filter({ hasText: /Ready|failed/ })
        .waitFor({ timeout: 10_000 });
      expect(
        await msg.innerText(),
        "P8 document: Copy to Word (selection)",
      ).toContain("the selected text");
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await clickMenuItem(page, "Copy to…", "Word");
      await expect(msg, "P8 document: Copy to Word (whole)").toContainText(
        "the whole item",
      );
    }
    expect(problems, "no console errors").toEqual([]);
  });

  test("P9 a Tier E-only item gets the 'needs a managed device' page and no license", async ({
    as,
  }, testInfo) => {
    const id = await create(
      fixture("text-e-only.json", { title: `Viewer E-only ${Date.now()}` }),
    );
    const page = await as("bob", { quiet: true });
    const requested: string[] = [];
    page.on(
      "request",
      (r) => /\/api\/(license|lease)/.test(r.url()) && requested.push(r.url()),
    );
    await page.goto(`/viewer/${id}`);
    // In an ordinary browser the viewer reaches one of two managed-device
    // surfaces (pages/viewer/[id].vue): with the extension answering, an
    // E-only item short-circuits to status "elsewhere" ("opens in the
    // protected viewer"); without it, "managed-only" ("needs a managed
    // device"). Both must show, and neither may request a license or lease.
    // The heading is inside a role="status"/"alert" box, so match by text.
    await expect(
      page.getByText(/needs a managed device|opens in the protected viewer/),
    ).toBeVisible({ timeout: 30_000 });
    await shot(page, testInfo, "viewer");
    // plan.md §6: an E-only item in a plain browser gets this page, no content.
    expect(requested, "no license or lease requested").toEqual([]);
  });
});
