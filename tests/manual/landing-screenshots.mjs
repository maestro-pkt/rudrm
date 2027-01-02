/**
 * @module tests/manual/landing-screenshots
 *
 * Regenerates the landing page's screenshots (server/app/assets/landing/*.jpg)
 * from the live mTLS stack: creates one demo item as alice for bob, then
 * photographs the console and the viewer. Needs the stack up and seeded, and
 * `playwright` (see viewer-browser.mjs for PLAYWRIGHT_HOME).
 * Side effect: writes commit-ready JPEGs into server/app/assets/landing/ and site/public/landing/ and
 * leaves one demo content item in the dev DB - re-running creates another.
 *   node tests/manual/landing-screenshots.mjs [--channel chrome|msedge]
 */
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { emails, PKI_OUT, SERVER } from "../lib/drm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Loads `playwright` from PLAYWRIGHT_HOME when that is set: ES modules ignore NODE_PATH. */
const requireFrom = createRequire(
  process.env.PLAYWRIGHT_HOME
    ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js")
    : import.meta.url,
);
const { chromium } = requireFrom("playwright");

/** Where the landing page's pictures are. LandingPage.vue shows the .jpg files from here. */
const OUT = resolve(HERE, "..", "..", "server", "app", "assets", "landing");
const channel = process.argv.includes("--channel")
  ? process.argv[process.argv.indexOf("--channel") + 1]
  : "chrome";
mkdirSync(OUT, { recursive: true });

/** Title of the demo item, also used to find it in bob's inbox. */
const TITLE = "Board pack: Q3 outlook";
/** The demo item's text. Fictional. */
const PARAS = [
  "Revenue for the quarter came in at 4.2 million, 12 percent above plan, driven by the two enterprise renewals signed in August.",
  "Margins were flat. The cost of the new data center lands in Q4, so we expect a one-off dip before the savings begin.",
  "Hiring is paused until the board agrees the budget. Three offers are open and will be held for two weeks.",
  "Please keep this pack to yourselves until the announcement. It names two customers who have not agreed to be public.",
];
const png = `data:image/png;base64,${readFileSync(join(HERE, "fixtures", "test-image.png")).toString("base64")}`;

const browser = await chromium.launch({ channel, headless: true });
/**
 * Fresh page as `who` (test-PKI cert via clientCertificates); alice gets a taller viewport for the full-height shot.
 * Called by: the two halves of the script below.
 * @param {string} who - a person with a certificate in PKI_OUT/web/users
 * @returns {Promise<import("playwright").Page>}
 */
const as = async (who) => {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: who === "alice" ? 1180 : 800 },
    clientCertificates: [
      {
        origin: SERVER.origin,
        certPath: join(PKI_OUT, "web", "users", `${who}.crt`),
        keyPath: join(PKI_OUT, "web", "users", `${who}.key`),
      },
    ],
  });
  return context.newPage();
};
/**
 * Scroll to top and save a JPEG (quality 82) as <name>.jpg in the landing assets.
 * Called by: the steps below.
 * @param {import("playwright").Page} page
 * @param {string} name - file name without extension
 * @returns {Promise<Buffer>}
 */
const shot = async (page, name) => {
  await page.evaluate(() => scrollTo(0, 0));
  return page.screenshot({
    path: join(OUT, `${name}.jpg`),
    type: "jpeg",
    quality: 82,
  });
};

try {
  const alice = await as("alice");
  await alice.goto(`${SERVER.origin}/content/new`);
  await alice.locator(".ProseMirror").waitFor(); // hydrated: typing before that is lost
  await alice.getByLabel("Title").fill(TITLE);
  const editor = alice.locator(".ProseMirror");
  await editor.click();
  for (const p of PARAS) {
    await alice.keyboard.type(p);
    await alice.keyboard.press("Enter");
  }
  await alice.getByRole("button", { name: "Metadata" }).click();
  for (const [i, [tag, value]] of [
    ["Author", "Priya Raman"],
    ["Reference", "BP-2026-Q3"],
    ["Handling", "Board only"],
  ].entries()) {
    await alice.getByRole("button", { name: "Add", exact: true }).click();
    await alice.getByLabel(`Tag ${i + 1}`).fill(tag);
    await alice.getByLabel(`Value ${i + 1}`).fill(value);
  }
  await shot(alice, "create");
  await alice.getByRole("button", { name: "Next: rules" }).click();
  await alice
    .getByRole("heading", { name: "Devices it can be opened on" })
    .waitFor();
  await shot(alice, "rules");

  // The demo item itself, made through the API so its rules are known.
  const made = await alice.evaluate(
    async ([title, paras, png, meta, reader]) => {
      const html =
        paras.map((p) => `<p>${p}</p>`).join("") + `<p><img src="${png}"></p>`;
      const r = await fetch("/api/content", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title,
          contentType: "document",
          html,
          metadata: meta,
          notBefore: new Date(Date.now() - 3600e3).toISOString(),
          notAfter: new Date(Date.now() + 7 * 864e5).toISOString(),
          leaseTtlDefaultSeconds: 600,
          allowedTiers: ["E", "D"],
          policies: [
            { tier: "D", canView: true, canShare: true, canShareWhole: false },
            {
              tier: "E",
              canView: true,
              canShare: true,
              canShareWhole: true,
              canClipWord: true,
              canClipPpt: true,
            },
          ],
          recipients: [{ email: reader, allowedTiers: ["D"] }],
        }),
      });
      return { status: r.status, data: await r.json() };
    },
    [
      TITLE,
      PARAS,
      png,
      [
        { tag: "Author", value: "Priya Raman" },
        { tag: "Reference", value: "BP-2026-Q3" },
        { tag: "Handling", value: "Board only" },
      ],
      emails.bob(),
    ],
  );
  if (made.status !== 200)
    throw new Error(`create failed: ${JSON.stringify(made)}`);

  const bob = await as("bob");
  await bob.goto(`${SERVER.origin}/inbox`);
  await bob.getByText(TITLE).first().waitFor();
  await shot(bob, "inbox");
  await bob.goto(`${SERVER.origin}/viewer/${made.data.id}`);
  await bob.locator(".viewer-toolbar").waitFor();
  await bob.getByRole("button", { name: "Metadata" }).click();
  await bob.waitForTimeout(2500);
  await shot(bob, "viewer");
  // The docs site's home page (rudrm.org) serves its own copies.
  for (const n of ["viewer", "create", "rules", "inbox"])
    copyFileSync(
      join(OUT, `${n}.jpg`),
      resolve(HERE, "..", "..", "site", "public", "landing", `${n}.jpg`),
    );
  console.log("wrote", OUT, "and site/public/landing");
} finally {
  await browser.close();
}
