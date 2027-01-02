/**
 * @module tests/manual/viewer-lifecycle
 *
 * The viewer's lease life in a real Chrome/Edge (threat model T-07, test plan
 * P9-20 to P9-24): a pushed revoke blanks the page at once; the lease renews
 * itself while the item is open; when the window closes, or the server refuses a
 * renewal, the page blanks and the Worker drops its keys.
 *
 * Same setup as viewer-browser.mjs (PLAYWRIGHT_HOME, the stack up and seeded).
 * Takes about 2.5 minutes: the expiry and refusal checks wait out real leases.
 *
 *   node tests/manual/viewer-lifecycle.mjs [--channel chrome|msedge] [--out dir]
 *
 * tests/e2e/viewer-lifecycle.spec.ts is the Playwright Test version of this check.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixture, http, SERVER, CONTAINERS, PKI_OUT } from "../lib/drm.mjs";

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
const channel = flag("channel", "chrome");
const out = resolve(
  flag(
    "out",
    join(process.env.TEMP ?? "/tmp", `rudrm-lifecycle-${Date.now()}`),
  ),
);
mkdirSync(out, { recursive: true });

/**
 * Run one SQL statement in the dev Postgres container (used to force a refusal/expiry).
 * Called by: the checks in this script.
 * @param {string} sql - one statement
 * @returns {string}
 */
const psql = (sql) =>
  execFileSync(
    "docker",
    [
      "exec",
      CONTAINERS.postgres,
      "psql",
      "-U",
      "drm",
      "-d",
      "drm",
      "-tAc",
      sql,
    ],
    { encoding: "utf8" },
  ).trim();
const results = [];
/**
 * Append one formatted PASS/FAIL line for the final report.
 * Called by: the checks below.
 * @param {string} id - the test plan row and what it says
 * @param {boolean} ok - whether it passed
 * @param {string} [detail] - what was seen
 */
const check = (id, ok, detail = "") =>
  results.push(`${id.padEnd(52)} ${ok ? "PASS" : "FAIL"}  ${detail}`);

/**
 * Create a text item as alice from the text-basic fixture plus overrides; returns its id (throws on HTTP error).
 * Called by: the checks in this script.
 * @param {object} overrides - fields that replace the fixture's
 * @returns {Promise<string>}
 */
