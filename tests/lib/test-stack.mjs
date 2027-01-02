// Self-configuring test stack (TODO #103). Vitest globalSetup and Playwright's globalSetup
// (`e2e/global-setup.ts`) both call `acquireStack()` before any test runs, so
// `cd tests && npm test` needs nothing pre-started: no running stack, no built PKI, no seeded
// database and no edit to deploy/.env - all of it is created here, in a dedicated
// `rudrm-test` Compose project (own data directory in deploy/data-test, own PKI in pki/out-test,
// loopback ports 18443/14443) that never touches a developer's `drm` stack.
//
// Set DRM_MANAGED=1 (with DRM_SERVER/PKI_OUT already pointing at a running stack) to reuse an
// external stack as-is - e.g. `DRM_SERVER=https://localhost:443 DRM_MANAGED=1 npm test` through
// the dev front door, or a KMS/OpenBao/OpenSearch stack for the profile-gated rows. In that
// mode nothing is provisioned here and the suites talk to whatever DRM_SERVER names, with
// PKI_OUT (default pki/out) and the container names from the environment.
//
// Provisioning means - unless DRM_MANAGED=1:
//   1. build the test PKI in pki/out-test (make-pki.sh, then testkit) if <pki>/web/users/alice.crt is
//      missing (a fresh or emptied out-test counts as missing; an existing PKI is reused, so
//      repeated runs stay fast, and `npm run test:down` + deleting out-test resets it);
//   2. `docker compose -p rudrm-test -f deploy/docker-compose.yml
//        -f deploy/docker-compose.test.yml -f deploy/docker-compose.pki-local.yml
//        --env-file deploy/test.env up -d --build --wait
//        nuxt-mtls postgres rustfs proxy ocsp-pq`;
//   3. `docker compose run --rm migrate`, then `npm run db:seed` inside nuxt-mtls (both idempotent).
// The server it leaves running is the baked `prod` image (deploy/docker-compose.test.yml),
// listening on 127.0.0.1:18443 (app) and 127.0.0.1:14443 (front door). lib/drm.mjs reads the
// environment at import time, so each runner hands off differently:
//   - Vitest (api/global-setup.ts): the bootstrap process provisions via a child
//     (`--provision`, prints the exports as JSON), applies them, then re-invokes Vitest's
//     CLI - guarded by DRM_TEST_STACK_DONE so it does not loop.
//   - Playwright (playwright.config.ts): provisions inline, then dynamic-imports
//     lib/drm.mjs so baseURL, fixtures and workers all see the test stack.
// acquireStack() is the shared primitive: with DRM_MANAGED=1 it is a no-op returning
// {managed:true}; otherwise it provisions in a child and applies the exports to
// process.env, returning {managed:false, exports}.
import { testkit } from "./testkit.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = resolve(HERE, "..", "..");

/** The test Compose project and its files (shared with `npm run test:stack` / `test:down`). */
export const TEST_PROJECT = "rudrm-test";
export const TEST_COMPOSE_FILES = [
  join(REPO, "deploy", "docker-compose.yml"),
  join(REPO, "deploy", "docker-compose.test.yml"),
  join(REPO, "deploy", "docker-compose.pki-local.yml"),
];
export const TEST_ENV_FILE = join(REPO, "deploy", "test.env");
/** Guard mode (DRM_GUARDS=1): small T-31/T-32 limits for p9-rate-limit's live tests. */
export const TEST_GUARDS_ENV_FILE = join(REPO, "deploy", "test-guards.env");
export const TEST_SERVICES = [
  "nuxt-mtls",
  "postgres",
  "rustfs",
  "proxy",
  "ocsp-pq",
  "mailsink",
];
export const TEST_PKI_OUT = join(REPO, "pki", "out-test");
/** The test stack's container-state directory. Pinned here (never inherited) so the test
 *  stack cannot land in a developer's DRM_DATA_DIR; TEST_DATA_DIR overrides it. */
export const TEST_DATA_DIR =
  process.env.TEST_DATA_DIR ?? join(REPO, "deploy", "data-test");
export const TEST_APP_PORT = process.env.TEST_APP_PORT ?? "18443";
export const TEST_PROXY_PORT = process.env.TEST_PROXY_PORT ?? "14443";

