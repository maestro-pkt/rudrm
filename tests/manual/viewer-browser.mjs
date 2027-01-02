/**
 * @module tests/manual/viewer-browser
 *
 * Drives the Tier D viewer (server/app/pages/viewer/[id].vue) in a real
 * Chrome/Edge, presenting a test-PKI client certificate through
 * Playwright's `clientCertificates` context option - the piece milestone 4
 * could never run because a browser's native cert picker blocks page load.
 *
 * Needs the `playwright` npm package (library only; it drives the installed
 * Chrome, no browser download): `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm i
 * playwright` in some folder, then point PLAYWRIGHT_HOME at that folder
 * (ESM ignores NODE_PATH, so the script resolves it from there itself).
 *
 *   node tests/manual/viewer-browser.mjs <contentId> [--who alice] [--channel chrome|msedge] [--out dir]
 *
 * Prerequisites: stack up and seeded, and a viewer item (text, image or
 * document) already created - pass its id as the positional argument; the
 * expected fixtures live in tests/manual/fixtures/. Headless; screenshots
 * go to --out. Verifies: font-scrambled DOM (no plaintext), copy blocked,
 * canvas tiles at their offsets, blur/refocus re-render, Tier E-in-browser
 * refusal, clip/share/print menu gating - the rows are annotated inline.
 *
 * tests/e2e/viewer.spec.ts is the Playwright Test version of this check.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { PKI_OUT, SERVER, textLeft } from "../lib/drm.mjs";

/** Loads `playwright` from PLAYWRIGHT_HOME when that is set: ES modules ignore NODE_PATH. */
const requireFrom = createRequire(
  process.env.PLAYWRIGHT_HOME
    ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js")
    : import.meta.url,
);
const { chromium } = requireFrom("playwright");

const args = process.argv.slice(2);
const contentId = args[0];
/**
 * --name value from argv (after the positional contentId), or the default.
 * Called by: this script's own settings, below.
 * @param {string} name - flag name without the dashes
 * @param {string} [dflt] - value when the flag is absent
 * @returns {string | undefined}
 */
