/**
 * @module tests/manual/viewer-tier-e
 *
 * Tier E end to end (threat model T-17, T-19, T-20; test plan P9-25 to P9-33 and
 * P9-86 to P9-88).
 *
 * Tier E content is shown only in rudrm-agent's protected viewer: the agent's own
 * window, excluded from screen capture, hosting the viewer page in WebView2.
 * In Edge, the RUDRM extension can only open that window. This script checks
 * both halves:
 *   - Edge with the unpacked extension (the agent registered as its native
 *     host): an E-only item isn't shown in the browser and the protected
 *     viewer opens; an E-or-D item is Tier D in the browser.
 *   - The protected viewer itself, driven over the DevTools protocol, which
 *     only a debug build with HKCU\Software\RUDRM\EnableTestAutomation = 1
 *     allows (--debug-port): Tier E with the agent's token, capture blocked
 *     (a screen capture of the window shows the magenta backdrop behind it),
 *     renewal, device revocation, and navigation pinned to the item.
 *
 * Needs, beyond viewer-browser.mjs's setup (PLAYWRIGHT_HOME, stack up and seeded):
 *   - rudrm-agent built in release *and* debug (cargo build; cargo build --release),
 *     each with a rudrm-agent-config.json for device-01 beside it; the release one
 *     also with com.rudrm.agent.json, registered under HKCU (extension/README.md);
 *   - alice's client certificate in her Windows store (the protected viewer
 *     picks it from there; Playwright doesn't present it);
 *   - HKCU\Software\RUDRM\EnableTestAutomation = 1.
 * This runs as alice, with device-01. Headed:
 * windows open on the desktop. About 3 minutes.
 *
 *   node tests/manual/viewer-tier-e.mjs [--out dir]
 *
 * Windows only. tests/e2e has no version of this check: it needs the agent, Edge and a desktop.
 */
import { createRequire } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  emails,
  fixture,
  http,
  SERVER,
  CONTAINERS,
  PKI_OUT,
} from "../lib/drm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
/** Loads `playwright` from PLAYWRIGHT_HOME when that is set: ES modules ignore NODE_PATH. */
const requireFrom = createRequire(
  process.env.PLAYWRIGHT_HOME
    ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js")
    : import.meta.url,
);
const { chromium } = requireFrom("playwright");

/** The unpacked RUDRM extension. */
const EXTENSION = join(ROOT, "extension");
/** The debug agent, the only build that accepts --debug-port. */
const AGENT_DEBUG = join(ROOT, "agent", "target", "debug", "rudrm-agent.exe");
/** The release agent: the extension's native host, and the build that must refuse --debug-port. */
const AGENT_RELEASE = join(
  ROOT,
  "agent",
  "target",
  "release",
  "rudrm-agent.exe",
);
/** Opens the magenta backdrop and captures a window's rectangle. */
const CAPTURE = join(HERE, "capture-window.ps1");

/** Title of the protected viewer's window, which is how it is found. */
const WINDOW_TITLE = "RUDRM protected viewer";
const args = process.argv.slice(2);
/**
 * --name value from argv, or the default.
 * Called by: the --out setting below.
 * @param {string} name - flag name without the dashes
 * @param {string} [dflt] - value when the flag is absent
 * @returns {string | undefined}
 */
const flag = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const out = resolve(
  flag("out", join(process.env.TEMP ?? "/tmp", `rudrm-tier-e-${Date.now()}`)),
);
mkdirSync(out, { recursive: true });

/**
 * Run one SQL statement in the dev Postgres container.
 * Called by: the checks below, and licenses().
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
/**
 * Run a .ps1 file with powershell.exe (capture-window.ps1) and return trimmed stdout.
 * Called by: the P9-29 checks.
 * @param {string} script - the .ps1 file
 * @param {...string} a - its arguments
 * @returns {string}
 */
const ps = (script, ...a) =>
  execFileSync(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...a],
    { encoding: "utf8" },
  ).trim();
/**
 * Promise-based sleep for the lease-timing waits.
 * Called by: openProtected() and the checks below.
 * @param {number} ms
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
/**
 * Append one formatted PASS/FAIL line for the final report.
 * Called by: the checks below.
 * @param {string} id - the test plan row and what it says
 * @param {boolean} ok - whether it passed
 * @param {string} [detail] - what was seen
 */
