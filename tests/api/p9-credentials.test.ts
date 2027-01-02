/**
 * @module tests/api/p9-credentials.test
 * Each part of the stack signs in to the database and the object store with its
 * own account, which reaches only what that part needs (threat model T-37).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { CONTAINERS, REPO } from "../lib/drm.mjs";
import { containerEnv, createContent, dockerAvailable, s3Env } from "./util";

/** Git Bash on Windows would rewrite the container's paths without MSYS_NO_PATHCONV. */
const env = { ...process.env, MSYS_NO_PATHCONV: "1" };

describe.skipIf(!dockerAvailable())("P9 service accounts", () => {
  /** An item, so that the bucket holds a blob and the audit log a row. */
  let id = "";
  /** `docker run` arguments with the server's own storage key. */
  let app: string[] = [];
  beforeAll(async () => {
    id = (await createContent("alice", "text-basic.json")).id;
    app = s3Env(
      containerEnv(CONTAINERS.nuxtMtls, "S3_ACCESS_KEY"),
      containerEnv(CONTAINERS.nuxtMtls, "S3_SECRET_KEY"),
    );
  });

  /**
   * Runs an aws-cli command against RustFS with these credentials. Never throws.
   * Called by: P9-117 and P9-118.
   */
  const s3 = (creds: string[], ...args: string[]) =>
    spawnSync(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        CONTAINERS.network("store"),
        ...creds,
        "amazon/aws-cli",
        "--endpoint-url",
        "https://rustfs:9000",
        ...args,
      ],
      { encoding: "utf8", env },
    );

  /**
   * Runs SQL as `role` over the network, where a password is needed; returns output or the error.
   * Called by: P9-119 and P9-120.
   */
  function sql(role: string, password: string, query: string): string {
    // The query goes in as the shell's $1, so it needs no quoting.
    const r = spawnSync(
      "docker",
      [
        "exec",
        "-e",
        `PGPASSWORD=${password}`,
        CONTAINERS.postgres,
        "sh",
        "-c",
        `psql -XAt -h "$(hostname -i)" -U ${role} -d drm -c "$1"`,
        "sh",
        query,
      ],
      { encoding: "utf8", env },
    );
    return (r.status === 0 ? r.stdout : r.stderr).trim();
  }
  /**
   * A variable of the finished postgres-init container, which knows every role's password.
   * Called by: P9-119 and P9-120.
   */
  const initEnv = (name: string) => {
    const container = CONTAINERS.postgres.replace(
      "-postgres-",
      "-postgres-init-",
    );
    const vars: string[] = JSON.parse(
      execFileSync(
        "docker",
        ["inspect", container, "--format", "{{json .Config.Env}}"],
        { encoding: "utf8" },
      ),
    );
    return vars.find((v) => v.startsWith(`${name}=`))!.slice(name.length + 1);
  };

  it("P9-117 the server's storage key reads its bucket and can't list, remove or reach anything else", () => {
    const read = s3(
      app,
      "s3",
      "cp",
      `s3://drm-content/content/${id}/segments/0`,
      "-",
    );
    expect(read.status, read.stderr).toBe(0);
    for (const args of [
      ["s3", "ls", "s3://drm-content"],
      ["s3", "rb", "s3://drm-content"],
      ["s3", "mb", "s3://p9-117"],
    ]) {
      expect(
        s3(app, ...args).stderr + s3(app, ...args).stdout,
        args.join(" "),
      ).toMatch(/AccessDenied/);
    }
  }, 120_000);

  it("P9-118 the old published storage key is refused", () => {
    expect(
      s3(s3Env("drm-rustfs", "drm-rustfs-secret"), "s3", "ls").stderr,
    ).toMatch(/InvalidAccessKeyId/);
  }, 60_000);

  it("P9-119 the log shipper's database account reads the audit log and names, nothing else", () => {
    /** A query as the audit shipper's role. */
    const run = (q: string) =>
      sql("rudrm_audit", initEnv("AUDIT_DB_PASSWORD"), q);
    expect(Number(run("select count(*) from audit_log"))).toBeGreaterThan(0);
    expect(
      run(
        "select count(email) + count(user_number) from users where id is not null",
      ),
    ).toMatch(/^\d+$/);
    for (const q of [
      "select is_admin from users",
      "select wrapped_dek from segments",
      "select title from content",
      "delete from audit_log",
    ]) {
      expect(run(q), q).toMatch(/permission denied/);
    }
    expect(sql("rudrm_audit", "wrong", "select 1")).toMatch(
      /password authentication failed/,
    );
  });

  it("P9-120 the metrics account reads statistics and no tables", () => {
    /** A query as the metrics exporter's role. */
    const run = (q: string) =>
      sql("rudrm_metrics", initEnv("METRICS_DB_PASSWORD"), q);
    expect(run("select count(*) > 0 from pg_stat_activity")).toBe("t");
    expect(run("select count(*) from users")).toMatch(/permission denied/);
    expect(run("select count(*) from audit_log")).toMatch(/permission denied/);
  });

  it("P9-121 Compose refuses to start without the passwords", () => {
    const cleared = Object.fromEntries(
      Object.entries(env).filter(([k]) => !/PASSWORD|SECRET/.test(k)),
    );
    const r = spawnSync(
      "docker",
      [
        "compose",
        "-f",
        "docker-compose.yml",
        "--env-file",
        "enterprise.env",
        "config",
        "-q",
      ],
      {
        encoding: "utf8",
        cwd: join(REPO, "deploy"),
        env: { ...cleared, COMPOSE_FILE: "" },
      },
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/not set in deploy\/\.env/);
  });
});
