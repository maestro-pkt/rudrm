/**
 * @module tests/api/p9-openbao-seal.test
 * OpenBao unseals itself with a key kept outside the data directory, and keeps no root token
 * (deploy/openbao, site/install/key-backends.md "OpenBao's own keys"). Runs OpenBao's services
 * alone in a throwaway Compose project, because the suite's own stack uses the file KEK.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack. It needs docker.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONTAINERS, PKI_OUT, REPO } from "../lib/drm.mjs";
import { dockerAvailable } from "./util";

/** The throwaway Compose project's name. */
const PROJECT = "rudrm-test-bao";
/** Where the compose files are. */
const DEPLOY = join(REPO, "deploy");
/** The OpenBao image that docker-compose.yml pins. */
const IMAGE = /image: (\S*openbao\/openbao:\S+)/.exec(
  readFileSync(join(DEPLOY, "docker-compose.yml"), "utf8"),
)![1];
/** The suite's own server image: it holds the code under test. */
const SERVER_IMAGE = CONTAINERS.nuxtMtls.replace(/-1$/, "");
/** Holds every test's directory, removed at the end. */
const root = mkdtempSync(join(tmpdir(), "rudrm-bao-"));
/** The running test's own directory: data/ and keys/. */
let dir = "";
/** Numbers those directories. */
let runs = 0;
/** Set only where Postgres runs too: OpenBao then manages the server's database password. */
let dbPassword = "";
/** The HSM overlay's settings (HSM_MODE and so on) in the tests of it, else null. */
let hsm: Record<string, string> | null = null;

/**
 * A path in the test's directory.
 * Called by: the helpers and tests throughout this file.
 */
const at = (...p: string[]) => join(dir, ...p);
/**
 * Runs docker with the settings of the throwaway project. Never throws: callers look at `status`.
 * Called by: compose(), asServer(), inDir(), oldStore(), psql() and server().
 *
 * @param input - its stdin.
 */
const run = (args: string[], input?: string) => {
  // The development passwords, with this test's OpenBao database password.
  cpSync(join(DEPLOY, "secrets-dev"), at("secrets"), { recursive: true });
  writeFileSync(at("secrets", "openbao_db_password"), dbPassword);
  return spawnSync("docker", args, {
    encoding: "utf8",
    input,
    cwd: DEPLOY,
    timeout: 120_000,
    env: {
      ...process.env,
      MSYS_NO_PATHCONV: "1",
      COMPOSE_PROFILES: "",
      COMPOSE_PATH_SEPARATOR: ",",
      COMPOSE_FILE: hsm
        ? "docker-compose.yml,docker-compose.hsm.yml"
        : "docker-compose.yml",
      ...hsm,
      PKI_DIR: PKI_OUT,
      DRM_DATA_DIR: at("data"),
      RUDRM_KEYS_DIR: at("keys"),
      RUDRM_SECRETS_DIR: at("secrets"),
    },
  });
};
/**
 * `docker compose` on the throwaway project, with the openbao profile.
 * Called by: start(), oldStore(), afterEach, P9-122, P9-124 and P9-126.
 */
const compose = (...args: string[]) =>
  run([
    "compose",
    "-p",
    PROJECT,
    "--env-file",
    "local-openbao.env",
    "--profile",
    "openbao",
    ...args,
  ]);
/**
 * Starts OpenBao, runs its init job to the end and returns what the jobs said.
 * Called by: again(), P9-122, P9-123, P9-124, P9-125 and P9-126.
 */
function start(): { ok: boolean; log: string } {
  compose("rm", "-fs", "openbao-keys", "openbao-init");
  const up = compose("up", "-d", "--wait", "openbao");
  const init =
    up.status === 0
      ? compose(
          "up",
          "--no-deps",
          "--exit-code-from",
          "openbao-init",
          "openbao-init",
        )
      : up;
  // On a failure also Docker's own error and OpenBao's log: the jobs may have said nothing.
  const why =
    init.status === 0
      ? ""
      : `docker: ${init.error?.message ?? init.stderr}\n${compose("logs", "--no-log-prefix", "--tail", "30", "openbao").stdout}\n`;
  const log =
    why +
    compose("logs", "--no-log-prefix", "openbao-keys", "openbao-init").stdout;
  return { ok: init.status === 0, log };
}
/**
 * Runs `bao` as the RUDRM server: over the network, with its certificate.
 * Called by: encrypt(), decrypt(), creds(), P9-122 and P9-123.
 *
 * @param script - shell commands; BAO_TOKEN is already the server's.
 * @returns everything it printed.
 */
