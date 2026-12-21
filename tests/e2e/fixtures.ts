import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test as base, expect, type Page, type TestInfo } from "@playwright/test";
import { CONTAINERS, PKI_OUT, SERVER } from "../lib/drm.mjs";

export { expect };
export const ORIGIN: string = SERVER.origin;

/** A query against the test Postgres container (what the API tests do with psql in api/util.ts). */
export const psql = (sql: string): string =>
  execFileSync("docker", ["exec", CONTAINERS.postgres, "psql", "-U", "drm", "-d", "drm", "-tAc", sql], { encoding: "utf8" }).trim();

/** Save a full-page screenshot into the test's output folder (and the HTML report). */
export async function shot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/** fetch() from inside the page, so the browser's own certificate is used. */
export const api = (page: Page, path: string, init?: { method: string; body?: unknown }) =>
  page.evaluate(
    async ([p, i]) => {
      const r = await fetch(p as string, i ? { method: (i as any).method, headers: { "content-type": "application/json" }, body: JSON.stringify((i as any).body) } : undefined);
      return { status: r.status, data: await r.json().catch(() => null) };
    },
    [path, init] as const,
  );

type Options = {
  /** Regexes for console errors and HTTP errors that are expected and shouldn't count as problems. */
  allow?: RegExp[];
  width?: number;
  height?: number;
  /** Don't collect problems at all (the test attaches its own listeners). */
  quiet?: boolean;
};

export const test = base.extend<{
  /**
   * A page in a fresh browser context presenting `who`'s test-PKI certificate
   * (a fresh context avoids the native certificate picker, which blocks page
   * load). `null` is a visitor with no certificate. Console errors, page
   * errors and HTTP 4xx/5xx land in `problems`.
   */
  as: (who: string | null, options?: Options) => Promise<Page>;
  problems: string[];
}>({
  problems: async ({}, use) => {
    await use([]);
  },
  as: async ({ browser, problems }, use) => {
    const contexts: { close(): Promise<void> }[] = [];
    await use(async (who, { allow = [], width = 1280, height = 900, quiet = false } = {}) => {
      const cert = who ?? "bob";
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width, height },
        clientCertificates: [{
          // Anonymous: a certificate for another origin, so Playwright does the
          // TLS itself and presents none to the server (skips the OS picker).
          origin: who ? ORIGIN : "https://other.invalid",
          certPath: join(PKI_OUT, "classical", "users", `${cert}.crt`),
          keyPath: join(PKI_OUT, "classical", "users", `${cert}.key`),
        }],
      });
      contexts.push(context);
      const page = await context.newPage();
      if (!quiet) {
        const label = who ?? "anonymous";
        // ERR_TOO_MANY_RETRIES is Chromium giving up on a dropped connection
        // (e.g. the SSE /api/events stream after a busy server moment); it
        // carries no URL and is not a product error. Everything else counts.
        const ok = (s: string) => /ERR_TOO_MANY_RETRIES/.test(s) || allow.some((re) => re.test(s));
        page.on("console", (m) => m.type() === "error" && !ok(m.text()) && problems.push(`[${label}] console: ${m.text()}`));
        page.on("pageerror", (e) => problems.push(`[${label}] page error: ${e}`));
        page.on("response", (r) => r.status() >= 400 && !ok(`${r.status()} ${r.url()}`) && problems.push(`[${label}] HTTP ${r.status()} ${r.url()}`));
      }
      return page;
    });
    for (const c of contexts) await c.close();
  },
});
