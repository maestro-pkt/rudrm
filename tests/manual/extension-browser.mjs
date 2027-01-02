/**
 * @module tests/manual/extension-browser
 *
 * Browser check for extension requests (site/verify/test-plan.md P5-29 to P5-31),
 * in real Chrome/Edge through Playwright's clientCertificates, like
 * creator-browser.mjs. Needs the stack up and seeded, and docker on PATH (the
 * window is closed by moving the item's dates in Postgres).
 *
 *   node tests/manual/extension-browser.mjs [--channel chrome|msedge] [--headed] [--out <dir>]
 *
 * alice makes an item for bob and closes its window; bob asks for more time
 * from Shared with me; alice's Requests badge appears without a reload (SSE);
 * alice approves on the Requests page; bob's inbox shows the item open again
 * without a reload, and the viewer renders it.
 *
 * tests/e2e/extension-requests.spec.ts is the Playwright Test version of this check.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { CONTAINERS, emails, PKI_OUT, SERVER } from "../lib/drm.mjs";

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
    join(process.env.TEMP ?? "/tmp", `rudrm-extension-${Date.now()}`),
  ),
);
mkdirSync(out, { recursive: true });

const results = [];
/**
 * Record/print one check (does not throw - the flow's later steps are the evidence).
 * Called by: the steps below.
 * @param {string} id - the test plan row and what it says
 * @param {boolean} ok - whether it passed
 * @param {string} [detail] - what was seen
 */
