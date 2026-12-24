// The RUDRM PKI's testkit, built from the commit that deploy/docker-compose.pki.yml pins: the
// browser-facing half of a test PKI. No arguments makes one in `dir`; `user add|revoke <email>`
// changes it. Set PKI_SOURCE to a checkout's images/pki to build from there.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const COMPOSE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "deploy", "docker-compose.pki.yml");

export function testkit(dir, ...args) {
  mkdirSync(dir, { recursive: true });
  return execFileSync(
    "docker",
    ["compose", "-f", COMPOSE, "run", "--rm", "-T", "testkit", ...(args.length ? ["testkit", ...args] : [])],
    {
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...process.env,
        TESTKIT_DIR: resolve(dir),
        PKI_UID: String(process.getuid?.() ?? 1000),
        PKI_GID: String(process.getgid?.() ?? 1000),
        MSYS_NO_PATHCONV: "1",
      },
    },
  );
}
