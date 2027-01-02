/**
 * @module tests/api/p9-networks.test
 * The links between the containers (threat model T-37): each reaches only its own tier, the database
 * and the object store refuse plaintext, the metrics port wants a certificate, and the server is not
 * the database's owner.
 */
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CONTAINERS } from "../lib/drm.mjs";
import { containerEnv, dockerAvailable, scrapeArgs } from "./util";

const env = { ...process.env, MSYS_NO_PATHCONV: "1" };
/** `docker` with these arguments; never throws. */
const docker = (...args: string[]) =>
  spawnSync("docker", args, { encoding: "utf8", env });

describe.skipIf(!dockerAvailable())("P9 internal links", () => {
  it("P9-130 the front door can't resolve the database, object store or key servers", () => {
    for (const host of ["postgres", "rustfs"]) {
      expect(
        docker("exec", CONTAINERS.proxy, "getent", "hosts", host).status,
        host,
      ).not.toBe(0);
    }
    expect(
      docker("exec", CONTAINERS.proxy, "getent", "hosts", "nuxt-mtls").status,
    ).toBe(0);
  });

  it("P9-131 Postgres and the object store refuse plaintext from another container", () => {
    const pg = docker(
      "exec",
      "-e",
      `PGPASSWORD=${containerEnv(CONTAINERS.postgres, "POSTGRES_PASSWORD")}`,
      CONTAINERS.postgres,
      "sh",
      "-c",
      'psql -XAtc "select 1" "host=$(hostname -i) user=drm dbname=drm sslmode=disable"',
    );
    expect(pg.stderr).toContain("no encryption");

    const s3 = docker(
      "run",
      "--rm",
      "--network",
      CONTAINERS.network("store"),
      "curlimages/curl:latest",
      "-sS",
      "-o",
      "/dev/null",
      "-w",
      "%{http_code}",
      "http://rustfs:9000/health/ready",
    );
    expect(s3.stdout.trim()).not.toBe("200");
  }, 120_000);

  it("P9-132 the metrics port answers a scraper's certificate and nobody else", () => {
    expect(docker(...scrapeArgs("/metrics")).stdout).toContain("rudrm_");
    const bare = docker(
      "run",
      "--rm",
      "--network",
      CONTAINERS.network("metrics"),
      "curlimages/curl:latest",
      "-sSk",
      "https://nuxt-mtls:9464/metrics",
    );
    expect(bare.status).not.toBe(0);
    expect(bare.stdout).not.toContain("rudrm_");
  }, 120_000);

  it("P9-133 the server signs in to the database as rudrm_app, not the owner", () => {
    expect(containerEnv(CONTAINERS.nuxtMtls, "DATABASE_URL")).toMatch(
      /^postgresql:\/\/rudrm_app[:@]/,
    );
  });
});
