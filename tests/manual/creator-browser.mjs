/**
 * @module tests/manual/creator-browser
 *
 * Drives the milestone 8 creator/admin pages in a real Chrome/Edge, as
 * alice, bob and carol (each a fresh context presenting their test-PKI
 * cert, like viewer-browser.mjs). Walks the whole flow through the UI:
 * create + address, edit rules, revoke a license, enable sharing, share,
 * inbox, admin (people, audit chain, revocations), adding a person and
 * enrolling a certificate issued by testkit (standing in for the portal, as an
 * admin would), the new person in step 3's picker, removing them, revoke
 * the item.
 * Fails on any console error, CSP violation or unexpected HTTP error.
 *
 * Needs the `playwright` package; see viewer-browser.mjs for PLAYWRIGHT_HOME.
 *   node tests/manual/creator-browser.mjs [--channel chrome|msedge] [--out dir] [--headed]
 *
 * tests/e2e/creator.spec.ts is the Playwright Test version of this check.
 */
import { testkit } from "../lib/testkit.mjs";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  emails,
  PKI_OUT,
  SERVER,
  PKI_USER_DOMAIN,
  textLeft,
} from "../lib/drm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Loads `playwright` from PLAYWRIGHT_HOME when that is set: ES modules ignore NODE_PATH. */
const requireFrom = createRequire(
  process.env.PLAYWRIGHT_HOME
    ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js")
    : import.meta.url,
);
const { chromium } = requireFrom("playwright");

const args = process.argv.slice(2);
/**
 * --name value from argv, or the default. (Shared shape across the manual browser scripts.)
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
  flag("out", join(process.env.TEMP ?? "/tmp", `rudrm-creator-${Date.now()}`)),
);
mkdirSync(out, { recursive: true });

const results = [];
/**
 * Record one check; a failure throws at once so later steps never run on a broken premise.
 * Called by: the steps below.
 * @param {string} id - the test plan row and what it says
 * @param {boolean} ok - whether it passed
 * @param {string} [detail] - what was seen
 * @throws {Error} when the check failed
 */
const check = (id, ok, detail = "") => {
  results.push(`${id.padEnd(46)} ${ok ? "PASS" : "FAIL"}  ${detail}`);
  if (!ok) throw new Error(`${id} failed: ${detail}`);
};
/** Unexpected console errors, page errors and HTTP errors, from every page that `as` made. */
const problems = [];
/** Save a full-page screenshot as `<name>.png` in the output folder. Called by: the steps below. */
const shot = (page, name) =>
  page.screenshot({ path: join(out, `${name}.png`), fullPage: true });

/** Every page opened, so that a failure can screenshot them all. */
const pages = [];
const browser = await chromium.launch({
  channel,
  headless: !args.includes("--headed"),
});
/**
 * Fresh context + page as `who`, presenting their test-PKI cert via
 * Playwright's clientCertificates (no native cert picker). Console errors,
 * pageerrors and HTTP >= 400 are collected into `problems` (the script
 * fails at the end if any remain), unless they match an `allow` pattern.
 * Called by: the steps below, once for each person.
 * @param {string} who - a person with a certificate in PKI_OUT/web/users
 * @param {{allow?: RegExp[]}} [options] - messages that are expected and don't count
 * @returns {Promise<import("playwright").Page>}
 */