function asServer(script: string): string {
  const r = run([
    "run",
    "--rm",
    "--network",
    `${PROJECT}_keys`,
    "-v",
    `${at("data", "openbao_certs")}:/certs:ro`,
    "-e",
    "BAO_ADDR=https://openbao:8200",
    "-e",
    "BAO_CACERT=/certs/ca-bundle.pem",
    "-e",
    "BAO_CLIENT_CERT=/certs/rudrm-server.crt",
    "-e",
    "BAO_CLIENT_KEY=/certs/rudrm-server.key",
    "--entrypoint",
    "sh",
    IMAGE,
    "-c",
    `export BAO_TOKEN=$(bao write -field=token auth/cert/login name=rudrm-server); ${script}`,
  ]);
  return (r.stdout + r.stderr).trim();
}
/**
 * "hello", encrypted with the KEK.
 * Called by: P9-122.
 */
const encrypt = () =>
  asServer(
    "bao write -field=ciphertext transit/encrypt/rudrm-kek plaintext=aGVsbG8=",
  );
/**
 * A ciphertext's plaintext in base64, or the error.
 * Called by: P9-122 and P9-123.
 */
const decrypt = (c: string) =>
  asServer(
    `bao write -field=plaintext transit/decrypt/rudrm-kek ciphertext=${c}`,
  );
/**
 * Files the containers wrote may belong to other users, so a container reads and deletes them.
 * Called by: again(), afterEach, P9-123 and P9-125.
 *
 * @param script - shell commands, with the test's directory at /d.
 */
const inDir = (script: string) =>
  run([
    "run",
    "--rm",
    "-v",
    `${dir}:/d`,
    "--entrypoint",
    "sh",
    "alpine/openssl:latest",
    "-c",
    script,
  ]);

/**
 * A store as RUDRM made it before 2026-12-23: Shamir seal, init.json in the data directory.
 * Called by: P9-123 and P9-125.
 *
 * @returns a ciphertext made with its KEK, to open after the move.
 */
function oldStore(): string {
  for (const d of ["openbao_data", "openbao_init"])
    mkdirSync(at("data", d), { recursive: true });
  const hcl = readFileSync(join(DEPLOY, "openbao", "openbao.hcl"), "utf8")
    .replace(/\r/g, "")
    .replace(/^seal "static" \{[^}]*\}\n/m, "");
  writeFileSync(at("old.hcl"), hcl);
  expect(
    compose("up", "--exit-code-from", "openbao-certs", "openbao-certs").status,
  ).toBe(0);
  const r = run(
    [
      "run",
      "--rm",
      "-i",
      "--user",
      "0",
      "-v",
      `${at("old.hcl")}:/old.hcl:ro`,
      "-v",
      `${at("data", "openbao_certs")}:/certs:ro`,
      "-v",
      `${at("data", "openbao_data")}:/openbao/file`,
      "-v",
      `${at("data", "openbao_init")}:/init`,
      "--entrypoint",
      "sh",
      IMAGE,
      "-s",
    ],
    `
    set -e; export BAO_ADDR=http://127.0.0.1:8202
    bao server -config=/old.hcl >/tmp/log 2>&1 &
    i=0; until bao status >/dev/null 2>&1 || [ $? = 2 ]; do i=$((i+1)); [ $i -lt 20 ] || { tail /tmp/log; exit 1; }; sleep 1; done
    bao operator init -key-shares=1 -key-threshold=1 -format=json > /init/init.json
    bao operator unseal "$(grep -A1 unseal_keys_b64 /init/init.json | tail -1 | tr -d ' ",')" >/dev/null; sleep 3
    export BAO_TOKEN=$(sed -n 's/.*"root_token": *"\\([^"]*\\)".*/\\1/p' /init/init.json)
    bao secrets enable transit >/dev/null; bao write -f transit/keys/rudrm-kek type=aes256-gcm96 >/dev/null
    bao write -field=ciphertext transit/encrypt/rudrm-kek plaintext=aGVsbG8=
    kill %1; wait; chown -R 100:1000 /openbao/file`,
  );
  expect(r.stdout, r.stderr).toMatch(/^vault:v1:/m);
  return /^vault:v1:\S+/m.exec(r.stdout)![0];
}

