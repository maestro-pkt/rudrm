/**
 * @module tests/unit/renew-certs.test
 * deploy/renew-certs.sh, with docker and the PKI's pki.sh replaced by stubs that record their calls.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = join(
  import.meta.dirname,
  "..",
  "..",
  "deploy",
  "renew-certs.sh",
);

/**
 * Runs the script against the stubs.
 * Called by: the "renew-certs.sh" tests.
 *
 * @param options.running - which key servers `docker compose ps` reports.
 * @param options.changes - whether the certs job reissues.
 * @param options.fail - whether pki.sh fails.
 * @returns its status and output, the recorded calls in order, and both certificate directories.
 */
function renew({ running = "", changes = false, fail = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "rudrm-renew-"));
  const calls = join(dir, "calls");
  mkdirSync(join(dir, "pki", "scripts"), { recursive: true });
  mkdirSync(join(dir, "tls"));
  mkdirSync(join(dir, "proxy"));
  /** Writes an executable shell script. */
  const stub = (path: string, body: string) => {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  };
  stub(
    join(dir, "pki", "scripts", "pki.sh"),
    `echo "pki $*" >>${calls}; ${fail ? "exit 1" : ":"}`,
  );
  // `hash` stands for the checksum of the key servers' certificates: it changes when the job
  // reissues them.
  stub(
    join(dir, "docker"),
    `echo "docker $*" >>${calls}
case "$*" in
  "compose ps --status running --services") printf '%s\\n' ${running || "''"} ;;
  *sha256sum*) cat ${dir}/hash 2>/dev/null || echo old ;;
  *"run --rm -T kms-certs") ${changes ? `echo new >${dir}/hash` : ":"} ;;
esac`,
  );
  const r = spawnSync("sh", [SCRIPT], {
    encoding: "utf8",
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      PKI_REPO: join(dir, "pki"),
      SERVER_TLS_DIR: join(dir, "tls"),
      PROXY_TLS_DIR: join(dir, "proxy"),
    },
  });
  return {
    status: r.status,
    out: r.stdout + r.stderr,
    calls: readFileSync(calls, "utf8").trim().split("\n"),
    tls: join(dir, "tls"),
    proxy: join(dir, "proxy"),
  };
}

describe.skipIf(process.platform === "win32")("renew-certs.sh", () => {
  it("renews both certificates and reloads the proxy", () => {
    const r = renew();
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toContain(
      `pki cert renew ${r.tls}/server.crt ${r.tls}/server.key`,
    );
    expect(r.calls).toContain(
      `pki cert renew ${r.proxy}/admin.crt ${r.proxy}/admin.key`,
    );
    expect(r.calls).toContain("docker compose exec -T proxy nginx -s reload");
    expect(r.calls.some((c) => c.includes("kms-certs"))).toBe(false);
  });

  it("leaves a running key server alone while its certificates are good", () => {
    const r = renew({ running: "kms" });
    expect(r.status, r.out).toBe(0);
    expect(r.calls.some((c) => c.includes("run --rm -T kms-certs"))).toBe(true);
    expect(r.calls.some((c) => c.includes("restart"))).toBe(false);
  });

  it("restarts the key server and the app when the link was reissued", () => {
    const r = renew({ running: "kms", changes: true });
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toContain(
      "docker compose --profile kms restart kms nuxt-mtls",
    );
  });

  it("fails loudly when the PKI refuses", () => {
    expect(renew({ fail: true }).status).not.toBe(0);
  });
});
