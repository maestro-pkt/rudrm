/**
 * @module tests/lib/browser-coverage
 * Which lines of the browser app the Playwright specs ran, when BROWSER_COVERAGE=1: the fixtures
 * save Chromium's JavaScript coverage of each page, and e2e/global-teardown.ts maps it back to
 * server/app and server/shared with the source maps of the test server's build. Web workers
 * (decryption, scores) aren't recorded: Playwright's coverage is of pages only.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const ENABLED = process.env.BROWSER_COVERAGE === "1";
const OUT =
  process.env.BROWSER_COVERAGE_DIR ?? join(REPO, "coverage", "app-e2e");
const RAW = join(OUT, "raw");

/** Forget the last run. Called by: e2e/global-setup.ts. */
export function reset() {
  if (!ENABLED) return;
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(RAW, { recursive: true });
}

/** Starts recording a page, before it goes anywhere. Called by: the `as` fixture. */
export async function record(page: Page) {
  // Across navigations: most specs move between several pages.
  if (ENABLED)
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
}

/** Saves what a page ran, before it is closed. Called by: the `as` fixture. */
export async function save(page: Page) {
  if (!ENABLED || page.isClosed()) return;
  // A page that was never recorded (a popup that opened and left at once) has nothing to give.
  const entries = await page.coverage.stopJSCoverage().catch(() => []);
  const ours = entries.filter((e) =>
    new URL(e.url, "http://none").pathname.startsWith("/_nuxt/"),
  );
  if (ours.length)
    writeFileSync(
      join(RAW, `${randomUUID()}.json`),
      JSON.stringify(ours.map(({ url, functions }) => ({ url, functions }))),
    );
}

/**
 * Writes coverage/app-e2e/lcov.info from what was saved, with names as in the Vitest report
 * (server/app/..., server/shared/...). The built scripts and their maps come out of the test
 * server's container. Called by: e2e/global-teardown.ts.
 */
export async function report(container: string) {
  if (!ENABLED || !existsSync(RAW)) return;
  const built = join(OUT, "_nuxt");
  execFileSync(
    "docker",
    ["cp", `${container}:/app/.output/public/_nuxt`, built],
    { stdio: "inherit" },
  );
  const { default: MCR } = await import("monocart-coverage-reports");
  const mcr = MCR({
    outputDir: OUT,
    cleanCache: true,
    reports: [["lcovonly", { file: "lcov.info" }]],
    sourceFilter: (path: string) =>
      /(^|\/)(app|shared)\//.test(path) &&
      !path.includes("node_modules") &&
      /\.(ts|vue)$/.test(path),
    // However deep the map's "../" go, the name starts at server/.
    sourcePath: (path: string) =>
      path.replace(/^(?:.*?\/)??(?=(?:app|shared)\/)/, "server/"),
    logging: "error",
  });
  let pages = 0;
  for (const file of readdirSync(RAW)) {
    const entries = JSON.parse(readFileSync(join(RAW, file), "utf8")) as {
      url: string;
      functions: unknown[];
    }[];
    const data = entries.flatMap(({ url, functions }) => {
      const name = new URL(url).pathname.slice("/_nuxt/".length);
      const map = join(built, `${name}.map`);
      if (!existsSync(map)) return [];
      return [
        {
          url,
          functions,
          source: readFileSync(join(built, name), "utf8"),
          sourceMap: JSON.parse(readFileSync(map, "utf8")),
        },
      ];
    });
    if (data.length) await mcr.add(data);
    pages++;
  }
  if (!pages) return console.warn("browser coverage: nothing was recorded");
  await mcr.generate();
  console.log(
    `browser coverage of ${pages} pages -> ${join(OUT, "lcov.info")}`,
  );
}