async function as(who, { allow = [] } = {}) {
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
  pages.push(page);
  const ok = (s) => allow.some((re) => re.test(s));
  page.on(
    "console",
    (m) =>
      m.type() === "error" &&
      !ok(m.text()) &&
      problems.push(`[${who}] console: ${m.text()}`),
  );
  page.on("pageerror", (e) => problems.push(`[${who}] page error: ${e}`));
  page.on(
    "response",
    (r) =>
      r.status() >= 400 &&
      !ok(`${r.status()} ${r.url()}`) &&
      problems.push(`[${who}] HTTP ${r.status()} ${r.url()}`),
  );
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

let itemId;
const title = `Browser check ${new Date().toISOString().slice(0, 16)}`;
try {
  // ---------------------------------------------------------------- alice
  const alice = await as("alice");
  await alice.goto(`${SERVER.origin}/content`);
  await alice.getByRole("heading", { name: "My content" }).waitFor();
  await alice.getByRole("link", { name: "Admin" }).waitFor();
  await alice.getByRole("table").waitFor();
  await shot(alice, "01-my-content");
  check("P8-20 My content lists items, admin sees Admin", true);

  await alice.getByRole("link", { name: "New item" }).click();
  await alice.getByLabel("Title").fill(title);
  // The editor: two paragraphs, an image through the editor's Image button, a third paragraph.
  const editor = alice.locator(".ProseMirror");
  await editor.click();
  await alice.keyboard.type("First paragraph of the browser check.");
  await alice.keyboard.press("Enter");
  await alice.keyboard.type("Second paragraph, ");
  await alice.keyboard.press("Control+b");
  await alice.keyboard.type("shared later");
  await alice.keyboard.press("Control+b");
  await alice.keyboard.press("Enter");
  await alice.getByRole("tab", { name: "Insert" }).click();
  const chooser = alice.waitForEvent("filechooser");
  await alice.getByRole("button", { name: "Add an image" }).click();
  await (await chooser).setFiles(join(HERE, "fixtures", "test-image.png"));
  await editor.locator("img").waitFor();
  await editor.press("Control+End");
  await alice.keyboard.press("Enter");
  await alice.keyboard.type("Third paragraph, kept back.");
  await alice.getByText("Now: 3 paragraphs and 1 image.").waitFor();
  await shot(alice, "02a-editor");
  await alice.getByRole("button", { name: "Next: rules" }).click();
  await alice
    .getByRole("heading", { name: "Devices it can be opened on" })
    .waitFor();
  await shot(alice, "02-new-rules");
  await alice.getByRole("button", { name: "Next: people" }).click();
  await alice.getByRole("combobox", { name: "Person to send to" }).click();
  await alice.getByRole("option", { name: /Bob/ }).click();
  await alice.getByRole("button", { name: "Add", exact: true }).click();
  await alice
    .getByRole("cell", {
      name: new RegExp(emails.bob().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    })
    .waitFor();
  await shot(alice, "03-new-people");
  await alice.getByRole("button", { name: "Next: check" }).click();
  await alice.getByText("3 paragraphs and 1 image", { exact: true }).waitFor();
  await alice.getByRole("button", { name: "Encrypt and create" }).click();
  await alice.waitForURL(/\/content\/[0-9a-f-]{36}$/, { timeout: 30000 });
  itemId = alice.url().split("/").pop();
  await alice.getByRole("img", { name: "State: Active" }).waitFor();
  await shot(alice, "04-item");
  const created = await api(alice, `/api/content/${itemId}`);
  const kinds = created.data.segments.map((x) => x.kind);
  check(
    "P8-21 create + address through the UI (text + image document)",
    created.data.contentType === "document" &&
      kinds.filter((k) => k === "rich_text").length === 3 &&
      kinds.includes("image_tile") &&
      created.data.recipients[0]?.email === emails.bob(),
    `item ${itemId}`,
  );

  // edit: key lifetime 15 min, and let Tier D share parts
  await alice.locator("#ttl").fill("15");
  await alice.locator("#ttl").blur();
  await alice
    .getByLabel("Share a part, Any browser (Tier D)")
    .click({ force: true });
  await alice.getByRole("button", { name: "Save changes" }).click();
  await alice.getByText("Changes saved").waitFor();
  const edited = await api(alice, `/api/content/${itemId}`);
  check(
    "P8-22 policy editor saves",
    edited.data.leaseTtlDefaultSeconds === 900 &&
      edited.data.policies.find((p) => p.tier === "D").canShare === true,
    "TTL 15 min, D can share parts",
  );

  // ---------------------------------------------------------------- bob
  const bob = await as("bob", { allow: [/403/, /admin role required/] });
  await bob.goto(`${SERVER.origin}/`);
  const lic = await api(bob, "/api/license", {
    method: "POST",
    body: { contentId: itemId, tier: "D" },
  });
  check("P8-23 bob (addressed) gets a license", lic.status === 200);

  await alice.reload();
  await alice.getByRole("cell", { name: "viewer", exact: true }).waitFor();
  await alice
    .getByRole("row", { name: /viewer/ })
    .getByRole("button", { name: "Revoke" })
    .click();
  await alice.getByRole("button", { name: "Revoke license" }).click();
  await alice.getByText("License revoked").waitFor();
  const acc = await api(alice, `/api/content/${itemId}/access`);
  check(
    "P8-24 revoke a license from the item page",
    acc.data.licenses[0].state === "revoked",
  );

  // Sharing happens in the viewer: highlight text, "Share selection…". The text
  // sits in a closed shadow root, so triple-click the second paragraph by position.
  await bob.goto(`${SERVER.origin}/viewer/${itemId}`);
  const surface = bob.locator(".viewer-surface");
  await surface.waitFor();
  await bob.getByRole("button", { name: "Share with…" }).click();
  await bob.getByRole("menuitem", { name: "Selected text" }).waitFor();
  check(
    "P8-25a no 'Entire document' where the item doesn't allow it",
    (await bob.getByRole("menuitem", { name: "Entire document" }).count()) ===
      0,
  );
  await bob.keyboard.press("Escape");
  const box = await surface.boundingBox();
  await bob.mouse.click(textLeft(box) + 120, box.y + 196, { clickCount: 3 }); // second paragraph
  await bob.getByRole("button", { name: "Share with…" }).click();
  await bob.getByRole("menuitem", { name: "Selected text" }).click();
  const dialog = bob.getByRole("dialog", { name: "Share" });
  await dialog.waitFor();
  check(
    "P8-25b the dialog names the highlighted block",
    (await dialog.innerText()).includes("block 2,"),
  );
  await dialog.locator(".p-multiselect").click();
  await bob.getByRole("option", { name: /Carol/ }).click();
  await bob.keyboard.press("Escape");
  await dialog
    .getByLabel("Note")
    .fill("Carol, the second paragraph is the one I meant.");
  await shot(bob, "05-share");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await bob.getByText(/Shared your selection with 1 person/).waitFor();
  check("P8-25 a recipient shares part of it", true);

  await bob.goto(`${SERVER.origin}/admin`);
  await bob.getByText("admin role required").first().waitFor();
  const bobNav = await bob
    .getByRole("navigation", { name: "Main" })
    .innerText();
  check(
    "P8-26 non-admin: no Admin link, admin page refuses",
    !bobNav.includes("Admin"),
  );

  // ---------------------------------------------------------------- carol
  const carol = await as("carol");
  await carol.goto(`${SERVER.origin}/inbox`);
  const row = carol.getByRole("row", { name: new RegExp(title) }).first();
  await row.waitFor();
  const rowText = await row.innerText();
  await shot(carol, "06-inbox");
  check(
    "P8-27 the share shows in carol's inbox with its note",
    /part 2/.test(rowText) &&
      /active/.test(rowText) &&
      rowText.includes("the one I meant"),
  );

  // ---------------------------------------------------------------- admin
  await alice.goto(`${SERVER.origin}/admin`);
  await alice
    .getByRole("cell", {
      name: new RegExp(emails.carol().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    })
    .waitFor();
  await shot(alice, "07-admin-people");
  await alice.getByRole("tab", { name: "Audit log" }).click();
  await alice
    .getByRole("button", { name: "Verify audit log integrity" })
    .click();
  // The page must give a verdict; whether the chain is intact is the API
  // suite's job (P8-18/P8-19), since a dev DB can carry an old break.
  const verdict = alice.getByText(
    /(Intact: all \d+ entries|Broken at entry \d+)/,
  );
  await verdict.waitFor();
  const chainText = await verdict.innerText();
  await shot(alice, "08-admin-audit");
  await alice.getByRole("tab", { name: "Revocations" }).click();
  await alice
    .getByRole("cell", { name: "revoked by creator" })
    .first()
    .waitFor();
  check("P8-28 admin: people, audit chain check, revocations", true, chainText);

  // ---------------------------------------------------------------- people
  const newEmail = `gus.${Date.now().toString(36)}@${PKI_USER_DOMAIN}`;
  /**
   * Issue (`add`) or revoke a person's certificate in the test PKI, as the certificate portal would.
   * Called by: the P8-32 and P8-34 steps.
   * @param {"add" | "revoke"} command
   * @param {string} email - becomes the certificate's CN
   * @returns {string} testkit's output
   */
  const userPki = (command, email) =>
    testkit(join(PKI_OUT, "web"), "user", command, email);
  await alice.getByRole("tab", { name: "People" }).click();
  await alice.getByRole("button", { name: "Add person…" }).click();
  await alice.getByLabel("Email").fill(newEmail);
  await alice.getByLabel("Display name").fill("Gus (browser check)");
  await alice.getByRole("button", { name: "Add person", exact: true }).click();
  const enrollDialog = alice.getByRole("dialog", {
    name: /Enroll a certificate for Gus/,
  });
  await enrollDialog.waitFor();
  const shownNumber = (
    await enrollDialog.locator(".user-number").innerText()
  ).trim();
  const shownSteps = await enrollDialog.innerText();
  await shot(alice, "10-add-person");
  check(
    "P8-31 add a person: user number, and sent to the portal",
    /^[1-9]\d{6}$/.test(shownNumber) &&
      shownSteps.includes("certificate portal"),
    shownNumber,
  );

  userPki("add", newEmail);
  await enrollDialog
    .locator('input[type="file"]')
    .setInputFiles(join(PKI_OUT, "web", "users", `${newEmail}.crt`));
  await alice
    .getByRole("button", { name: "Enroll certificate", exact: true })
    .click();
  await alice
    .getByText(`Certificate enrolled for Gus (browser check)`)
    .waitFor();
  const gusRow = alice.getByRole("row").filter({ hasText: newEmail });
  await gusRow.getByText("Classical, valid").waitFor();
  await shot(alice, "11-enrolled");
  const gus = await as(newEmail);
  await gus.goto(`${SERVER.origin}/content`);
  await gus.getByRole("heading", { name: "My content" }).waitFor();
  check("P8-32 enroll the issued .crt; the person signs in with it", true);

  await alice.goto(`${SERVER.origin}/content/new`);
  await alice.getByLabel("Title").fill("Picker check (not created)");
  await alice.locator(".ProseMirror").click();
  await alice.keyboard.type("Only to reach the people step.");
  await alice.getByRole("button", { name: "Next: rules" }).click();
  await alice.getByRole("button", { name: "Next: people" }).click();
  await alice.getByRole("combobox", { name: "Person to send to" }).click();
  await alice
    .getByRole("searchbox")
    .or(alice.locator(".p-select-filter"))
    .first()
    .fill(shownNumber);
  await alice.getByRole("option", { name: /Gus \(browser check\)/ }).waitFor();
  await shot(alice, "12-picker");
  await alice.keyboard.press("Escape");
  check(
    "P8-33 the new person is in step 3's picker (found by user number)",
    true,
  );

  await alice.goto(`${SERVER.origin}/admin`);
  await alice.getByTestId(`remove-${newEmail}`).click();
  await alice.getByRole("button", { name: "Remove", exact: true }).click();
  const banner = alice.getByRole("status").filter({ hasText: "removed." });
  await banner.waitFor();
  const removedText = await banner.innerText();
  await shot(alice, "13-removed");
  userPki("revoke", newEmail);
  const gone = await api(alice, "/api/users/directory");
  check(
    "P8-34 remove the person: disabled, sent to the portal, not a recipient",
    removedText.includes("certificate portal") &&
      !gone.data.some((d) => d.email === newEmail),
    removedText,
  );

  // ---------------------------------------------------------------- revoke item
  await alice.goto(`${SERVER.origin}/content/${itemId}`);
  await alice.getByRole("button", { name: "Revoke item…" }).click();
  await alice.getByRole("button", { name: "Revoke item", exact: true }).click();
  await alice.getByRole("img", { name: "State: Revoked" }).waitFor();
  await shot(alice, "09-revoked");
  const after = await api(alice, `/api/content/${itemId}/access`);
  check(
    "P8-29 revoke the item; its share goes too",
    after.data.shares.every((s) => s.state === "revoked"),
  );

  check(
    "P8-30 no console errors, CSP violations or HTTP errors",
    problems.length === 0,
    problems.join(" | "),
  );
} catch (e) {
  results.push(`error: ${e.message.split("\n")[0]}`);
  for (const [i, p] of pages.entries())
    await p
      .screenshot({ path: join(out, `fail-${i}.png`), fullPage: true })
      .catch(() => {});
  if (problems.length) results.push(...problems.map((p) => `  ${p}`));
  process.exitCode = 1;
} finally {
  await browser.close();
}
console.log(results.join("\n"));
console.log(`screenshots: ${out}`);
