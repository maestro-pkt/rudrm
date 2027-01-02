/**
 * @module tests/api/p9-monitoring.test
 * site/verify/test-plan.md P9-98: the monitoring profile (deploy/monitoring/, profile
 * `monitoring`, restored 2026-12-23) scrapes the server directly: Prometheus targets up,
 * the rudrm alert rules loaded, a PromQL query over the server's metrics returns data, and
 * Grafana lists the four provisioned RUDRM dashboards with the Prometheus datasource.
 * Skipped unless the monitoring compose profile is running. Neither service is queried from
 * the host (Prometheus isn't published; Grafana's password comes from setup.ps1), so both are
 * queried from inside their own containers, like p9-log-shipping.test.ts does for OpenSearch.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CONTAINERS } from "../lib/drm.mjs";
import { sleep } from "./util";

/**
 * Whether this container is running.
 * Called by: `enabled`, as this module loads.
 */
function running(name: string): boolean {
  try {
    return (
      execFileSync(
        "docker",
        ["ps", "--filter", `name=^${name}$`, "--format", "{{.Names}}"],
        { encoding: "utf8" },
      ).trim() === name
    );
  } catch {
    return false;
  }
}
/** Whether the monitoring profile runs. */
const enabled =
  running(CONTAINERS.prometheus) &&
  running(CONTAINERS.grafana) &&
  running(CONTAINERS.postgresExporter);

/**
 * GET a Prometheus API path from inside the Prometheus container (busybox wget; not published).
 * Called by: P9-98.
 */
function promGet(path: string): any {
  const out = execFileSync(
    "docker",
    [
      "exec",
      CONTAINERS.prometheus,
      "wget",
      "-qO-",
      `http://localhost:9090${path}`,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(out);
}

/**
 * GET a Grafana API path from inside the Grafana container, as admin.
 * With curl where the image has it, else busybox wget.
 * Called by: P9-98.
 */
function grafanaGet(path: string): any {
  const script =
    `if command -v curl >/dev/null 2>&1; then curl -s -u "admin:$GF_SECURITY_ADMIN_PASSWORD" "http://localhost:3000${path}"; ` +
    `else TOKEN=$(printf 'admin:%s' "$GF_SECURITY_ADMIN_PASSWORD" | base64 | tr -d '\\n'); ` +
    `wget -qO- --header="Authorization: Basic $TOKEN" "http://localhost:3000${path}"; fi`;
  return JSON.parse(
    execFileSync("docker", ["exec", CONTAINERS.grafana, "sh", "-c", script], {
      encoding: "utf8",
    }),
  );
}

describe.skipIf(!enabled)(
  "P9 monitoring profile (Prometheus + Grafana)",
  () => {
    it("P9-98 Prometheus scrapes the server and Postgres, loads the rudrm rules, and Grafana serves the provisioned dashboards", async () => {
      // Targets come up within a scrape or two of the containers starting.
      let targets: any[] = [];
      for (let i = 0; i < 30; i++) {
        targets = promGet("/api/v1/targets").data.activeTargets;
        /** Whether Prometheus reached this job at its last scrape. */
        const up = (job: string) =>
          targets.some((t) => t.labels.job === job && t.health === "up");
        if (up("rudrm") && up("postgres")) break;
        await sleep(2000);
      }
      /** Whether Prometheus reached this job at its last scrape. */
      const up = (job: string) =>
        targets.some((t) => t.labels.job === job && t.health === "up");
      expect(
        up("rudrm"),
        "Prometheus target rudrm (nuxt-mtls:9464) is not up",
      ).toBe(true);
      expect(
        up("postgres"),
        "Prometheus target postgres (postgres-exporter:9187) is not up",
      ).toBe(true);

      // The server's own metrics arrive (default metrics exist before any app request).
      const q = promGet(
        `/api/v1/query?query=${encodeURIComponent("count(rudrm_process_resident_memory_bytes)")}`,
      );
      expect(q.data.result.length).toBeGreaterThan(0);

      // alerts.yml is loaded: the rudrm group with its rules.
      const groups = promGet("/api/v1/rules").data.groups;
      const rudrm = groups.find((g: any) => g.name === "rudrm");
      expect(rudrm, "no Prometheus rule group named rudrm").toBeTruthy();
      const names = rudrm.rules.map((r: any) => r.name);
      expect(names).toContain("RudrmDown");
      expect(names).toContain("RudrmSlowLeases");

      // Grafana provisioning: the Prometheus datasource and the four dashboards.
      const datasources = grafanaGet("/api/datasources");
      expect(
        datasources.some(
          (d: any) => d.uid === "rudrm-prom" && d.type === "prometheus",
        ),
      ).toBe(true);
      const dashboards = grafanaGet("/api/search?type=dash-db");
      const uids = dashboards.map((d: any) => d.uid);
      for (const uid of [
        "rudrm-overview",
        "rudrm-pipeline",
        "rudrm-security",
        "rudrm-postgres",
      ]) {
        expect(uids).toContain(uid);
      }
    });
  },
);