/** Container names for the `rudrm-test` project (lib/drm.mjs's CONTAINERS defaults name `drm`). */
export const TEST_CONTAINERS = {
  postgres: `${TEST_PROJECT}-postgres-1`,
  nuxtMtls: `${TEST_PROJECT}-nuxt-mtls-1`,
  rustfs: `${TEST_PROJECT}-rustfs-1`,
  proxy: `${TEST_PROJECT}-proxy-1`,
  kms: `${TEST_PROJECT}-kms-1`,
  openbao: `${TEST_PROJECT}-openbao-1`,
  opensearch: `${TEST_PROJECT}-opensearch-1`,
  vector: `${TEST_PROJECT}-vector-1`,
  auditShipper: `${TEST_PROJECT}-audit-shipper-1`,
  prometheus: `${TEST_PROJECT}-prometheus-1`,
  grafana: `${TEST_PROJECT}-grafana-1`,
  postgresExporter: `${TEST_PROJECT}-postgres-exporter-1`,
};

/** Subprocess env for the test stack: pin PKI/env here so nothing leaks from deploy/.env. */
const testStackEnv = (extra = {}) => ({
  ...process.env,
  PKI_DIR: join(REPO, "pki", "out-test"),
  CLASSICAL_TRUST_DIR: join(REPO, "pki", "out-test", "web"),
  SERVER_TLS_DIR: join(REPO, "pki", "out-test", "web", "server"),
  PROXY_TLS_DIR: join(REPO, "pki", "out-test", "web", "server"),
  DRM_DATA_DIR: TEST_DATA_DIR,
  PKI_USER_DOMAIN: process.env.PKI_USER_DOMAIN ?? "rudrm.test",
  PKI_OUT_DIR: "out-test",
  COMPOSE_FILE:
    "docker-compose.yml,docker-compose.test.yml,docker-compose.pki-local.yml",
  COMPOSE_PATH_SEPARATOR: ",",
  KMS_PROVIDER: "file",
  LICENSE_SIGNER: "",
  TEST_APP_PORT,
  TEST_PROXY_PORT,
  ...extra,
});

function compose(args, opts = {}) {
  const envFile =
    process.env.DRM_GUARDS === "1" ? TEST_GUARDS_ENV_FILE : TEST_ENV_FILE;
  const cmd = [
    "compose",
    "-p",
    TEST_PROJECT,
    ...TEST_COMPOSE_FILES.flatMap((f) => ["-f", f]),
    "--env-file",
    TEST_ENV_FILE,
    "--env-file",
    envFile,
    ...args,
  ];
  try {
    return execFileSync("docker", cmd, {
      encoding: "utf8",
      stdio: "pipe",
      env: testStackEnv(),
      cwd: join(REPO, "deploy"),
      ...opts,
    });
  } catch (e) {
    const detail = (
      e.stderr?.toString() ||
      e.stdout?.toString() ||
      e.message ||
      ""
    ).trim();
    throw new Error(
      `docker ${cmd.join(" ")} failed${detail ? `:\n${detail}` : ""}`,
    );
  }
}

function dockerRunPki(args) {
  const env = testStackEnv({ HOME: "/tmp" });
  const pass = Object.entries(env)
    .filter(([k]) => ["PKI_OUT_DIR", "PKI_USER_DOMAIN"].includes(k))
    .flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  // As the caller, not root: testkit writes its half into the same directory, and the suites read the keys.
  const user = process.getuid
    ? ["--user", `${process.getuid()}:${process.getgid()}`]
    : [];
  try {
    return execFileSync(
      "docker",
      [
        "run",
        "--rm",
        ...user,
        "-v",
        `${join(REPO, "pki")}:/pki`,
        "-e",
        "HOME=/tmp",
        ...pass,
        "--entrypoint",
        "sh",
        "alpine/openssl:latest",
        "/pki/make-pki.sh",
        ...args,
      ],
      {
        encoding: "utf8",
        stdio: "pipe",
        env: { ...process.env, MSYS_NO_PATHCONV: "1" },
      },
    );
  } catch (e) {
    const detail = (
      e.stderr?.toString() ||
      e.stdout?.toString() ||
      e.message ||
      ""
    ).trim();
    throw new Error(
      `building the test PKI (make-pki.sh) failed${detail ? `:\n${detail}` : ""}`,
    );
  }
}