const check = (id, ok, detail = "") =>
  results.push(`${id.padEnd(60)} ${ok ? "PASS" : "FAIL"}  ${detail}`);

/**
 * Create a text item as alice from the text-basic fixture plus overrides; returns its id (throws on HTTP error).
 * Called by: the setup below, for the two items used here.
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
/** An item that only alice, who makes it, can open, and only on Tier E. */
const E_ONLY = {
  allowedTiers: ["E"],
  policies: [{ tier: "E", canView: true }],
  recipients: [],
};
/**
 * Tiers of every license issued for an item, oldest first, space-separated ("" if none) - proves browser vs viewer issuance.
 * Called by: the P9-26 and P9-27 checks.
 * @param {string} id - the item
 * @returns {string}
 */
const licenses = (id) =>
  psql(
    `select coalesce(string_agg(tier::text, ' ' order by issued_at), '') from licenses where content_id = '${id}'`,
  );
// The agent restricts its own process, so its command line can't be read and
// Stop-Process is refused. Viewers this run started are those with the viewer's
// window title whose process id wasn't there before; they are ended through a
// terminate-only handle.
/** Run one PowerShell command and return its output. Called by: agentPids() and killViewers(). */
const powershell = (command) =>
  execFileSync("powershell", ["-NoProfile", "-Command", command], {
    encoding: "utf8",
  }).trim();
/**
 * PIDs of rudrm-agent processes matching a PowerShell Where-Object filter (default: all).
 * Called by: `before` and newViewers().
 * @param {string} [filter] - condition on `$_`, the process
 * @returns {number[]}
 */
const agentPids = (filter = "$true") =>
  powershell(
    `Get-Process rudrm-agent -ErrorAction SilentlyContinue | Where-Object { ${filter} } | ForEach-Object Id; exit 0`,
  )
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);
/** Agents that were running already, which killViewers() must leave alone. */
const before = new Set(agentPids());
/** Process ids of the viewers that this run opened. Called by: killViewers() and the P9-26 check. */
const newViewers = () =>
  agentPids(`$_.MainWindowTitle -eq '${WINDOW_TITLE}'`).filter(
    (pid) => !before.has(pid),
  );
/**
 * Terminate the viewer processes this run started, via a terminate-only handle (see the note on
 * the agent's process above).
 * Called by: the P9-26 check and the final cleanup.
 */
function killViewers() {
  const pids = newViewers();
  if (!pids.length) return;
  powershell(
    `Add-Type -Namespace W -Name K -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool i, int p); [DllImport("kernel32.dll")] public static extern bool TerminateProcess(IntPtr h, uint c);'; ` +
      pids
        .map(
          (pid) =>
            `[void][W.K]::TerminateProcess([W.K]::OpenProcess(1, $false, ${pid}), 0)`,
        )
        .join("; "),
  );
}

/**
 * Send one message over the protected viewer's bridge, as the page would.
 * Called by: the P9-87 and P9-88 checks.
 * @param {import("playwright").Page} page - the protected viewer's page
 * @param {object} message - as the viewer sends it, without an id
 * @returns {Promise<any>} the agent's reply
 */
const bridge = (page, message) =>
  page.evaluate(
    (m) =>
      new Promise((done) => {
        const host = window.chrome.webview;
        const id = 1_000_000 + Math.floor(Math.random() * 1_000_000);
        const reply = (e) => {
          if (e.data?.id !== id) return;
          host.removeEventListener("message", reply);
          done(e.data);
        };
        host.addEventListener("message", reply);
        host.postMessage({ ...m, id });
      }),
    message,
  );

/**
 * What the viewer page shows, and which tier, capture state and key holder it reports.
 * Called by: the checks below.
 * @param {import("playwright").Page} page
 * @returns {Promise<{tier: string, capture: string, keys: string, alert: string, shown: boolean, url: string}>}
 */
