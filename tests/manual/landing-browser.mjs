// Landing page check: no certificate -> a sign-in page; with one -> the
// console home. node tests/manual/landing-browser.mjs [--channel msedge] [--out dir]
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PKI_OUT, SERVER } from "../lib/drm.mjs";
const HERE = dirname(fileURLToPath(import.meta.url));
const requireFrom = createRequire(process.env.PLAYWRIGHT_HOME ? join(resolve(process.env.PLAYWRIGHT_HOME), "noop.js") : import.meta.url);
const { chromium } = requireFrom("playwright");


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
  await anon.page.getByRole("heading", { name: "Sign in to open a protected document" }).waitFor();
  check("anonymous sees the sign-in page", true);
  check("no sales pitch for a recipient", (await anon.page.getByRole("table").count()) === 0);
  check("no console errors (anon)", anon.errs.length === 0); if (anon.errs.length) console.log(anon.errs);
  await anon.page.screenshot({ path: join(out, "anon.png"), fullPage: true });
  const m = await open(null, 390);
  await m.page.getByRole("heading", { name: "Sign in to open a protected document" }).waitFor();
  check("no horizontal page scroll at 390px", await m.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await m.page.screenshot({ path: join(out, "mobile.png") });
  const bob = await open("bob");
  await bob.page.getByRole("heading", { name: "Protected text and images" }).waitFor();
  check("signed-in user sees the console home, not the landing page", (await bob.page.getByText("Why it is different").count()) === 0);
  await bob.page.getByRole("link", { name: "About RUDRM" }).click();
  await bob.page.getByRole("heading", { name: "How it compares" }).waitFor();
  check("comparison table present", (await bob.page.getByRole("row").count()) > 10);
  check("signed-in About page shows the landing page without the sign-in notice", (await bob.page.getByText("Sign in with your certificate").count()) === 0);
} finally { await browser.close(); }
console.log("screenshots:", out); process.exit(bad ? 1 : 0);
