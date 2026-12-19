// Landing page check: no certificate -> the sales page; with one -> the
// console home. node tests/manual/landing-browser.mjs [--channel msedge] [--out dir]
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
const requireFrom = createRequire(process.env.PLAYWRIGHT_HOME ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js") : import.meta.url);
const { chromium } = requireFrom("playwright");
const PKI_OUT = resolve(process.env.PKI_OUT ?? join(HERE, "..", "..", "pki", "out"));
const SERVER = process.env.DRM_SERVER ?? "https://localhost:8443";
const a = process.argv, flag = (n, d) => (a.includes(`--${n}`) ? a[a.indexOf(`--${n}`) + 1] : d);
const out = resolve(flag("out", join(process.env.TEMP ?? "/tmp", "rudrm-landing"))); mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: flag("channel", "msedge"), headless: true });
let bad = 0; const check = (n, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ${n}`); if (!ok) bad++; };
async function open(who, w = 1280) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: w, height: 900 },
    clientCertificates: [{
      origin: who ? SERVER : "https://other.invalid", // anonymous: cert for another origin, so Playwright does the TLS and presents none here (skips the OS picker)
      certPath: join(PKI_OUT, "classical", "users", `${who ?? "bob"}.crt`),
      keyPath: join(PKI_OUT, "classical", "users", `${who ?? "bob"}.key`),
    }] });
  const page = await ctx.newPage(); const errs = [];
  page.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  page.on("response", (r) => r.status() >= 400 && r.url().includes("/_nuxt/") && errs.push(`${r.status()} ${r.url()}`));
  await page.goto(`${SERVER}/`); return { page, errs };
}
try {
  const anon = await open(null);
  await anon.page.getByRole("heading", { name: "Send it. Keep control of it." }).waitFor();
  check("anonymous sees the landing page", true);
  check("new sections present", (await anon.page.getByRole("heading", { name: /Your ID on every line|Where it fits|Into Word/ }).count()) >= 3);
  check("comparison table present", (await anon.page.getByRole("row").count()) > 10);
  const broken = await anon.page.$$eval("img", (is) => is.filter((i) => !i.complete || !i.naturalWidth).length);
  for (const img of await anon.page.locator("img").all()) { await img.scrollIntoViewIfNeeded(); await anon.page.waitForTimeout(400); }
  const broken2 = await anon.page.$$eval("img", (is) => is.filter((i) => !i.complete || !i.naturalWidth).length);
  check("every screenshot loads without a cert", broken2 === 0 && (await anon.page.locator("img").count()) === 4);
  check("no console errors (anon)", anon.errs.length === 0); if (anon.errs.length) console.log(anon.errs);
  await anon.page.screenshot({ path: join(out, "anon.png"), fullPage: true });
  const m = await open(null, 390);
  await m.page.getByRole("heading", { name: "Send it. Keep control of it." }).waitFor();
  check("no horizontal page scroll at 390px", await m.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await m.page.screenshot({ path: join(out, "mobile.png") });
  const bob = await open("bob");
  await bob.page.getByRole("heading", { name: "Protected text and images" }).waitFor();
  check("signed-in user sees the console home, not the landing page", (await bob.page.getByText("Why it is different").count()) === 0);
  await bob.page.getByRole("link", { name: "About RUDRM" }).click();
  await bob.page.getByRole("heading", { name: "How it compares" }).waitFor();
  check("signed-in About page shows the landing page without the sign-in notice", (await bob.page.getByText("Sign in with your certificate").count()) === 0);
} finally { await browser.close(); }
console.log("screenshots:", out); process.exit(bad ? 1 : 0);