describe.skipIf(!dockerAvailable())("P9 OpenBao's own keys", () => {
  beforeEach(() => {
    dbPassword = "";
    hsm = null;
    dir = join(root, String(++runs));
    mkdirSync(dir);
  });
  afterEach(() => {
    compose("down", "-v");
    inDir("rm -rf /d/data /d/keys /d/away");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("P9-122 a first start keeps its keys out of the data, keeps no root token, and unseals itself after a restart", () => {
    const first = start();
    expect(first.ok, first.log).toBe(true);
    expect(first.log).toContain("revoked the root token");
    expect(existsSync(at("data", "openbao_init", "init.json"))).toBe(false);
    expect(existsSync(at("keys", "openbao", "recovery", "init.json"))).toBe(
      false,
    );

    const c = encrypt();
    expect(c).toMatch(/^vault:v1:/);
    expect(compose("restart", "openbao").status).toBe(0);
    expect(compose("up", "-d", "--wait", "--no-deps", "openbao").status).toBe(
      0,
    );
    // A synchronous wait of 4 seconds, for OpenBao to be ready to serve after its unseal.
    execFileSync(process.execPath, ["-e", "setTimeout(()=>{},4000)"]);
    expect(decrypt(c)).toBe("aGVsbG8=");
    // Making a root token is refused on the network listener.
    expect(asServer("bao write -force sys/generate-root/attempt")).toMatch(
      /permission denied|unsupported|403|404/i,
    );
  }, 180_000);

  it("P9-123 an older store moves to the new key: content opens, the old key and root token are gone", () => {
    const c = oldStore();
    const old = readFileSync(at("data", "openbao_init", "init.json"), "utf8");
    const moved = start();
    expect(moved.ok, moved.log).toBe(true);
    expect(moved.log).toContain("moved to the unseal key in RUDRM_KEYS_DIR");
    expect(moved.log).toContain("replaced the recovery key");
    expect(decrypt(c)).toBe("aGVsbG8=");
    expect(existsSync(at("data", "openbao_init", "init.json"))).toBe(false);
    const oldRoot = /"root_token": *"([^"]+)"/.exec(old)![1];
    expect(asServer(`BAO_TOKEN=${oldRoot} bao token lookup`)).toMatch(
      /permission denied|invalid token/,
    );

    // A configuration change needs the recovery key; the old unseal key no longer counts as one.
    const oldKey = /"unseal_keys_b64": \[\s*"([^"]+)"/.exec(old)![1];
    inDir(
      `echo changed > /d/data/openbao_state/configured; mv /d/keys/openbao/recovery/recovery.key /d/away; echo '${oldKey}' > /d/keys/openbao/recovery/recovery.key`,
    );
    expect(start().log).toContain("OpenBao refused recovery.key");
    inDir("rm /d/keys/openbao/recovery/recovery.key");
    expect(start().log).toContain("Put recovery.key back");
    inDir("mv /d/away /d/keys/openbao/recovery/recovery.key");
    const again = start();
    expect(again.ok, again.log).toBe(true);
    expect(again.log).toContain("revoked the root token");
  }, 240_000);

  it("P9-125 another store's recovery.key in the folder is set aside, not taken for this one's", () => {
    // During a move: before, it stood in for the new key, and the old key stayed valid.
    oldStore();
    const old = readFileSync(at("data", "openbao_init", "init.json"), "utf8");
    inDir(
      "mkdir -p /d/keys/openbao/recovery; echo c3RhbGU= > /d/keys/openbao/recovery/recovery.key",
    );
    const moved = start();
    expect(moved.ok, moved.log).toBe(true);
    expect(moved.log).toContain("set aside a different recovery.key");
    expect(moved.log).toContain("replaced the recovery key");
    /**
     * Starts it once more with a configuration that counts as changed, which needs the recovery
     * key.
     */
    const again = () => {
      inDir("echo changed > /d/data/openbao_state/configured");
      return start();
    };
    expect(again().log).toContain(
      "made a temporary root token from recovery.key",
    );
    const oldKey = /"unseal_keys_b64": \[\s*"([^"]+)"/.exec(old)![1];
    inDir(`echo '${oldKey}' > /d/keys/openbao/recovery/recovery.key`);
    expect(again().log).toContain("OpenBao refused recovery.key");
  }, 240_000);

  it("P9-126 the server signs in to Postgres with a password OpenBao changes, and can't edit the audit log", () => {
    dbPassword = "test-rotator";
    expect(compose("up", "-d", "--wait", "postgres").status).toBe(0);
    /**
     * Runs SQL as a role over the network, where its password is needed; returns output or the
     * error.
     */
    const psql = (sql: string, user = "drm", password = "drm") => {
      const r = run(
        [
          "exec",
          "-i",
          "-e",
          `PGPASSWORD=${password}`,
          `${PROJECT}-postgres-1`,
          "sh",
          "-c",
          `psql -XAtq -v ON_ERROR_STOP=1 -h "$(hostname -i)" -U ${user} -d drm`,
        ],
        sql,
      );
      return (r.stdout + r.stderr).trim();
    };
    expect(
      psql(
        "create table audit_log(id serial primary key, x int); create table users(id int, email text, user_number int);",
      ),
    ).toBe("");
    expect(
      compose("up", "--exit-code-from", "postgres-init", "postgres-init")
        .status,
    ).toBe(0);
    const first = start();
    expect(first.ok, first.log).toBe(true);
    expect(first.log).toContain("changes the server's database password daily");

    /**
     * The server's current database password, which OpenBao gives to the server alone.
     *
     * @param sh - shell commands to run first.
     */
    const creds = (sh = "") =>
      asServer(`${sh} bao read -field=password database/static-creds/rudrm-app`)
        .split("\n")
        .pop()!;
    const before = creds();
    expect(
      psql(
        "insert into audit_log(x) values (1) returning id",
        "rudrm_app",
        before,
      ),
    ).toBe("1");
    for (const q of [
      "update audit_log set x = 2",
      "delete from audit_log",
      "drop table audit_log",
      "create table t(x int)",
    ]) {
      expect(psql(q, "rudrm_app", before), q).toMatch(
        /permission denied|must be owner/,
      );
    }
    // OpenBao's own account sets that one password and reads nothing.
    expect(psql("select * from users", "rudrm_rotator", dbPassword)).toMatch(
      /permission denied/,
    );
    expect(
      psql("alter role drm password 'x'", "rudrm_rotator", dbPassword),
    ).toMatch(/permission denied/);

    /**
     * The server's own connection code: an open connection outlives a change, a new one gets the
     * new password, and a password Postgres no longer knows is replaced.
     * @param code - runs with `db`, `rotate()` and `me()` (account and connection) in scope.
     */
    const server = (code: string) => {
      const r = run(
        [
          "run",
          "--rm",
          "-i",
          "--network",
          `${PROJECT}_keys`,
          "--network",
          `${PROJECT}_db`,
          "-v",
          `${at("data", "openbao_certs")}:/openbao-certs:ro`,
          "-v",
          `${at("data", "internal_certs/db-client")}:/db-ca:ro`,
          "-e",
          "DATABASE_CA=/db-ca/ca.crt",
          "-e",
          "DATABASE_URL=postgresql://rudrm_app@postgres:5432/drm",
          "-e",
          "OPENBAO_ADDR=https://openbao:8200",
          "-e",
          "OPENBAO_CA=/openbao-certs/ca-bundle.pem",
          "-e",
          "OPENBAO_CLIENT_CERT=/openbao-certs/rudrm-server.crt",
          "-e",
          "OPENBAO_CLIENT_KEY=/openbao-certs/rudrm-server.key",
          "--entrypoint",
          "node",
          SERVER_IMAGE,
          "--input-type=module",
          "-",
        ],
        `import { db } from "/app/server/db/index.ts";
       import { openbaoRotateDatabasePassword as rotate } from "/app/server/utils/openbao.ts";
       const me = async (d = db) => (await d.execute("select current_user as u, pg_backend_pid() as p")).rows[0];
       ${code}; process.exit(0);`,
      );
      return (r.stdout + r.stderr).trim();
    };
    expect(
      server(`await db.transaction(async (held) => {
        const a = await me(held); await rotate(); const b = await me(held); const c = await me();
        console.log(a.u, a.p === b.p, c.u, c.p !== a.p);
      })`),
    ).toBe("rudrm_app true rudrm_app true");
    expect(creds()).not.toBe(before);
    expect(psql("select 1", "rudrm_app", before)).toMatch(
      /password authentication failed/,
    );

    expect(psql("alter role rudrm_app password 'restored-from-backup'")).toBe(
      "",
    );
    const healed = server("console.log((await me()).u)");
    expect(healed).toContain("OpenBao set a new one");
    expect(healed).toMatch(/^rudrm_app$/m);
  }, 240_000);

  it("P9-127 with SoftHSM, a new store unseals from its token after a restart, and not without the token", () => {
    hsm = { HSM_MODE: "softhsm" };
    const first = start();
    expect(first.ok, first.log).toBe(true);
    expect(first.log).toContain("made the SoftHSM token");
    expect(existsSync(at("keys", "openbao", "unseal", "unseal.key"))).toBe(
      false,
    );
    const c = encrypt();
    expect(c).toMatch(/^vault:v1:/);
    compose("down");
    const again = start();
    expect(again.ok, again.log).toBe(true);
    expect(decrypt(c)).toBe("aGVsbG8=");
    compose("down");
    inDir("mv /d/keys /d/away");
    const alone = start();
    expect(alone.ok).toBe(false);
    expect(alone.log).toContain("is not in RUDRM_KEYS_DIR");
  }, 600_000);

  it("P9-128 an existing store can't be switched to an HSM", () => {
    const plain = start();
    expect(plain.ok, plain.log).toBe(true);
    compose("down");
    hsm = { HSM_MODE: "softhsm" };
    const switched = start();
    expect(switched.ok).toBe(false);
    expect(switched.log).toContain("only be chosen for a new instance");
  }, 600_000);

  it("P9-129 with an external HSM, OpenBao unseals through the vendor folder's library and PIN", () => {
    // SoftHSM stands in for the vendor: its library, configuration and hsm.env in a folder of their own.
    hsm = {
      HSM_MODE: "external",
      HSM_VENDOR_DIR: at("vendor"),
      HSM_LIB: "/hsm/lib.so",
      HSM_TOKEN_LABEL: "acme",
      HSM_KEY_LABEL: "seal",
    };
    mkdirSync(at("vendor"), { recursive: true });
    mkdirSync(at("keys", "openbao", "hsm", "standin"), { recursive: true });
    writeFileSync(at("keys", "openbao", "hsm", "pin"), "4321");
    writeFileSync(
      at("vendor", "hsm.env"),
      "SOFTHSM2_CONF=/hsm/softhsm2.conf\r\n",
    );
    writeFileSync(
      at("vendor", "softhsm2.conf"),
      "directories.tokendir = /hsm-keys/standin\n",
    );
    expect(compose("build", "openbao-keys").status).toBe(0);
    const missing = start();
    expect(missing.ok).toBe(false);
    const made = run([
      "run",
      "--rm",
      "-v",
      `${at("vendor")}:/hsm`,
      "-v",
      `${at("keys", "openbao", "hsm")}:/hsm-keys`,
      "--entrypoint",
      "sh",
      "rudrm-openbao-hsm",
      "-c",
      "export SOFTHSM2_CONF=/hsm/softhsm2.conf; cp /usr/lib/softhsm/libsofthsm2.so /hsm/lib.so && " +
        "softhsm2-util --init-token --free --label acme --pin 4321 --so-pin 12345678 && " +
        "pkcs11-tool --module /hsm/lib.so --token-label acme --login --pin 4321 --keygen --key-type aes:32 --label seal && chown -R 100:1000 /hsm-keys",
    ]);
    expect(made.status, made.stderr).toBe(0);
    const first = start();
    expect(first.ok, first.log).toBe(true);
    expect(first.log).toContain("found the unseal key on the HSM");
    expect(encrypt()).toMatch(/^vault:v1:/);
  }, 600_000);

  it("P9-124 a copy of the data directory without the keys folder doesn't open, and no new key is made for it", () => {
    const plain = start();
    expect(plain.ok, plain.log).toBe(true);
    compose("down");
    renameSync(at("keys"), at("away"));
    const alone = start();
    expect(alone.ok).toBe(false);
    expect(alone.log).toContain("its unseal key is missing");
    expect(existsSync(at("keys", "openbao", "unseal", "unseal.key"))).toBe(
      false,
    );
  }, 180_000);
});
