/**
 * @module deploy/ci/stop-test-server
 * Flush the test stack server's NODE_V8_COVERAGE (deploy/docker-compose.test.yml):
 * find the server.mjs pid inside the running rudrm-test container and SIGTERM
 * it. The coverage shim (deploy/ci/coverage-shim.cjs) makes it exit normally,
 * which is when Node writes its coverage JSON into the mounted
 * coverage/integration directory. `docker stop` does NOT work for this: it
 * signals the npm wrapper (PID 1), and the npm -> sh -> dotenvx chain does
 * not reliably forward the signal to node server.mjs.
 *
 * Usage: node deploy/ci/stop-test-server.mjs [container]   (default rudrm-test-nuxt-mtls-1)
 * Exits non-zero if no server coverage file shows up within ~15s.
 *
 * Called by: .forgejo/workflows/ci.yml, after the API and browser suites.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root. */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const container = process.argv[2] || "rudrm-test-nuxt-mtls-1";
/** What the test stack mounts as NODE_V8_COVERAGE's directory. */
const covDir = resolve(REPO, "coverage/integration");

/**
 * Runs inside the container, whose image may have no pkill: finds `node server.mjs` in /proc,
 * signals it, prints its pid.
 */
const INNER = `
const fs = require("fs");
for (const d of fs.readdirSync("/proc")) {
  if (!/^\\d+$/.test(d)) continue;
  try {
    const parts = fs.readFileSync("/proc/" + d + "/cmdline", "utf8").split("\\0").filter(Boolean);
    if (parts[1] === "server.mjs") { process.kill(+d, "SIGTERM"); console.log(d); break; }
  } catch {}
}
`;

/**
 * Whether the server's own coverage file has appeared. Files from the short-lived migrate and seed
 * runs land in the same directory, but only the server's name the build output (/.output/).
 * Called by: the wait loop below.
 * @returns {boolean}
 */
function hasServerCoverage() {
  if (!existsSync(covDir)) return false;
  return readdirSync(covDir).some((f) => {
    try {
      return readFileSync(resolve(covDir, f), "utf8").includes("/.output/");
    } catch {
      return false;
    }
  });
}

try {
  const pid = execFileSync("docker", ["exec", container, "node", "-e", INNER], {
    encoding: "utf8",
  }).trim();
  if (!pid) throw new Error("no server.mjs process found in container");
  console.log(`SIGTERM -> server.mjs pid ${pid} in ${container}`);
} catch (e) {
  // Not fatal: an earlier run may have stopped the server and left its coverage.
  console.log(
    `could not signal the server (${e.message.split("\n")[0]}); checking for existing coverage`,
  );
}

for (let i = 0; i < 30; i++) {
  if (hasServerCoverage()) {
    console.log(`server coverage flushed to ${covDir}`);
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 500));
}
console.error(`no /.output/ coverage appeared in ${covDir} within 15s`);
process.exit(1);