async function create(overrides) {
  const r = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", overrides),
  );
  if (r.status !== 200)
    throw new Error(`create: HTTP ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.id;
}

/**
 * What's left on the page: rendered paragraphs in the shadow root can't be
 * read from outside (it's closed), so look at the host's size and the canvas.
 * Called by: the checks below.
 * @param {import("playwright").Page} page
 * @returns {Promise<{ended: boolean, reason: string, surfaceVisible: boolean}>}
 */
async function pageState(page) {
  return page.evaluate(() => ({
    ended: !!document
      .querySelector("[role=alert] h1")
      ?.textContent?.match(
        /This item is closed|lease for this content has expired/,
      ),
    reason: document.querySelector("[role=alert] p")?.textContent ?? "",
    surfaceVisible:
      !!document.querySelector(".viewer-surface") &&
      getComputedStyle(document.querySelector(".viewer-surface")).display !==
        "none",
  }));
}

const browser = await chromium.launch({ channel, headless: true });
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    clientCertificates: [
      {
        origin: SERVER.origin,
        certPath: join(PKI_OUT, "web", "users", "bob.crt"),
        keyPath: join(PKI_OUT, "web", "users", "bob.key"),
      },
    ],
  });

  // ---- P9-20: a pushed revoke ends the view at once
  {
    const id = await create({ title: "Lifecycle: revoke" });
    const page = await context.newPage();
    await page.goto(`${SERVER.origin}/viewer/${id}`);
    await page
      .locator(".viewer-toolbar")
      .waitFor({ state: "visible", timeout: 30000 });
    await page.screenshot({ path: join(out, "20-open.png") });
    const lic = psql(
      `select id from licenses where content_id = '${id}' and revoked_at is null order by issued_at desc limit 1`,
    );
    const t0 = Date.now();
    const r = await http("alice", "POST", `/api/license/${lic}/revoke`, {});
    if (r.status !== 200) throw new Error(`revoke: HTTP ${r.status}`);
    await page
      .getByRole("heading", { name: "This item is closed" })
      .waitFor({ timeout: 10000 });
    const ms = Date.now() - t0;
    const s = await pageState(page);
    await page.screenshot({ path: join(out, "20-revoked.png") });
    check(
      "P9-20 revoke reaches the open page and blanks it",
      s.ended && !s.surfaceVisible && /revoked/.test(s.reason),
      `${ms} ms; "${s.reason}"`,
    );
    // P9-21: nothing comes back: no re-render on refocus, and no more requests
    const before = [];
    page.on("request", (q) => before.push(q.url()));
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await page.waitForTimeout(1500);
    const s2 = await pageState(page);
    check(
      "P9-21 after the end: no re-render, no requests",
      s2.ended && !s2.surfaceVisible && before.length === 0,
      before.join(" ").slice(0, 200),
    );
    await page.close();
  }

  // ---- P9-22/P9-23: renewal while open; the end of the window ends the view
  {
    const now = Date.now();
    const id = await create({
      title: "Lifecycle: window closes",
      notBefore: new Date(now - 60_000).toISOString(),
      notAfter: new Date(now + 75_000).toISOString(),
      leaseTtlDefaultSeconds: 60,
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${SERVER.origin}/viewer/${id}`);
    await page
      .locator(".viewer-toolbar")
      .waitFor({ state: "visible", timeout: 30000 });
    const lic = psql(
      `select id from licenses where content_id = '${id}' order by issued_at desc limit 1`,
    );
    // A 60 s lease renews at 48 s.
    await page.waitForTimeout(55_000);
    const leases = psql(
      `select count(*) || ' ' || coalesce(max(renewal_count), 0) from leases where license_id = '${lic}'`,
    );
    const [count, maxRenewal] = leases.split(" ").map(Number);
    const s = await pageState(page);
    check(
      "P9-22 the lease renews itself while the page is open",
      count >= 2 && maxRenewal >= 1 && !s.ended,
      `${count} leases, renewal count ${maxRenewal}`,
    );
    await page
      .getByRole("heading", { name: "The lease for this content has expired" })
      .waitFor({ timeout: 45_000 });
    const s2 = await pageState(page);
    await page.screenshot({ path: join(out, "23-expired.png") });
    check(
      "P9-23 when the window closes the page blanks",
      s2.ended && !s2.surfaceVisible,
      `"${s2.reason}"`,
    );
    check("P9-23 no page errors", errors.length === 0, errors.join(" | "));
    await page.close();
  }

  // ---- P9-24: a refused renewal ends the view. Editing the item
  // would push a revoke (P9-111). A push can be missed, so View is turned off in
  // the database: only the next lease can tell the page (T-02).
  {
    const id = await create({
      title: "Lifecycle: View turned off",
      leaseTtlDefaultSeconds: 60,
    });
    const page = await context.newPage();
    await page.goto(`${SERVER.origin}/viewer/${id}`);
    await page
      .locator(".viewer-toolbar")
      .waitFor({ state: "visible", timeout: 30000 });
    psql(
      `update policies set can_view = false where content_id = '${id}' and tier = 'D'`,
    );
    await page
      .getByRole("heading", { name: "This item is closed" })
      .waitFor({ timeout: 70_000 });
    const s = await pageState(page);
    check(
      "P9-24 a refused renewal ends the view",
      s.ended && !s.surfaceVisible && /viewing isn't allowed/.test(s.reason),
      `"${s.reason}"`,
    );
    await page.close();
  }
} catch (e) {
  results.push(`ERROR ${e.message.split(/\r?\n/)[0]}`);
} finally {
  await browser.close();
}
console.log(results.join("\n"));
console.log(`screenshots: ${out}`);
process.exit(
  results.some((r) => r.includes("FAIL") || r.startsWith("ERROR")) ? 1 : 0,
);