/** 1. Build the test PKI if missing (an emptied or absent out-test is treated as missing). */
export function ensureTestPki() {
  const alice = join(TEST_PKI_OUT, "web", "users", "alice.crt");
  const pq = join(TEST_PKI_OUT, "pq", "ca", "root.crt");
  let built = false;
  if (!existsSync(pq)) {
    dockerRunPki([]);
    built = true;
  }
  if (!existsSync(alice)) {
    testkit(join(TEST_PKI_OUT, "web"));
    built = true;
  }
  for (const file of [pq, alice]) {
    if (!existsSync(file))
      throw new Error(`building the test PKI did not produce ${file}`);
  }
  return built;
}

/** RustFS runs as uid 10001. Docker on Linux makes a missing bind-mount directory as root, which it can't write. */
function ownRustfsDirs() {
  execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "-v",
      `${TEST_DATA_DIR}:/d`,
      "--entrypoint",
      "sh",
      "alpine/openssl:latest",
      "-c",
      "mkdir -p /d/rustfs_data /d/rustfs_logs && chown -R 10001:10001 /d/rustfs_data /d/rustfs_logs",
    ],
    { stdio: "pipe", env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
  );
}

/**
 * 2. Bring the test stack up (idempotent) and wait until its services are healthy.
 *    `up -d --wait` on a cold start can race a one-shot job exiting
 *    before nuxt-mtls reports healthy, so retry once - the second `up` is a no-op that simply waits again.
 */
export function upTestStack(opts) {
  ownRustfsDirs();
  try {
    // --build: Compose otherwise reuses an existing image, and the suites would test old server code.
    compose(["up", "-d", "--build", "--wait", ...TEST_SERVICES], opts);
  } catch {
    compose(["up", "-d", "--wait", ...TEST_SERVICES], opts);
  }
}

/** Recreates the app container with extra env (e.g. DEVICE_ATTESTATION) and waits for it. */
export function restartApp(env = {}) {
  compose(
    ["up", "-d", "--wait", "--force-recreate", "--no-deps", "nuxt-mtls"],
    { env: testStackEnv(env) },
  );
  // The service has no healthcheck, so --wait returns before the server listens.
  const logs = () =>
    execFileSync("docker", ["logs", TEST_CONTAINERS.nuxtMtls], {
      encoding: "utf8",
      stdio: "pipe",
    });
  for (let i = 0; !logs().includes("RUDRM listening"); i++) {
    if (i === 240)
      throw new Error(
        "the app did not start listening within 2 minutes of its restart",
      );
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
}

/**
 * 3. Migrate with the owner account (the `migrate` service; the server's own can't change tables),
 * then seed inside nuxt-mtls, which maps the test PKI's certs to users. Both are idempotent.
 */
export function migrateAndSeed() {
  const run = (args) =>
    execFileSync(
      "docker",
      ["exec", TEST_CONTAINERS.nuxtMtls, "npm", "run", "-s", ...args],
      { encoding: "utf8", stdio: "pipe" },
    );
  compose(["run", "--rm", "migrate"]);
  // seed.ts reads PKI_OUT (in-container /pki) and PKI_USER_DOMAIN from nuxt-mtls's env
  // (docker-compose.test.yml sets both), so no extra flags are needed here.
  run(["db:seed"]);
}

/**
 * The env the suites must see once the test stack is up: DRM_SERVER at the test app port,
 * PKI_OUT at the test PKI, PKI_USER_DOMAIN from the environment (default rudrm.test - the
 * domain lib/drm.mjs assumes, and the one make-pki.sh was given), and the rudrm-test
 * container names. Exported by the child process (below) as JSON and applied to
 * process.env by acquireStack() before lib/drm.mjs is imported.
 */
export function testStackExports() {
  return {
    DRM_MANAGED: "1",
    DRM_SERVER: `https://localhost:${TEST_APP_PORT}`,
    PKI_OUT: TEST_PKI_OUT,
    PKI_USER_DOMAIN: process.env.PKI_USER_DOMAIN ?? "rudrm.test",
    DRM_POSTGRES_CONTAINER: TEST_CONTAINERS.postgres,
    DRM_NUXT_MTLS_CONTAINER: TEST_CONTAINERS.nuxtMtls,
    DRM_RUSTFS_CONTAINER: TEST_CONTAINERS.rustfs,
    DRM_PROXY_CONTAINER: TEST_CONTAINERS.proxy,
    DRM_KMS_CONTAINER: TEST_CONTAINERS.kms,
    DRM_OPENBAO_CONTAINER: TEST_CONTAINERS.openbao,
    DRM_OPENSEARCH_CONTAINER: TEST_CONTAINERS.opensearch,
    DRM_VECTOR_CONTAINER: TEST_CONTAINERS.vector,
    DRM_AUDIT_SHIPPER_CONTAINER: TEST_CONTAINERS.auditShipper,
    DRM_PROMETHEUS_CONTAINER: TEST_CONTAINERS.prometheus,
    DRM_GRAFANA_CONTAINER: TEST_CONTAINERS.grafana,
    DRM_POSTGRES_EXPORTER_CONTAINER: TEST_CONTAINERS.postgresExporter,
  };
}

/** Run provisioning in this process (child mode, `--provision`): print the exports as JSON. */
export function provisionAndPrintExports() {
  if (process.env.DRM_MANAGED !== "1") {
    ensureTestPki();
    upTestStack();
    migrateAndSeed();
  }
  process.stdout.write(JSON.stringify(testStackExports()));
}

/**
 * What every runner calls first. With DRM_MANAGED=1 the caller already points DRM_SERVER/
 * PKI_OUT at a running stack, so this is a no-op (use it for a KMS/OpenBao/OpenSearch stack,
 * or `DRM_SERVER=https://localhost:443` through the dev front door). Otherwise it provisions
 * the dedicated test stack in a child process (so lib/drm.mjs, imported afterwards, sees the
 * exports) and applies them to this process's env. Throws with the child's stderr on failure,
 * so `npm test` fails fast with one clear message.
 */
export function acquireStack() {
  if (process.env.DRM_MANAGED === "1") return { managed: true };
  const childEnv = { ...process.env, PKI_OUT_DIR: "out-test" };
  delete childEnv.DRM_MANAGED; // child must provision: anything-but-"1" means unmanaged
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "--provision"],
    {
      encoding: "utf8",
      env: childEnv,
      stdio: "pipe",
    },
  );
  if (child.status !== 0) {
    throw new Error(
      `test stack provisioning failed:\n${child.stderr || child.stdout || "(no output)"}`,
    );
  }
  const exportsJson = child.stdout.trim().split("\n").filter(Boolean).pop();
  let parsed;
  try {
    parsed = JSON.parse(exportsJson);
  } catch {
    throw new Error(
      `test stack provisioning printed no exports:\n${child.stdout}\n${child.stderr}`,
    );
  }
  Object.assign(process.env, parsed);
  return { managed: false, exports: parsed };
}

