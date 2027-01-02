/**
 * @module tests/manual/print-browser
 *
 * Print requests in a real Chrome/Edge: bob asks from the viewer
 * (justification dialog), alice approves on Requests (a clean print asks
 * "are you sure?"), bob is notified and the Print button appears.
 * Prerequisites: stack up and seeded; `playwright` via PLAYWRIGHT_HOME (see
 * viewer-browser.mjs). Does NOT drive an actual print (P12-25 stays manual) -
 * it verifies the request/approve/notify/button flow only.
 *   PLAYWRIGHT_HOME=<dir with playwright> node tests/manual/print-browser.mjs [--channel msedge] [--headed]
 *
 * tests/e2e/print.spec.ts is the Playwright Test version of this check.
 */
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { http, fixture, SERVER, PKI_OUT } from "../lib/drm.mjs";

/** `playwright` from PLAYWRIGHT_HOME when that is set: ES modules ignore NODE_PATH. */
const { chromium } = createRequire(
  process.env.PLAYWRIGHT_HOME
    ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js")
    : import.meta.url,
)("playwright");

const args = process.argv.slice(2);
const channel = args.includes("--channel")
  ? args[args.indexOf("--channel") + 1]
  : "chrome";
/**
 * Print one check (id padded for alignment); a failure sets a non-zero exit code.
 * Called by: the steps below.
 * @param {string} id - the test plan row and what it says
 * @param {boolean} cond - whether it passed
 */
const ok = (id, cond) => {
  console.log(`${id.padEnd(50)} ${cond ? "PASS" : "FAIL"}`);
  if (!cond) process.exitCode = 1;
};

const TITLE = `Print check ${Date.now()}`;
const res = await http(
  "alice",
  "POST",
  "/api/content",
  fixture("text-basic.json", {
    title: TITLE,
    policies: [{ tier: "D", canView: true, canRequestPrint: true }],
  }),
);
const itemId = res.data.id;

const browser = await chromium.launch({
  channel,
  headless: !args.includes("--headed"),
});
/**
 * Fresh page as `who` (test-PKI cert via clientCertificates).
 * Called by: the steps below, for bob and for alice.
 * @param {string} who - a person with a certificate in PKI_OUT/web/users
 * @returns {Promise<import("playwright").Page>}
 */
const as = async (who) =>
  (
    await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 900 },
      clientCertificates: [
        {
          origin: SERVER.origin,
          certPath: join(PKI_OUT, "web", "users", `${who}.crt`),
          keyPath: join(PKI_OUT, "web", "users", `${who}.key`),
        },
      ],
    })
  ).newPage();
try {
  const bob = await as("bob");
  await bob.goto(`${SERVER.origin}/viewer/${itemId}`);
  await bob.getByRole("button", { name: "Print…" }).click();
  await bob.getByRole("menuitem", { name: "Protected document…" }).click();
  await bob
    .getByLabel("Why do you need to print it?")
    .fill("Taking it to the Monday review.");
  await bob.getByRole("button", { name: "Send request" }).click();
  await bob.getByText("Print request sent.").waitFor();
  ok("P12-20 bob asks from the viewer", true);
  await bob.getByRole("button", { name: "Print…" }).click();
  await bob
    .getByRole("menuitem", { name: "Without visible watermark…" })
    .click();
  await bob
    .getByLabel("Why do you need to print it?")
    .fill("Needs a clean copy for the board pack.");
  await bob.getByRole("button", { name: "Send request" }).click();
  await bob.getByRole("dialog").waitFor({ state: "hidden" });

  const alice = await as("alice");
  await alice.goto(`${SERVER.origin}/requests`);
  const rows = alice.locator('[data-testid="waiting"] tr', { hasText: TITLE });
  await rows.first().waitFor();
  ok(
    "P12-21 alice sees the justifications",
    (await rows.allInnerTexts()).join().includes("Monday review"),
  );
  await rows
    .filter({ hasText: "Taking it to the Monday" })
    .getByRole("button", { name: "Approve" })
    .click();
  await bob.getByText("Print approved").first().waitFor();
  await bob.getByRole("button", { name: "Print…" }).click();
  await bob
    .getByRole("menuitem", { name: "Protected document: print now" })
    .waitFor();
  await bob.keyboard.press("Escape");
  ok("P12-22 bob is notified and can print", true);

  await rows
    .filter({ hasText: "clean copy" })
    .getByRole("button", { name: "Approve" })
    .click();
  const sure = alice.getByRole("dialog", { name: /without visible watermark/ });
  await sure.waitFor();
  ok(
    "P12-23 a clean approval asks 'are you sure'",
    (await sure.innerText()).includes("Are you sure?"),
  );
  await sure.getByRole("button", { name: "Yes, approve" }).click();
  await bob
    .getByText("Print without visible watermark approved")
    .first()
    .waitFor();
  ok("P12-24 bob is notified of the clean approval", true);
} finally {
  await browser.close();
}