const check = (id, ok, detail = "") => {
  results.push({ id, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}${detail ? ` - ${detail}` : ""}`);
};
const problems = [];
/** Save a full-page screenshot as `<name>.png` in the output folder. Called by: the steps below. */
const shot = (page, name) =>
  page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
/**
 * Run one SQL statement in the dev Postgres container (used to close the item's window).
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

const browser = await chromium.launch({
  channel,
  headless: !args.includes("--headed"),
});
/**
 * Fresh context + page as `who` (test-PKI cert via clientCertificates); console/page errors collected in `problems`.
 * Called by: the steps below, once for each person.
 * @param {string} who - a person with a certificate in PKI_OUT/web/users
 * @returns {Promise<import("playwright").Page>}
 */
async function as(who) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 900 },
    clientCertificates: [
      {
        origin: SERVER.origin,
        certPath: join(PKI_OUT, "web", "users", `${who}.crt`),
        keyPath: join(PKI_OUT, "web", "users", `${who}.key`),
      },
    ],
  });
  const page = await context.newPage();
  page.on(
    "console",
    (m) =>
      m.type() === "error" &&
      !/403/.test(m.text()) &&
      problems.push(`[${who}] console: ${m.text()}`),
  );
  page.on("pageerror", (e) => problems.push(`[${who}] page error: ${e}`));
  return page;
}
/**
 * fetch() inside the page (same-origin, cert presented by the browser), as JSON.
 * Called by: the steps below, to check in the API what the page did.
 * @param {import("playwright").Page} page - a page on the server's origin
 * @param {string} path - path to request
 * @param {{method: string, body?: unknown}} [init] - leave out for a GET
 * @returns {Promise<{status: number, data: any}>}
 */
const api = (page, path, init) =>
  page.evaluate(
    async ([p, i]) => {
      const r = await fetch(
        p,
        i && {
          method: i.method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(i.body),
        },
      );
      return { status: r.status, data: await r.json().catch(() => null) };
    },
    [path, init],
  );

const title = `Extension check ${new Date().toISOString().slice(0, 16)}`;
try {
  const alice = await as("alice");
  await alice.goto(`${SERVER.origin}/content`);
  const now = Date.now();
  const made = await api(alice, "/api/content", {
    method: "POST",
    body: {
      title,
      contentType: "text",
      text: "First paragraph, for the extension check.\n\nSecond paragraph.",
      notBefore: new Date(now - 3600e3).toISOString(),
      notAfter: new Date(now + 7 * 864e5).toISOString(),
      leaseTtlDefaultSeconds: 600,
      allowedTiers: ["D"],
      policies: [{ tier: "D", canView: true }],
      recipients: [{ email: emails.bob(), allowedTiers: ["D"] }],
    },
  });
  if (made.status !== 200)
    throw new Error(`create failed: ${JSON.stringify(made)}`);
  const id = made.data.id;
  psql(
    `update content set not_before = now() - interval '2 hours', not_after = now() - interval '1 minute' where id = '${id}'`,
  );
  // Nothing of alice's left pending from earlier runs, so the badge starts at 0.
  psql(
    `update extension_requests set status = 'declined' where status = 'pending' and content_id in (select id from content where created_by = (select id from users where email = '${emails.alice()}'))`,
  );
  await alice.reload();
  await alice.waitForLoadState("networkidle");
  const badgeBefore = await alice.getByTestId("requests-badge").count();

  // bob asks.
  const bob = await as("bob");
  await bob.goto(`${SERVER.origin}/inbox`);
  const row = bob.locator("tr", { hasText: title });
  await row.getByTestId("request-extension").click();
  await bob.locator("#ext-msg").fill("Please, one more hour.");
  await shot(bob, "1-bob-request-dialog");
  await bob.getByTestId("send-extension").click();
  await bob.getByTestId("ext-notice").waitFor();
  await row.getByText("Extension requested").waitFor();
  check(
    "P5-29 bob can request an extension on a closed item from Shared with me",
    true,
  );
  await shot(bob, "2-bob-requested");

  // alice's badge, live.
  await alice.getByTestId("requests-badge").waitFor({ timeout: 10_000 });
  const badge = await alice.getByTestId("requests-badge").innerText();
  check(
    "P5-30 alice's Requests badge appears without a reload",
    badgeBefore === 0 && badge === "1",
    `badge ${badge}`,
  );
  await shot(alice, "3-alice-badge");

  await alice.getByRole("link", { name: /Requests/ }).click();
  const waiting = alice
    .getByTestId("waiting")
    .locator("tr", { hasText: title });
  await waiting.getByText("Please, one more hour.").waitFor();
  await shot(alice, "4-alice-requests");
  await waiting.getByTestId("approve").click();
  await alice.getByTestId("confirm-approve").click();
  await alice.getByTestId("requests-notice").waitFor();
  await alice
    .getByTestId("answered")
    .locator("tr", { hasText: title })
    .getByText("approved")
    .waitFor();
  const badgeAfter = await alice.getByTestId("requests-badge").count();
  await shot(alice, "5-alice-approved");

  // bob's inbox flips to active on the pushed decision; the viewer renders.
  await row.getByRole("button", { name: "Open" }).waitFor({ timeout: 10_000 });
  await row.getByText("extended for you").waitFor();
  await shot(bob, "6-bob-extended");
  const viewer = await bob.context().newPage();
  await viewer.goto(`${SERVER.origin}/viewer/${id}`);
  await viewer
    .waitForFunction(
      () =>
        document.querySelector("[data-testid=status], .status")?.textContent
          ?.length !== 0,
      null,
      { timeout: 15_000 },
    )
    .catch(() => {});
  await viewer.waitForTimeout(3000);
  const errorShown = await viewer
    .getByText(/outside its access window|isn't available/i)
    .count();
  await shot(viewer, "7-bob-viewer");
  check(
    "P5-31 alice approves on Requests; bob's inbox reopens live and the viewer opens",
    badgeAfter === 0 && errorShown === 0,
    `badge after ${badgeAfter}, viewer errors ${errorShown}`,
  );
} catch (e) {
  check("run", false, String(e));
} finally {
  await browser.close();
}
if (problems.length) console.log("Problems:\n  " + problems.join("\n  "));
console.log(`Screenshots: ${out}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
