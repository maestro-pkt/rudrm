/**
 * @module tests/api/p17-key-link.test
 * The link to a key server has a CA of its own, whose key is destroyed (site/verify/test-plan.md
 * phase 17). Runs the key servers alone in a throwaway Compose project.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack. It needs docker,
 * and pulls the key servers' images.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, cpSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PKI_OUT, REPO } from "../lib/drm.mjs";
import { dockerAvailable } from "./util";

/** The throwaway Compose project's name. */
const PROJECT = "rudrm-test-link";
/** Where the compose files are. */
const DEPLOY = join(REPO, "deploy");
/** Holds the project's data and keys, removed at the end. */
const root = mkdtempSync(join(tmpdir(), "rudrm-link-"));
/** The project's data directory. */
const data = join(root, "data");
cpSync(join(DEPLOY, "secrets-dev"), join(root, "secrets"), { recursive: true });
writeFileSync(join(root, "secrets", "openbao_db_password"), "");

/**
 * Runs docker with the settings of the throwaway project. Never throws: callers look at `status`.
 * Called by: compose(), inCerts(), call() and afterAll.
 */
const run = (args: string[]) =>
  spawnSync("docker", args, {
    encoding: "utf8",
    cwd: DEPLOY,
    timeout: 300_000,
    env: {
      ...process.env,
      MSYS_NO_PATHCONV: "1",
      COMPOSE_FILE: "docker-compose.yml",
      COMPOSE_PROFILES: "",
      PKI_DIR: PKI_OUT,
      DRM_DATA_DIR: data,
      RUDRM_KEYS_DIR: join(root, "keys"),
      // The development passwords; no OpenBao database password.
      RUDRM_SECRETS_DIR: join(root, "secrets"),
    },
  });
/**
 * `docker compose` on the throwaway project, with both key-server profiles.
 * Called by: beforeAll, afterAll and P17-03.
 */
const compose = (...args: string[]) =>
  run([
    "compose",
    "-p",
    PROJECT,
    "--env-file",
    "test.env",
    "--profile",
    "kms",
    "--profile",
    "openbao",
    ...args,
  ]);
/**
 * A shell in alpine/openssl with a certificate directory at /c and the test PKI at /pki.
 * Called by: hash(), P17-02 and P17-03.
 *
 * @param dir - a directory under the project's data.
 * @returns what the script printed.
 */
const inCerts = (dir: string, script: string) => {
  const r = run([
    "run",
    "--rm",
    "-v",
    `${join(data, dir)}:/c`,
    "-v",
    `${PKI_OUT}:/pki:ro`,
    "--entrypoint",
    "sh",
    "alpine/openssl:latest",
    "-c",
    script,
  ]);
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
};
/**
 * An HTTPS request to a key server from its network, with `cert`. Fails at the handshake if
 * refused.
 * Called by: P17-01.
 *
 * @param cert - its path in the container: /c is the server's own certificates, /pki the test PKI.
 */
const call = (server: "kms" | "openbao", cert: string, key: string) => {
  const url =
    server === "kms"
      ? "https://kms:9998/version"
      : "https://openbao:8200/v1/sys/seal-status";
  return run([
    "run",
    "--rm",
    "--network",
    `${PROJECT}_keys`,
    "-v",
    `${join(data, `${server}_certs`)}:/c:ro`,
    "-v",
    `${PKI_OUT}:/pki:ro`,
    "--entrypoint",
    "curl",
    "curlimages/curl:latest",
    "-sS",
    "-o",
    "/dev/null",
    "--cacert",
    "/c/ca-bundle.pem",
    "--cert",
    cert,
    "--key",
    key,
    url,
  ]);
};
/** Both key servers; each test runs once for each. */
const SERVERS = ["kms", "openbao"] as const;

describe.skipIf(!dockerAvailable())("P17 the key-server link", () => {
  beforeAll(() => {
    for (const server of SERVERS) {
      const up = compose("up", "-d", "--wait", server);
      expect(up.status, up.stderr).toBe(0);
    }
  }, 600_000);
  afterAll(() => {
    compose("down");
    // The containers wrote these files as other users, so a container deletes them.
    run([
      "run",
      "--rm",
      "-v",
      `${root}:/d`,
      "--entrypoint",
      "sh",
      "alpine/openssl:latest",
      "-c",
      "rm -rf /d/*",
    ]);
  });

  it.each(SERVERS)(
    "P17-01 %s takes the server's certificate and refuses one from this PKI",
    (server) => {
      expect(
        call(server, "/c/rudrm-server.crt", "/c/rudrm-server.key").status,
      ).toBe(0);
      for (const [cert, key] of [
        ["users/alice.crt", "users/alice.key"],
        ["server/server.crt", "server/server.key"],
      ]) {
        expect(
          call(server, `/pki/web/${cert}`, `/pki/web/${key}`).status,
          cert,
        ).not.toBe(0);
      }
    },
  );

  it.each(SERVERS)("P17-02 %s leaves no CA key behind", (server) => {
    const dir = `${server}_certs`;
    expect(inCerts(dir, "ls /c").split("\n")).toEqual(
      [
        "ca-bundle.pem",
        `${server}.crt`,
        `${server}.key`,
        "rudrm-server.crt",
        "rudrm-server.key",
      ].sort(),
    );
    expect(inCerts(dir, "grep -c 'BEGIN CERTIFICATE' /c/ca-bundle.pem")).toBe(
      "1",
    );
    // No key here is the CA's.
    expect(
      inCerts(
        dir,
        `ca=$(openssl x509 -in /c/ca-bundle.pem -noout -pubkey)
      for k in /c/*.key; do [ "$(openssl pkey -in $k -pubout)" != "$ca" ] || echo $k; done`,
      ),
    ).toBe("");
  });

  it("P17-03 keeps good certificates, and replaces ones that a CA of this PKI signed", () => {
    /** Checksums of every file in the link's directory. */
    const hash = () => inCerts("kms_certs", "sha256sum /c/*");
    const before = hash();
    expect(compose("run", "--rm", "kms-certs").status).toBe(0);
    expect(hash()).toBe(before);
    // As an earlier release left them.
    inCerts(
      "kms_certs",
      `cp /pki/web/server/server.crt /c/kms.crt; cp /pki/web/server/server.crt /c/rudrm-server.crt
      cp /pki/web/ca-bundle.pem /c/ca-bundle.pem`,
    );
    expect(compose("run", "--rm", "kms-certs").status).toBe(0);
    expect(
      inCerts("kms_certs", "openssl x509 -in /c/ca-bundle.pem -noout -subject"),
    ).toContain("RUDRM key link CA");
    expect(
      inCerts(
        "kms_certs",
        "openssl verify -CAfile /c/ca-bundle.pem /c/kms.crt /c/rudrm-server.crt",
      ),
    ).toContain("OK");
  });
});
