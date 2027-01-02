/**
 * @module tests/manual/theme-browser
 *
 * Light/dark mode in a real Chrome/Edge (P9-102): follows the OS, the toggle
 * wins and is remembered, and screenshots of each page in both modes.
 * PLAYWRIGHT_HOME as in viewer-browser.mjs.
 *
 *   node tests/manual/theme-browser.mjs [--who alice] [--channel chrome|msedge] [--out dir] [--content id]
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { PKI_OUT, SERVER } from "../lib/drm.mjs";

/** Loads `playwright` from PLAYWRIGHT_HOME when that is set: ES modules ignore NODE_PATH. */
const requireFrom = createRequire(
  process.env.PLAYWRIGHT_HOME
    ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js")
    : import.meta.url,
);
const { chromium } = requireFrom("playwright");

const args = process.argv.slice(2);
/**
 * --name value from argv, or the default.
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
const out = resolve(
  flag("out", join(process.env.TEMP ?? "/tmp", `rudrm-theme-${Date.now()}`)),
);
const contentId = flag("content");
mkdirSync(out, { recursive: true });

let failed = false;
/**
 * Print one check; any failure flips the final exit code.
 * Called by: the checks below.
 * @param {string} name - what is checked
 * @param {boolean} ok - whether it passed
 * @param {string} [detail] - what was seen
 */
const check = (name, ok, detail = "") => {
  failed ||= !ok;
  console.log(`${name.padEnd(40)} ${ok ? "PASS" : "FAIL"}  ${detail}`);
};

const browser = await chromium.launch({
  channel: flag("channel", "chrome"),
  headless: true,
});
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    colorScheme: "light",
    viewport: { width: 1280, height: 860 },
    clientCertificates: [
      {
        origin: SERVER.origin,
        certPath: join(PKI_OUT, "web", "users", `${who}.crt`),
        keyPath: join(PKI_OUT, "web", "users", `${who}.key`),
      },
    ],
  });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  /** Is the `rudrm-dark` class on <html> right now? */
  const isDark = () =>
    page.evaluate(() =>
      document.documentElement.classList.contains("rudrm-dark"),
    );
  /** Locator for the theme toggle button. */
  const toggle = () => page.getByTestId("theme-toggle").first();
  /** Navigate and wait for the app shell (theme applied) before asserting. */
  const open = async (path) => {
    await page.goto(`${SERVER.origin}${path}`);
    await page.waitForLoadState("load");
    await page.waitForTimeout(1500); // client-side fetches and hydration
  };

  await open("/");
  check("light OS gives light", !(await isDark()));
  await page.emulateMedia({ colorScheme: "dark" });
  const followed = await page
    .waitForFunction(
      () => document.documentElement.classList.contains("rudrm-dark"),
      null,
      { timeout: 5000 },
    )
    .then(
      () => true,
      () => false,
    );
  check("follows an OS change live", followed);
  await page.emulateMedia({ colorScheme: "light" });

  const pages = [
    "/",
    "/content",
    "/content/new",
    "/inbox",
    "/requests",
    "/admin",
  ];
  if (contentId) pages.push(`/content/${contentId}`, `/viewer/${contentId}`);
  /**
   * Screenshot every page in `pages`, in the mode that is on now.
   * Called by: the light and the dark pass below.
   * @param {string} mode - prefix of the file names
   * @returns {Promise<void>}
   */
  const shoot = async (mode) => {
    for (const path of pages) {
      await open(path);
      await page.screenshot({
        path: join(out, `${mode}${path.replace(/\//g, "-") || "-home"}.png`),
      });
    }
  };
  await shoot("light");

  await open("/");
  await toggle().click();
  check("toggle switches to dark", await isDark());
  await open("/content");
  check("choice survives a new page", await isDark());
  await shoot("dark");
  await open("/");
  await toggle().click();
  await page.emulateMedia({ colorScheme: "dark" });
  await open("/");
  check("saved light beats a dark OS", !(await isDark()));

  check(
    "no console errors",
    errors.length === 0,
    errors.slice(0, 3).join(" | "),
  );
  console.log(`screenshots in ${out}`);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