async function viewerState(page) {
  return page.evaluate(() => {
    const root = document.querySelector(".viewer-root");
    const surface = document.querySelector(".viewer-surface");
    return {
      tier: root?.getAttribute("data-tier") ?? "",
      capture: root?.getAttribute("data-capture") ?? "",
      keys: root?.getAttribute("data-key-holder") ?? "",
      alert:
        (
          document.querySelector("[role=alert]") ??
          document.querySelector("[role=status]")
        )?.textContent?.trim() ?? "",
      shown: !!surface && getComputedStyle(surface).display !== "none",
      url: location.href,
    };
  });
}
/**
 * Wait until the viewer page has come to any result: content, a notice or an error.
 * Called by: the checks below, after each load.
 * @param {import("playwright").Page} page
 */
async function settle(page) {
  await Promise.race([
    page
      .locator(".viewer-toolbar")
      .waitFor({ state: "visible", timeout: 30000 }),
    page.locator("[role=alert]").waitFor({ timeout: 30000 }),
    page.locator("[role=status]").waitFor({ timeout: 30000 }),
    page.locator("text=/^Error:/").waitFor({ timeout: 30000 }),
  ]);
  await page.waitForTimeout(300);
}

/**
 * Start the debug agent's protected viewer and attach to it over CDP.
 * Called by: the protected viewer's checks below.
 * @param {string} contentId - the item to open
 * @param {number} port - DevTools port, a different one for each viewer
 * @param {string[]} [extra] - more arguments for the agent
 * @returns {Promise<{child: import("node:child_process").ChildProcess, browser: import("playwright").Browser, page: import("playwright").Page}>}
 * @throws {Error} when the agent exits, or no viewer page appears
 */
async function openProtected(contentId, port, extra = []) {
  const child = spawn(
    AGENT_DEBUG,
    [
      "viewer",
      "--content",
      contentId,
      "--user",
      emails.alice(),
      "--debug-port",
      String(port),
      ...extra,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null)
      throw new Error(`viewer exited ${child.exitCode}: ${stderr.trim()}`);
    let browser;
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(500);
      continue;
    }
    for (let j = 0; j < 40; j++) {
      const page = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().includes("/viewer/"));
      if (page) return { child, browser, page };
      await sleep(250);
    }
    throw new Error("no viewer page in the protected viewer");
  }
  throw new Error(`protected viewer didn't come up: ${stderr.trim()}`);
}

const device = psql(
  "select id from devices where name like '%device-01%' limit 1",
);
if (!device) throw new Error("no device-01: re-seed the DB");
const cert = [
  {
    origin: SERVER.origin,
    certPath: join(PKI_OUT, "web", "users", "alice.crt"),
    keyPath: join(PKI_OUT, "web", "users", "alice.key"),
  },
];
const eOnly = await create({
  ...E_ONLY,
  title: "Tier E: E only",
  leaseTtlDefaultSeconds: 60,
});
const both = await create({ title: "Tier E: E or D" });
const backdrop = spawn(
  "powershell",
  ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", CAPTURE, "-Backdrop"],
  { stdio: "ignore" },
);

