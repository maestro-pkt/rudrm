/**
 * @module tests/e2e/fixtures
 *
 * Shared fixtures for the Playwright specs in this directory: a page signed in with a
 * test-PKI client certificate (`as`), the `problems` collector, and small helpers for the
 * database, screenshots and in-page fetch. Every spec here imports `test` and `expect` from
 * this file rather than from @playwright/test. playwright.config.ts has already provisioned
 * the stack and set the environment that lib/drm.mjs reads when this file loads.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
  test as base,
  expect,
  type BrowserContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
import * as coverage from "../lib/browser-coverage";
import { CONTAINERS, PKI_OUT, SERVER } from "../lib/drm.mjs";

/** Playwright's `expect`, re-exported so that specs need one import. */
export { expect };
/**
 * Origin of the server under test (scheme, host and port, no trailing slash).
 * Used by: `as` below and csrf.spec.ts.
 */
export const ORIGIN: string = SERVER.origin;

/**
 * A query against the test Postgres container (what the API tests do with psql in api/util.ts).
 * Called by: the specs that move dates, read licenses or check rows (annotations, csrf,
 * extension-requests, viewer-lifecycle).
 * @param sql - one statement, run as the owner role `drm`
 * @returns trimmed, unaligned, tuples-only output
 * @throws if docker or psql exits non-zero
 */
export const psql = (sql: string): string =>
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
 * Save a full-page screenshot into the test's output folder (and the HTML report).
 * Called by: the specs, at the points a person would want to look at.
 * @param page - page to capture
 * @param testInfo - the running test, which owns the output folder
 * @param name - file name without extension, and the attachment's name
 */
export async function shot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

/**
 * fetch() from inside the page, so the browser's own certificate is used.
 * Called by: creator.spec.ts and annotations.spec.ts.
 * @param page - a page already on the server's origin (the request is same-origin)
 * @param path - path to request
 * @param init - method and JSON body; leave out for a GET
 * @returns the status, and the parsed JSON or null
 */
export const api = (
  page: Page,
  path: string,
  init?: { method: string; body?: unknown },
) =>
  page.evaluate(
    async ([p, i]) => {
      const r = await fetch(
        p as string,
        i
          ? {
              method: (i as any).method,
              headers: { "content-type": "application/json" },
              body: JSON.stringify((i as any).body),
            }
          : undefined,
      );
      return { status: r.status, data: await r.json().catch(() => null) };
    },
    [path, init] as const,
  );

/** What `as` accepts besides the person. */
type Options = {
  /** Regexes for console errors and HTTP errors that are expected and shouldn't count as problems. */
  allow?: RegExp[];
  width?: number;
  height?: number;
  /** Don't collect problems at all (the test attaches its own listeners). */
  quiet?: boolean;
};

/** Playwright's `test` with this suite's two fixtures, `as` and `problems`. */
export const test = base.extend<{
  /**
   * A page in a fresh browser context presenting `who`'s test-PKI certificate
   * (a fresh context avoids the native certificate picker, which blocks page
   * load). `null` is a visitor with no certificate. Console errors, page
   * errors and HTTP 4xx/5xx land in `problems`.
   */
  as: (who: string | null, options?: Options) => Promise<Page>;
  /** What went wrong in the pages of this test. Specs assert it is empty at the end. */
  problems: string[];
}>({
  problems: async (_deps, use) => {
    await use([]);
  },
  as: async ({ browser, problems }, use) => {
    const contexts: BrowserContext[] = [];
    await use(
      async (
        who,
        { allow = [], width = 1280, height = 900, quiet = false } = {},
      ) => {
        const cert = who ?? "bob";
        const context = await browser.newContext({
          ignoreHTTPSErrors: true,
          viewport: { width, height },
          clientCertificates: [
            {
              // Anonymous: a certificate for another origin, so Playwright does the
              // TLS itself and presents none to the server (skips the OS picker).
              origin: who ? ORIGIN : "https://other.invalid",
              certPath: join(PKI_OUT, "web", "users", `${cert}.crt`),
              keyPath: join(PKI_OUT, "web", "users", `${cert}.key`),
            },
          ],
        });
        contexts.push(context);
        // Also the pages a spec opens itself from page.context().
        const recording = new Map<Page, Promise<void>>();
        context.on("page", (p) =>
          recording.set(
            p,
            coverage.record(p).catch(() => {}),
          ),
        );
        const page = await context.newPage();
        await recording.get(page);
        if (!quiet) {
          const label = who ?? "anonymous";
          // ERR_TOO_MANY_RETRIES is Chromium giving up on a dropped connection
          // (e.g. the SSE /api/events stream after a busy server moment); it
          // carries no URL and is not a product error. Everything else counts.
          const ok = (s: string) =>
            /ERR_TOO_MANY_RETRIES/.test(s) || allow.some((re) => re.test(s));
          page.on(
            "console",
            (m) =>
              m.type() === "error" &&
              !ok(m.text()) &&
              problems.push(`[${label}] console: ${m.text()}`),
          );
          page.on("pageerror", (e) =>
            problems.push(`[${label}] page error: ${e}`),
          );
          page.on(
            "response",
            (r) =>
              r.status() >= 400 &&
              !ok(`${r.status()} ${r.url()}`) &&
              problems.push(`[${label}] HTTP ${r.status()} ${r.url()}`),
          );
        }
        return page;
      },
    );
    for (const c of contexts) {
      for (const p of c.pages()) await coverage.save(p);
      await c.close();
    }
  },
});
