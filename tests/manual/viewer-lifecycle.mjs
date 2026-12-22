// The viewer's lease life in a real Chrome/Edge (threat model T-07, test plan
// P9-20 to P9-24): a pushed revoke blanks the page at once; the lease renews
// itself while the item is open; when the window closes, or the server refuses a
// renewal, the page blanks and the Worker drops its keys.
//
// Same setup as viewer-browser.mjs (PLAYWRIGHT_HOME, the stack up and seeded).
// Takes about 2.5 minutes: the expiry and refusal checks wait out real leases.
//
//   node tests/manual/viewer-lifecycle.mjs [--channel chrome|msedge] [--out dir]
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fixture, http, SERVER, CONTAINERS, PKI_OUT} from "../lib/drm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const requireFrom = createRequire(
  process.env.PLAYWRIGHT_HOME ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js") : import.meta.url,
);
const { chromium } = requireFrom("playwright");


const args = process.argv.slice(2);
/** --name value from argv, or the default. */
const flag = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const channel = flag("channel", "chrome");
const out = resolve(flag("out", join(process.env.TEMP ?? "/tmp", `rudrm-lifecycle-${Date.now()}`)));
mkdirSync(out, { recursive: true });

/** Run one SQL statement in the dev Postgres container (used to force a refusal/expiry). */
const psql = (sql) => execFileSync("docker", ["exec", CONTAINERS.postgres, "psql", "-U", "drm", "-d", "drm", "-tAc", sql], { encoding: "utf8" }).trim();
const results = [];
/** Append one formatted PASS/FAIL line for the final report. */
const check = (id, ok, detail = "") => results.push(`${id.padEnd(52)} ${ok ? "PASS" : "FAIL"}  ${detail}`);

/** Create a text item as alice from the text-basic fixture plus overrides; returns its id (throws on HTTP error). */
async function create(overrides) {
  const r = await http("alice", "POST", "/api/content", fixture("text-basic.json", overrides));
  if (r.status !== 200) throw new Error(`create: HTTP ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.id;
}

/** What's left on the page: rendered paragraphs in the shadow root can't be
 * read from outside (it's closed), so look at the host's size and the canvas. */
async function pageState(page) {
  return page.evaluate(() => ({
    ended: !!document.querySelector("[role=alert] h1")?.textContent?.includes("This item is closed"),
    reason: document.querySelector("[role=alert] p")?.textContent ?? "",
    surfaceVisible: !!document.querySelector(".viewer-surface") &&
      getComputedStyle(document.querySelector(".viewer-surface")).display !== "none",
  }));
}

const browser = await chromium.launch({ channel, headless: true });
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    clientCertificates: [{
      origin: SERVER,
      certPath: join(PKI_OUT, "classical", "users", "bob.crt"),
      keyPath: join(PKI_OUT, "classical", "users", "bob.key"),
    }],
  });

  // ---- P9-20: a pushed revoke ends the view at once
  {
    const id = await create({ title: "Lifecycle: revoke" });
    const page = await context.newPage();
    await page.goto(`${SERVER}/viewer/${id}`);
    await page.locator(".viewer-toolbar").waitFor({ state: "visible", timeout: 30000 });
    await page.screenshot({ path: join(out, "20-open.png") });
    const lic = psql(`select id from licenses where content_id = '${id}' and revoked_at is null order by issued_at desc limit 1`);
    const t0 = Date.now();
    const r = await http("alice", "POST", `/api/license/${lic}/revoke`, {});
    if (r.status !== 200) throw new Error(`revoke: HTTP ${r.status}`);
    await page.getByRole("heading", { name: "This item is closed" }).waitFor({ timeout: 10000 });
    const ms = Date.now() - t0;
    const s = await pageState(page);
    await page.screenshot({ path: join(out, "20-revoked.png") });
    check("P9-20 revoke reaches the open page and blanks it", s.ended && !s.surfaceVisible && /revoked/.test(s.reason), `${ms} ms; "${s.reason}"`);
    // P9-21: nothing comes back: no re-render on refocus, and no more requests
    const before = [];
    page.on("request", (q) => before.push(q.url()));
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await page.waitForTimeout(1500);
    const s2 = await pageState(page);
    check("P9-21 after the end: no re-render, no requests", s2.ended && !s2.surfaceVisible && before.length === 0, before.join(" ").slice(0, 200));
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
    await page.goto(`${SERVER}/viewer/${id}`);
    await page.locator(".viewer-toolbar").waitFor({ state: "visible", timeout: 30000 });
    const lic = psql(`select id from licenses where content_id = '${id}' order by issued_at desc limit 1`);
    // A 60 s lease renews at 48 s.
    await page.waitForTimeout(55_000);
    const leases = psql(`select count(*) || ' ' || coalesce(max(renewal_count), 0) from leases where license_id = '${lic}'`);
    const [count, maxRenewal] = leases.split(" ").map(Number);
    const s = await pageState(page);
    check("P9-22 the lease renews itself while the page is open", count >= 2 && maxRenewal >= 1 && !s.ended, `${count} leases, renewal count ${maxRenewal}`);
    await page.getByRole("heading", { name: "This item is closed" }).waitFor({ timeout: 45_000 });
    const s2 = await pageState(page);
    await page.screenshot({ path: join(out, "23-expired.png") });
    check("P9-23 when the window closes the page blanks", s2.ended && !s2.surfaceVisible, `"${s2.reason}"`);
    check("P9-23 no page errors", errors.length === 0, errors.join(" | "));
    await page.close();
  }

  // ---- P9-24: a refused renewal ends the view. Turning View off doesn't
  // revoke the license (nothing is pushed); the next lease is refused (T-02).
  {
    const id = await create({ title: "Lifecycle: View turned off", leaseTtlDefaultSeconds: 60 });
    const page = await context.newPage();
    await page.goto(`${SERVER}/viewer/${id}`);
    await page.locator(".viewer-toolbar").waitFor({ state: "visible", timeout: 30000 });
    const policies = fixture("text-basic.json").policies.map((p) => (p.tier === "D" ? { ...p, canView: false } : p));
    const r = await http("alice", "PATCH", `/api/content/${id}`, { policies });
    if (r.status !== 200) throw new Error(`patch: HTTP ${r.status} ${JSON.stringify(r.data)}`);
    await page.getByRole("heading", { name: "This item is closed" }).waitFor({ timeout: 70_000 });
    const s = await pageState(page);
    check("P9-24 a refused renewal ends the view", s.ended && !s.surfaceVisible && /viewing isn't allowed/.test(s.reason), `"${s.reason}"`);
    await page.close();
  }
} catch (e) {
  results.push(`ERROR ${e.message.split(/\r?\n/)[0]}`);
} finally {
  await browser.close();
}
console.log(results.join("\n"));
console.log(`screenshots: ${out}`);
process.exit(results.some((r) => r.includes("FAIL") || r.startsWith("ERROR")) ? 1 : 0);
