/**
 * @module tests/manual/csrf-browser
 *
 * Cross-site request forgery check (threat model T-21, site/verify/test-plan.md
 * P9-50/P9-51), in real Chrome/Edge through Playwright's clientCertificates.
 * The browser presents the client certificate to the RUDRM origin on its
 * own, like a cookie (with AutoSelectCertificateForUrls, silently), so a page
 * on another origin can make it send requests. This serves a hostile page on
 * http://127.0.0.1:<port> that auto-submits an ordinary form (form-encoded, a
 * "simple" request with no CORS preflight) to POST /api/share as bob.
 *
 *   PLAYWRIGHT_HOME=<dir> node tests/manual/csrf-browser.mjs [--channel chrome|msedge] [--headed]
 *
 * PASS means the server refused it (403) and no share was created.
 * Needs the stack up and seeded, and docker on PATH (to look for the share).
 *
 * tests/e2e/csrf.spec.ts is the Playwright Test version of this check.
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
  emails,
  fixture,
  http,
  SERVER,
  CONTAINERS,
  PKI_OUT,
} from "../lib/drm.mjs";

/** Loads `playwright` from PLAYWRIGHT_HOME when that is set: ES modules ignore NODE_PATH. */
const requireFrom = createRequire(
  process.env.PLAYWRIGHT_HOME
    ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js")
    : import.meta.url,
);
const { chromium } = requireFrom("playwright");

const args = process.argv.slice(2);
const channel = args.includes("--channel")
  ? args[args.indexOf("--channel") + 1]
  : "chrome";
/**
 * Run one SQL statement in the dev Postgres container, returning trimmed tuples-only output.
 * Called by: the check for a forged share, at the end.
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

// An item addressed to bob on E and D; its E policy allows sharing the whole item.
const made = await http(
  "alice",
  "POST",
  "/api/content",
  fixture("text-basic.json", {
    title: `CSRF check ${Date.now()}`,
    recipients: [{ email: emails.bob(), allowedTiers: ["E", "D"] }],
  }),
);
if (made.status !== 200) throw new Error(`create failed: HTTP ${made.status}`);
const contentId = made.data.id;

// A plain HTML form: application/x-www-form-urlencoded is a "simple" request
// (no CORS preflight), and h3's readBody turns it into an object, so flat
// fields are enough. range is left out, so the share is the whole item.
const fields = {
  contentId,
  sharedToEmail: emails.carol(),
  tier: "E",
  contextNote: "forged",
};
/**
 * Escape a value for a double-quoted HTML attribute in the hostile page.
 * Called by: the template of the hostile page.
 * @param {string} s
 * @returns {string}
 */
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const page = `<!doctype html><title>Nothing to see</title>
<iframe name="sink" id="sink"></iframe>
<form id="f" method="POST" action="${SERVER.origin}/api/share" target="sink">
${Object.entries(fields)
  .map(([k, v]) => `  <input type="hidden" name="${k}" value="${esc(v)}">`)
  .join("\n")}
</form>
<script>document.getElementById("f").submit()</script>`;
const site = createServer((_, res) =>
  res.writeHead(200, { "content-type": "text/html" }).end(page),
);
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const evil = `http://127.0.0.1:${site.address().port}/`;

const browser = await chromium.launch({
  channel,
  headless: !args.includes("--headed"),
});
let status;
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
  const tab = await context.newPage();
  const response = tab.waitForResponse((r) => r.url().endsWith("/api/share"), {
    timeout: 15_000,
  });
  await tab.goto(evil);
  status = (await response).status();
} finally {
  await browser.close();
  site.close();
}
const forged = Number(
  psql(
    `select count(*) from shares where content_id = '${contentId}' and context_note = 'forged'`,
  ),
);
const ok = status === 403 && forged === 0;
console.log(
  `${ok ? "PASS" : "FAIL"} P9-51 cross-site form POST /api/share from ${evil}: HTTP ${status}, forged shares created: ${forged}`,
);
process.exit(ok ? 0 : 1);