/** `npm run test:down` (and the CLI below): stop the test stack. Its data directory survives. */
export function downTestStack() {
  compose(["down"]);
}

/** `--rebuild`: put the working tree's server code into the running stack. Its image holds the source, so a restart alone keeps the old code. */
function rebuildApp() {
  compose(["build", "nuxt-mtls"]);
  restartApp();
}

/** `npm run test:stack`: bring the stack up by hand, saying what it is doing (a first build takes minutes). */
function upByHand() {
  if (process.env.DRM_MANAGED === "1") {
    throw new Error(
      "DRM_MANAGED=1 means the suites use a stack you run yourself; unset it to start the test stack",
    );
  }
  const say = (line) => process.stdout.write(`${line}\n`);
  say("test PKI ...");
  say(ensureTestPki() ? "  built in pki/out-test" : "  reusing pki/out-test");
  say("building and starting the containers (minutes the first time) ...");
  upTestStack({ stdio: "inherit" }); // by hand, so show Docker's progress
  say("migrating and seeding ...");
  migrateAndSeed();
  say(`
test stack up:  app    https://localhost:${TEST_APP_PORT}  (direct)
                front  https://localhost:${TEST_PROXY_PORT}  (passthrough proxy)
run tests:      cd tests; npm test
stop:           cd tests; npm run test:down`);
}

// Only when run as a script: the suites import this module and call acquireStack().
// (Not import.meta.main: Node before 24.2 leaves it undefined, and nothing would run.)
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 0) upByHand();
    else if (args.length === 1 && args[0] === "--provision")
      provisionAndPrintExports();
    else if (args.length === 1 && args[0] === "--down") {
      downTestStack();
      process.stdout.write(
        "test stack stopped (data kept in deploy/data-test; delete it and pki/out-test for a fresh stack)\n",
      );
    } else if (args.length === 1 && args[0] === "--rebuild") {
      rebuildApp();
      process.stdout.write("test stack rebuilt and listening\n");
    } else
      throw new Error(
        "usage: node lib/test-stack.mjs [--provision | --down | --rebuild]   (no option: bring the stack up)",
      );
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