try {
  // ================================================ Edge with the extension
  // Policy can't be set from here, so a development build reads the server from this
  // file (gitignored, never packaged by extension/build-package.ps1).
  process.env.RUDRM_AGENT_USER = emails.alice(); // the extension no longer names a user; Edge passes this on to the host
  writeFileSync(
    join(EXTENSION, "test-server.json"),
    JSON.stringify({ server: SERVER.origin }),
  );
  const ctx = await chromium.launchPersistentContext(join(out, "profile"), {
    channel: "msedge",
    headless: false,
    ignoreHTTPSErrors: true,
    clientCertificates: cert,
    args: [
      `--disable-extensions-except=${EXTENSION}`,
      `--load-extension=${EXTENSION}`,
    ],
  });
  try {
    const sw =
      ctx.serviceWorkers()[0] ??
      (await ctx
        .waitForEvent("serviceworker", { timeout: 10000 })
        .catch(() => null));
    check(
      "P9-25 the extension loads with its fixed ID",
      !!sw?.url().includes("jhkemedbachcidmohmgpdjemkocgofnk"),
      sw?.url() ?? "no service worker",
    );

    const p1 = await ctx.newPage();
    await p1.goto(`${SERVER.origin}/viewer/${eOnly}`);
    await settle(p1);
    await p1.waitForTimeout(4000); // the native host starts the viewer
    const s1 = await viewerState(p1);
    await p1.screenshot({ path: join(out, "26-browser-e-only.png") });
    const opened = newViewers().length;
    check(
      "P9-26 browser, E-only: not shown; the protected viewer opens",
      !s1.shown &&
        /opens in the protected viewer/.test(s1.alert) &&
        opened >= 1,
      `${opened} viewer process(es); "${s1.alert.slice(0, 120)}"`,
    );
    killViewers();
    await sleep(500);
    const lic1 = licenses(eOnly);
    check(
      "P9-26 browser, E-only: no Tier D license (the opened viewer may hold an E one)",
      !/D/.test(lic1),
      lic1 || "none",
    );

    const p2 = await ctx.newPage();
    await p2.goto(`${SERVER.origin}/viewer/${both}`);
    await settle(p2);
    const s2 = await viewerState(p2);
    const button = await p2
      .getByRole("button", { name: "Open in protected viewer" })
      .isVisible();
    check(
      "P9-27 browser, E-or-D: Tier D, with 'Open in protected viewer'",
      s2.shown &&
        s2.tier === "D" &&
        s2.keys === "worker" &&
        button &&
        licenses(both) === "D",
      `tier ${s2.tier}, keys ${s2.keys}, button ${button}; licenses ${licenses(both)}`,
    );

    // P11-01..03: the bridge answers the configured server's origin only.
    /**
     * Post a message to the page as the viewer does, and return the extension's reply, or null
     * when none came in 3 seconds. Called by: the P11-01 to P11-03 checks.
     */
    const ask = (page, msg) =>
      page.evaluate(
        (m) =>
          new Promise((resolveReply) => {
            const id = crypto.randomUUID();
            const on = (e) => {
              if (
                e.source === window &&
                e.data?.source === "rudrm-extension" &&
                e.data.id === id
              ) {
                window.removeEventListener("message", on);
                resolveReply(e.data);
              }
            };
            window.addEventListener("message", on);
            window.postMessage(
              { source: "rudrm-page", id, ...m },
              location.origin,
            );
            setTimeout(() => resolveReply(null), 3000);
          }),
        msg,
      );
    const ok1 = await ask(p2, { type: "ping" });
    check(
      "P11-01 the configured server's page gets an answer to ping",
      ok1?.ok === true,
      JSON.stringify(ok1),
    );
    const bad1 = await ask(p2, {
      type: "open-viewer",
      contentId: "not-a-uuid",
    });
    check(
      "P11-02 open-viewer with a non-UUID is refused",
      bad1?.ok === false && /UUID/.test(bad1.error ?? ""),
      JSON.stringify(bad1),
    );
    const other = await ctx.newPage();
    await other.route("https://other.example/viewer/x", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: "<html><body>x</body></html>",
      }),
    );
    await other.goto("https://other.example/viewer/x");
    const none = await ask(other, { type: "ping" });
    const noneOpen = await ask(other, {
      type: "open-viewer",
      contentId: eOnly,
    });
    check(
      "P11-03 a page on another origin gets no answer",
      none === null && noneOpen === null,
      `${JSON.stringify(none)} ${JSON.stringify(noneOpen)}`,
    );
  } finally {
    await ctx.close();
    rmSync(join(EXTENSION, "test-server.json"), { force: true });
  }

  // ================================================ Edge without the extension (P11-04..05)
  {
    const plain = await chromium.launchPersistentContext(
      join(out, "profile-plain"),
      {
        channel: "msedge",
        headless: false,
        ignoreHTTPSErrors: true,
        clientCertificates: cert,
      },
    );
    try {
      /** The only form of link the page may offer. */
      const link = (id) => `rudrm://open?content=${id}`;
      const a = await plain.newPage();
      await a.goto(`${SERVER.origin}/viewer/${both}`);
      await settle(a);
      const hrefB = await a
        .getByRole("link", { name: "Open in protected viewer" })
        .getAttribute("href")
        .catch(() => null);
      const sB = await viewerState(a);
      check(
        "P11-04 no extension, E-or-D: Tier D shown, link is rudrm://open?content=<id> and nothing else",
        sB.shown && hrefB === link(both),
        `${hrefB} shown ${sB.shown}`,
      );
      const b = await plain.newPage();
      await b.goto(`${SERVER.origin}/viewer/${eOnly}`);
      await settle(b);
      const hrefE = await b
        .getByRole("link", { name: "Open protected viewer" })
        .getAttribute("href")
        .catch(() => null);
      const sE = await viewerState(b);
      check(
        "P11-05 no extension, E-only: nothing shown, link offered",
        !sE.shown && hrefE === link(eOnly),
        `${hrefE} shown ${sE.shown}`,
      );
    } finally {
      await plain.close();
    }
  }

  // ================================================ the protected viewer
  let refused = "";
  try {
    execFileSync(
      AGENT_RELEASE,
      ["viewer", "--content", eOnly, "--debug-port", "9339"],
      { encoding: "utf8", stdio: "pipe" },
    );
  } catch (e) {
    refused = String(e.stderr);
  }
  check(
    "P9-33 release build refuses --debug-port",
    /need a debug build/.test(refused),
    refused.trim().slice(0, 100),
  );

  {
    const { child, browser, page } = await openProtected(eOnly, 9333);
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    try {
      await settle(page);
      const s = await viewerState(page);
      await page.screenshot({ path: join(out, "28-protected.png") });
      check(
        "P9-28 protected viewer: E-only item renders as Tier E",
        s.shown && s.tier === "E" && s.capture === "protected",
        `tier ${s.tier}, capture "${s.capture}" ${s.alert.slice(0, 80)}`,
      );
      const lic = psql(
        `select tier || ' ' || coalesce(attested_device_id::text, '-') || ' ' || id from licenses where content_id = '${eOnly}' order by issued_at desc limit 1`,
      ).split(" ");
      check(
        "P9-28 its license is Tier E, bound to the attested device",
        lic[0] === "E" && lic[1] === device,
        lic.slice(0, 2).join(" "),
      );

      const cap = JSON.parse(
        ps(
          CAPTURE,
          "-Title",
          WINDOW_TITLE,
          "-Out",
          join(out, "29-capture-protected.png"),
        ),
      );
      check(
        "P9-29 a screen capture of the window doesn't contain it",
        cap.magenta > 0.9 && cap.white < 0.05,
        `magenta ${cap.magenta}, white ${cap.white} (${cap.w}x${cap.h})`,
      );

      // Lease keys stay in the agent: reload with every Worker counted.
      await page.addInitScript(() => {
        window.__workers = 0;
        const Real = window.Worker;
        window.Worker = class extends Real {
          constructor(...a) {
            window.__workers++;
            super(...a);
          }
        };
      });
      await page.reload();
      await settle(page);
      const k = await viewerState(page);
      const workers = await page.evaluate(() => window.__workers);
      check(
        "P9-86 Tier E keys are held by the agent; no decrypt Worker",
        k.shown && k.keys === "agent" && workers === 0,
        `key holder "${k.keys}", ${workers} Worker(s) ${k.alert.slice(0, 80)}`,
      );
      const licE = psql(
        `select id from licenses where content_id = '${eOnly}' order by issued_at desc limit 1`,
      );

      // Navigation is pinned to this item's viewer page.
      await page
        .evaluate((u) => {
          location.href = u;
        }, `${SERVER.origin}/content`)
        .catch(() => {});
      await page.waitForTimeout(1500);
      const url = page.url();
      check(
        "P9-32 navigation away from the item is refused",
        url.includes(`/viewer/${eOnly}`),
        url,
      );

      // A 60 s lease renews at 48 s, with a fresh token from the agent.
      await page.waitForTimeout(50_000);
      const [count, maxRenewal] = psql(
        `select count(*) || ' ' || coalesce(max(renewal_count), 0) from leases where license_id = '${licE}'`,
      )
        .split(" ")
        .map(Number);
      check(
        "P9-30 Tier E lease renews in the protected viewer",
        count >= 2 && maxRenewal >= 1 && (await viewerState(page)).shown,
        `${count} leases, renewal ${maxRenewal}`,
      );

      // ...and the agent now holds the keys of the renewed lease.
      const segment = psql(
        `select id from segments where content_id = '${eOnly}' order by segment_index limit 1`,
      );
      const leaseNow = psql(
        `select id from leases where license_id = '${licE}' order by renewal_count desc limit 1`,
      );
      const blob = await page.evaluate(
        async (u) =>
          btoa(
            String.fromCharCode(
              ...new Uint8Array(await (await fetch(u)).arrayBuffer()),
            ),
          ),
        `/api/segment/${segment}?leaseId=${leaseNow}`,
      );
      const opened = await bridge(page, {
        type: "decrypt",
        segmentId: segment,
        blob,
      });
      check(
        "P9-87 after renewal the agent decrypts under the new lease",
        maxRenewal >= 1 && opened.ok === true && !!opened.plaintext,
        opened.ok ? "decrypted" : String(opened.error),
      );

      psql(`update devices set status = 'revoked' where id = '${device}'`);
      try {
        await page
          .getByRole("heading", { name: "This item is closed" })
          .waitFor({ timeout: 70_000 });
        const s4 = await viewerState(page);
        await page.screenshot({ path: join(out, "31-device-revoked.png") });
        check(
          "P9-31 revoking the device ends the view at renewal",
          !s4.shown && /prove it.s managed/.test(s4.alert),
          s4.alert.slice(0, 120),
        );
      } finally {
        psql(`update devices set status = 'active' where id = '${device}'`);
      }
      check("P9-31 no page errors", errors.length === 0, errors.join(" | "));
    } finally {
      await browser.close().catch(() => {});
      child.kill();
    }
  }

  // A pushed revoke: the page blanks and the agent drops the keys.
  {
    const { child, browser, page } = await openProtected(eOnly, 9335);
    try {
      await settle(page);
      const segment = psql(
        `select id from segments where content_id = '${eOnly}' order by segment_index limit 1`,
      );
      const held = await bridge(page, {
        type: "decrypt",
        segmentId: segment,
        blob: "",
      });
      const license = psql(
        `select id from licenses where content_id = '${eOnly}' and revoked_at is null order by issued_at desc limit 1`,
      );
      const r = await http(
        "alice",
        "POST",
        `/api/license/${license}/revoke`,
        {},
      );
      await page
        .getByRole("heading", { name: "This item is closed" })
        .waitFor({ timeout: 10_000 });
      await sleep(1000);
      const after = await bridge(page, {
        type: "decrypt",
        segmentId: segment,
        blob: "",
      });
      const s = await viewerState(page);
      check(
        "P9-88 a pushed revoke blanks the page and the agent has no key left",
        r.status === 200 &&
          !s.shown &&
          held.error !== "no key for segment" &&
          after.error === "no key for segment",
        `before: "${held.error}", after: "${after.error}"`,
      );
    } catch (e) {
      check(
        "P9-88 a pushed revoke blanks the page and the agent has no key left",
        false,
        e.message.split("\n")[0],
      );
    } finally {
      await browser.close().catch(() => {});
      child.kill();
    }
  }

  // Control for P9-29: the same window without exclusion shows the page.
  {
    const { child, browser, page } = await openProtected(both, 9334, [
      "--no-protect",
    ]);
    try {
      await settle(page);
      const cap = JSON.parse(
        ps(
          CAPTURE,
          "-Title",
          WINDOW_TITLE,
          "-Out",
          join(out, "29-capture-control.png"),
        ),
      );
      check(
        "P9-29 control: without exclusion the capture shows the page",
        cap.magenta < 0.05 && cap.white > 0.5,
        `magenta ${cap.magenta}, white ${cap.white}`,
      );
    } finally {
      await browser.close().catch(() => {});
      child.kill();
    }
  }
} catch (e) {
  results.push(`ERROR ${e.message.split(/\r?\n/)[0]}`);
} finally {
  backdrop.kill();
  killViewers();
}
console.log(results.join("\n"));
console.log(`screenshots: ${out}`);
process.exit(
  results.some((r) => r.includes("FAIL") || r.startsWith("ERROR")) ? 1 : 0,
);