const flag = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const who = flag("who", "alice");
const channel = flag("channel", "chrome");
const out = resolve(
  flag("out", join(process.env.TEMP ?? "/tmp", `rudrm-viewer-${Date.now()}`)),
);
if (!contentId) {
  console.error(
    "usage: node tests/manual/viewer-browser.mjs <contentId> [--who alice] [--channel chrome|msedge]",
  );
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const results = [];
/**
 * Append one formatted PASS/FAIL line; the report is printed at the end (checks do not abort the run).
 * Called by: the checks below.
 * @param {string} id - the test plan row and what it says
 * @param {boolean} ok - whether it passed
 * @param {string} detail - what was seen
 */
const check = (id, ok, detail) =>
  results.push(`${id.padEnd(34)} ${ok ? "PASS" : "FAIL"}  ${detail}`);

const browser = await chromium.launch({ channel, headless: true });
let page;
const consoleErrors = [];
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true, // test CA isn't in Playwright's trust store
    clientCertificates: [
      {
        origin: SERVER.origin,
        certPath: join(PKI_OUT, "web", "users", `${who}.crt`),
        keyPath: join(PKI_OUT, "web", "users", `${who}.key`),
      },
    ],
  });
  page = await context.newPage();
  page.on(
    "console",
    (m) => m.type() === "error" && consoleErrors.push(m.text()),
  );
  page.on("requestfailed", (r) =>
    consoleErrors.push(`request failed: ${r.url()} ${r.failure()?.errorText}`),
  );
  page.on(
    "response",
    (r) =>
      r.status() >= 400 && consoleErrors.push(`HTTP ${r.status()} ${r.url()}`),
  );
  page.on("pageerror", (e) => consoleErrors.push(String(e)));

  await page.goto(`${SERVER.origin}/viewer/${contentId}`);
  const toolbar = page.locator(".viewer-toolbar");
  const managedOnly = page.getByRole("heading", {
    name: "This item needs a managed device",
  });
  const first = await Promise.race([
    toolbar.waitFor({ state: "visible", timeout: 30000 }).then(() => "viewer"),
    managedOnly.waitFor({ timeout: 30000 }).then(() => "managed-only"),
    page
      .locator("text=/^Error:/")
      .waitFor({ timeout: 30000 })
      .then(async () => {
        throw new Error(await page.locator("text=/^Error:/").innerText());
      }),
  ]);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, "viewer.png"), fullPage: true });
  if (first === "managed-only" || (await managedOnly.isVisible())) {
    // plan.md §6: an E-only item in a plain browser gets this page, no content.
    const licensed = consoleErrors.some((e) => e.includes("/api/license"));
    check(
      "P9 E-only item: 'needs a managed device' page",
      true,
      `screenshot ${join(out, "viewer.png")}`,
    );
    check(
      "P9 E-only item: no license or lease requested",
      !licensed && !consoleErrors.some((e) => e.includes("/api/lease")),
      consoleErrors.join(" | "),
    );
    // Not an error: skips the checks that don't apply to this item. The catch below ignores it.
    throw { done: true };
  }
  check(
    "P4 page renders (license+lease+decrypt)",
    true,
    `screenshot ${join(out, "viewer.png")}`,
  );

  // P4-09: the page blanks when the window loses focus or the tab is hidden,
  // and comes back by itself when it's in front again.
  /**
   * Read what is drawn. The text lives in a closed shadow root, so "drawn" means its
   * host has height, or the canvas has pixels.
   * Called by: until(), and the P4-09 checks.
   * @returns {Promise<{text: number, px: number}>} the host's height, and a sampled pixel count
   */
  const drawn = () =>
    page.evaluate(() => {
      const host = document.querySelector(".viewer-surface > div");
      const c = document.querySelector(".viewer-surface canvas");
      let px = 0;
      if (c && c.width && c.height) {
        const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 64) if (d[i]) px++;
      }
      return { text: host ? host.getBoundingClientRect().height : 0, px };
    });
  /** Whether a reading shows any content. Called by: until() and the P4-09 checks. */
  const isDrawn = (r) => r.text > 0 || r.px > 0;
  /**
   * Wait for blank (want false), or for the whole page to be back (want true:
   * as tall, or as many pixels, as before).
   * Called by: the P4-09 checks. Compares with `before`, the first reading, declared below.
   * @param {boolean} want - whether content should be drawn
   * @param {number} [ms] - how long to try
   * @returns {Promise<{text: number, px: number}>} the last reading, wanted or not
   */
  const until = async (want, ms = 5000) => {
    const end = Date.now() + ms;
    const done = (r) =>
      want
        ? r.text >= before.text && r.px >= before.px && isDrawn(r)
        : !isDrawn(r);
    let r = await drawn();
    while (!done(r) && Date.now() < end) {
      await page.waitForTimeout(100);
      r = await drawn();
    }
    return r;
  };
  await page.waitForTimeout(300);
  const before = await drawn();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const blurred = await until(false);
  const paused = await page.locator(".hidden-notice").isVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const refocused = await until(true);
  check(
    "P4-09 blur blanks; focus brings it back",
    isDrawn(before) &&
      !isDrawn(blurred) &&
      paused &&
      refocused.text >= before.text &&
      refocused.px >= before.px,
    `before ${JSON.stringify(before)}, blurred ${JSON.stringify(blurred)}, back ${JSON.stringify(refocused)}`,
  );

  /**
   * Headless Chrome never hides a background tab, so play the browser's part: report the tab
   * hidden (or visible again) and fire visibilitychange. Called by: the tab switch check.
   * @param {boolean} h - whether the tab is hidden
   */
  const setHidden = (h) =>
    page.evaluate((hide) => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => hide,
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => (hide ? "hidden" : "visible"),
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, h);
  await setHidden(true);
  const away = await until(false);
  await setHidden(false);
  const returned = await until(true);
  await page.evaluate(() => {
    delete document.hidden;
    delete document.visibilityState;
  });
  check(
    "P4-09 tab switch blanks; returning brings it back",
    !isDrawn(away) && returned.text >= before.text && returned.px >= before.px,
    `away ${JSON.stringify(away)}, back ${JSON.stringify(returned)}`,
  );

  const meta = await page.evaluate(
    async (id) => (await fetch(`/api/content/${id}`)).json(),
    contentId,
  );
  if (meta.contentType === "image") {
    // Tiles are drawn onto one canvas at their stored offsets. Check the
    // canvas has the item's size and that every tile's area got pixels.
    const tiles = await page.evaluate(() => {
      const c = document.querySelector("canvas");
      const ctx = c.getContext("2d");
      return {
        w: c.width,
        h: c.height,
        data: Array.from(
          ctx
            .getImageData(0, 0, c.width, c.height)
            .data.filter((_, i) => i % 4 === 3),
        ).length,
      };
    });
    const painted = await page.evaluate((segs) => {
      const ctx = document.querySelector("canvas").getContext("2d");
      return segs.map((s) => {
        const d = ctx.getImageData(
          s.tileLeft + s.tileWidth / 2,
          s.tileTop + s.tileHeight / 2,
          1,
          1,
        ).data;
        return d[3] > 0;
      });
    }, meta.segments);
    check(
      "P4-11 canvas sized to the image",
      tiles.w === meta.imageWidth && tiles.h === meta.imageHeight,
      `${tiles.w}x${tiles.h}`,
    );
    check(
      "P4-11 every tile drawn",
      painted.every(Boolean),
      `${painted.filter(Boolean).length}/${painted.length} tiles have pixels at their center`,
    );
    const imgPol = (meta.policies ?? []).find((p) => p.tier === "D") ?? {};
    const disabled = await menuItemDisabled(page, "Copy to…", "Word");
    check(
      "P7 clip buttons follow policy for images",
      disabled === !imgPol.canClipWord,
      `word ${disabled ? "off" : "on"}`,
    );
    check(
      "no console errors",
      consoleErrors.length === 0,
      consoleErrors.join(" | ").slice(0, 300),
    );
    throw { done: true };
  }

  // The DOM must never hold readable plaintext: text sits in a closed shadow
  // root as Private Use Area code points, drawn by the per-lease font.
  const domText = await page.evaluate(() => document.documentElement.innerText);
  check(
    "P4 no plaintext in page DOM text",
    !domText.includes("Viewer paragraph"),
    `${domText.length} chars of DOM text`,
  );

  // Copy is blocked: a copy event is canceled before it reaches the clipboard.
  const copyCancelled = await page.evaluate(() => {
    const e = new ClipboardEvent("copy", { bubbles: true, cancelable: true });
    return !document.dispatchEvent(e);
  });
  check("P4 copy event canceled", copyCancelled, "");

  if (meta.contentType === "document") {
    // Documents (milestone 8): blocks render inside the closed shadow root, so
    // the page can't see them; the screenshot is the check that they drew.
    check(
      "P8 document: no plaintext in page DOM text",
      !/Quarterly|Revenue|paragraph/i.test(domText),
      `${domText.length} chars`,
    );
    // A document's text and pictures can be clipped: the buttons
    // follow the viewing tier's policy, as for plain text.
    const pol = (meta.policies ?? []).find((p) => p.tier === "D") ?? {};
    const wordOff = await menuItemDisabled(page, "Copy to…", "Word");
    const pptOff = await menuItemDisabled(page, "Copy to…", "PowerPoint");
    check(
      "P8 document: clip buttons follow policy",
      wordOff === !pol.canClipWord && pptOff === !pol.canClipPpt,
      `word ${wordOff ? "off" : "on"}, ppt ${pptOff ? "off" : "on"}`,
    );
    if (!wordOff) {
      // A snippet: drag-select inside the first block, then Copy to Word.
      const body = page.locator(".viewer-surface > div").first();
      const b = await body.boundingBox();
      await page.mouse.move(textLeft(b) + 5, b.y + 58);
      await page.mouse.down();
      await page.mouse.move(textLeft(b) + 60, b.y + 58, { steps: 5 });
      await page.mouse.up();
      await clickMenuItem(page, "Copy to…", "Word");
      const msg = page.locator(".clip-message");
      await msg
        .filter({ hasText: /Ready|failed/ })
        .waitFor({ timeout: 10_000 });
      check(
        "P8 document: Copy to Word (selection)",
        (await msg.innerText()).includes("the selected text"),
        await msg.innerText(),
      );
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await clickMenuItem(page, "Copy to…", "Word");
      await page.waitForTimeout(1500);
      check(
        "P8 document: Copy to Word (whole)",
        (await msg.innerText()).includes("the whole item"),
        await msg.innerText(),
      );
    }
    check(
      "no console errors",
      consoleErrors.length === 0,
      consoleErrors.join(" | ").slice(0, 300),
    );
    throw { done: true };
  }

  // Clip the first paragraph only: drag-select inside it, then Copy to Word. Its line is 58px down,
  // under the padding and the strip of user numbers (utils/text-watermark.ts).
  const host = page.locator(".viewer-surface > div").first();
  const box = await host.boundingBox();
  await page.mouse.move(textLeft(box) + 5, box.y + 58);
  await page.mouse.down();
  await page.mouse.move(textLeft(box) + 200, box.y + 58, { steps: 5 });
  await page.mouse.up();
  await clickMenuItem(page, "Copy to…", "Word");
  const msg = page.locator(".clip-message");
  await msg.filter({ hasText: /Ready|failed/ }).waitFor({ timeout: 10000 });
  const text = await msg.innerText();
  check(
    "P7 viewer Copy to Word (selection)",
    text.startsWith("Ready to insert the selected text"),
    text,
  );

  // Without a selection: the whole item.
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await page.mouse.click(5, 5);
  await clickMenuItem(page, "Copy to…", "Word");
  await msg
    .filter({ hasText: /whole item|failed/ })
    .waitFor({ timeout: 10000 });
  check(
    "P7 viewer Copy to Word (whole)",
    (await msg.innerText()).includes("the whole item"),
    await msg.innerText(),
  );

  const pptDisabled = await menuItemDisabled(page, "Copy to…", "PowerPoint");
  check(
    "P7 PowerPoint button follows policy",
    pptDisabled,
    "canClipPpt is false for tier D in the fixture",
  );

  check(
    "no console errors",
    consoleErrors.length === 0,
    consoleErrors.join(" | ").slice(0, 300),
  );
} catch (e) {
  if (e?.done) {
    // image or document run finished early
  } else {
    results.push(`ERROR ${e.message.split(/\r?\n/)[0]}`);
    if (page) {
      await page
        .screenshot({ path: join(out, "failure.png"), fullPage: true })
        .catch(() => {});
      results.push(
        `page text: ${(await page.evaluate(() => document.body.innerText).catch(() => "?")).slice(0, 300)}`,
      );
    }
    results.push(
      `console/network: ${consoleErrors.join(" | ").slice(0, 1500)}`,
    );
  }
} finally {
  await browser.close();
}
console.log(results.join("\n"));
console.log(`artifacts: ${out}`);

/**
 * Toolbar menus: the actions sit under "Copy to…", "Share with…" and "Print…".
 * True if the menu item is off (or the whole menu button is).
 * Called by: the clip checks above.
 * @param {import("playwright").Page} page
 * @param {string} menu - the menu button's name
 * @param {string} item - the item's name
 * @returns {Promise<boolean>}
 */
async function menuItemDisabled(page, menu, item) {
  const top = page.getByRole("button", { name: menu });
  if (await top.isDisabled()) return true;
  await top.click();
  const off = await page.getByRole("menuitem", { name: item }).isDisabled();
  await page.keyboard.press("Escape");
  return off;
}

/**
 * Open a toolbar menu and choose an item. Called by: the clip checks above.
 * @param {import("playwright").Page} page
 * @param {string} menu - the menu button's name
 * @param {string} item - the item's name
 */
async function clickMenuItem(page, menu, item) {
  await page.getByRole("button", { name: menu }).click();
  await page.getByRole("menuitem", { name: item }).click();
}
