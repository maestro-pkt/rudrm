/**
 * @module tests/manual/landing-browser
 *
 * Landing page check: no certificate -> a sign-in page; with one -> the
 * console home. Verifies the public-path behavior of the mTLS middleware:
 * `/` and `/_nuxt/*` work cert-less and must say why sign-in failed, while a
 * presented cert (bob) goes straight to the console home / About page.
 *
 *   node tests/manual/landing-browser.mjs [--channel msedge] [--out dir]
 *
 * Prerequisites: stack up and seeded (bob's cert in PKI_OUT), `playwright`
 * resolvable (PLAYWRIGHT_HOME as in viewer-browser.mjs). Headless. Screenshots
 * (anon/mobile/signed-in) land in --out (default %TEMP%\rudrm-landing); exit
 * code is non-zero if any check fails. Note: the browser still shows its own
 * cert picker on `/` in interactive use - here Playwright presents/skips it.
 *
 * tests/e2e/landing.spec.ts is the Playwright Test version of this check.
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

/** `flag(name, default)`: the value after `--name` in argv, or the default. */
const a = process.argv,
  flag = (n, d) => (a.includes(`--${n}`) ? a[a.indexOf(`--${n}`) + 1] : d);
const out = resolve(
  flag("out", join(process.env.TEMP ?? "/tmp", "rudrm-landing")),
);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  channel: flag("channel", "msedge"),
  headless: true,
});
/**
 * Print one check and count failures towards the exit code.
 * `check(name, ok)` is called by the checks below.
 */
let bad = 0;
const check = (n, ok) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${n}`);
  if (!ok) bad++;
};
/**
 * Open `/` as `who` (null = anonymous) at viewport width `w`, collecting
 * console errors and failed /_nuxt/ asset loads. Anonymous uses a cert
 * registered for a different origin so Playwright does TLS but presents
 * nothing here - and crucially does not hang on the OS cert picker.
 * Called by: the checks below.
 * @param {string | null} who - a person with a certificate in PKI_OUT/web/users, or null
 * @param {number} [w] - viewport width in pixels
 * @returns {Promise<{page: import("playwright").Page, errs: string[]}>} `errs` goes on filling as the page runs
 */
async function open(who, w = 1280) {
  const ctx = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: w, height: 900 },
    clientCertificates: [
      {
        origin: who ? SERVER.origin : "https://other.invalid", // anonymous: cert for another origin, so Playwright does the TLS and presents none here (skips the OS picker)
        certPath: join(PKI_OUT, "web", "users", `${who ?? "bob"}.crt`),
        keyPath: join(PKI_OUT, "web", "users", `${who ?? "bob"}.key`),
      },
    ],
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  page.on(
    "response",
    (r) =>
      r.status() >= 400 &&
      r.url().includes("/_nuxt/") &&
      errs.push(`${r.status()} ${r.url()}`),
  );
  await page.goto(`${SERVER.origin}/`);
  return { page, errs };
}
try {
  const anon = await open(null);
  await anon.page
    .getByRole("heading", { name: "Sign in to open a protected document" })
    .waitFor();
  check("anonymous sees the sign-in page", true);
  check(
    "no sales pitch for a recipient",
    (await anon.page.getByRole("table").count()) === 0,
  );
  check("no console errors (anon)", anon.errs.length === 0);
  if (anon.errs.length) console.log(anon.errs);
  await anon.page.screenshot({ path: join(out, "anon.png"), fullPage: true });
  const m = await open(null, 390);
  await m.page
    .getByRole("heading", { name: "Sign in to open a protected document" })
    .waitFor();
  check(
    "no horizontal page scroll at 390px",
    await m.page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await m.page.screenshot({ path: join(out, "mobile.png") });
  const bob = await open("bob");
  await bob.page
    .getByRole("heading", { name: "Protected text and images" })
    .waitFor();
  check(
    "signed-in user sees the console home, not the landing page",
    (await bob.page.getByText("Why it is different").count()) === 0,
  );
  await bob.page.getByRole("link", { name: "About RUDRM" }).click();
  await bob.page.getByRole("heading", { name: "How it compares" }).waitFor();
  check(
    "comparison table present",
    (await bob.page.getByRole("row").count()) > 10,
  );
  check(
    "signed-in About page shows the landing page without the sign-in notice",
    (await bob.page.getByText("Sign in with your certificate").count()) === 0,
  );
} finally {
  await browser.close();
}
console.log("screenshots:", out);
process.exit(bad ? 1 : 0);
