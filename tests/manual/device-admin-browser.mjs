/**
 * @module tests/manual/device-admin-browser
 *
 * Drives Admin -> Devices in a real Chrome/Edge as alice (site/verify/test-plan.md P10-35):
 * a queued machine shows its code, is approved with the tick box, and moves to the
 * enrolled devices. Needs the `playwright` package (see creator-browser.mjs).
 * Prerequisites: the mTLS stack up and seeded (alice must be an admin); the
 * enrollment queue is fed by enrollRequest() below with fresh ML-DSA-87 + P-256
 * TPM-like keys, so no real device/TPM is needed - the server only sees a
 * correctly signed enrollment that lands in `pending` (no machine cert).
 *   node tests/manual/device-admin-browser.mjs [--channel chrome|msedge] [--out dir] [--headed]
 *
 * tests/e2e/device-admin.spec.ts is the Playwright Test version of this check.
 */
import { generateKeyPairSync } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { enrollRequest, SERVER, PKI_OUT} from "../lib/drm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Loads `playwright` from PLAYWRIGHT_HOME when that is set: ES modules ignore NODE_PATH. */
const requireFrom = createRequire(
  process.env.PLAYWRIGHT_HOME ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js") : import.meta.url,
);
const { chromium } = requireFrom("playwright");


const args = process.argv.slice(2);
/**
 * --name value from argv, or the default.
 * Called by: this script's own settings, below.
 * @param {string} n - flag name without the dashes
 * @param {string} [d] - value when the flag is absent
 * @returns {string | undefined}
 */
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const out = resolve(flag("out", join(process.env.TEMP ?? "/tmp", `rudrm-devadmin-${Date.now()}`)));
mkdirSync(out, { recursive: true });

const name = `p10-ui-${Date.now()}`;
const queued = await enrollRequest({
  mlDsa: generateKeyPairSync("ml-dsa-87"), tpm: generateKeyPairSync("ec", { namedCurve: "P-256" }), name,
});
if (queued.data?.status !== "pending") throw new Error(`not queued: ${JSON.stringify(queued.data)}`);

const browser = await chromium.launch({ channel: flag("channel", "chrome"), headless: !args.includes("--headed") });
const context = await browser.newContext({
  ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 },
  clientCertificates: [{
    origin: SERVER.origin,
    certPath: join(PKI_OUT, "web", "users", "alice.crt"),
    keyPath: join(PKI_OUT, "web", "users", "alice.key"),
  }],
});
const page = await context.newPage();
const problems = [];
page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
page.on("pageerror", (e) => problems.push(String(e)));
try {
  await page.goto(`${SERVER.origin}/admin`);
  await page.getByRole("tab", { name: "Devices" }).click();
  const row = page.getByRole("row").filter({ hasText: name });
  await row.waitFor();
  const code = queued.data.code;
  if (!(await row.innerText()).includes(code)) throw new Error(`row doesn't show code ${code}`);
  await page.screenshot({ path: join(out, "1-waiting.png"), fullPage: true });
  await row.getByRole("checkbox").check();
  await page.getByTestId("approve-selected").click();
  await page.getByRole("row").filter({ hasText: name }).filter({ hasText: "Approved" }).waitFor();
  await page.screenshot({ path: join(out, "2-approved.png"), fullPage: true });
  if (problems.length) throw new Error(`console errors: ${problems.join(" | ")}`);
  console.log(`PASS P10-35 ${name} (${code}) queued, approved in the console; screenshots in ${out}`);
} finally {
  await browser.close();
}
