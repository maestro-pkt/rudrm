/**
 * @module tests/api/p9-log-shipping.test
 * site/verify/test-plan.md P9-54: the audit log reaches the log store (OpenSearch,
 * site/monitor). audit-shipper posts new audit_log rows to Vector, which writes them
 * to the rudrm-audit index with the audit id as the document id.
 * P9-63/P9-64: Vector scrapes the server's metrics into rudrm-metrics-*, and the alerting
 * monitors built from them (build-monitors.py) all run.
 * Skipped unless the opensearch compose profile is running. OpenSearch isn't published to the
 * host, so it's queried from inside its own container.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CONTAINERS, emails } from "../lib/drm.mjs";
import { createContent, psql, sleep } from "./util";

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
/** Whether the opensearch profile runs. */
const enabled =
  running(CONTAINERS.opensearch) &&
  running(CONTAINERS.auditShipper) &&
  running(CONTAINERS.vector);

/**
 * A request to OpenSearch from inside its container; returns the parsed answer.
 * Called by: waitForDoc(), P9-54, P9-63 and P9-64.
 *
 * @param path - with its query.
 * @param body - sends a POST; without it, a GET.
 */
function os(path: string, body?: unknown): any {
  // The shell gets the URL as $0 and the body as $1, so neither needs quoting, and the password
  // stays in the container.
  const args = [
    "exec",
    CONTAINERS.opensearch,
    "sh",
    "-c",
    'if [ -n "$1" ]; then set -- "$0" -d "$1"; else set -- "$0"; fi; ' +
      'curl -sk -u "admin:$(cat /run/secrets/opensearch_admin_password)" -H "Content-Type: application/json" "$@"',
    `https://localhost:9200${path}`,
    body === undefined ? "" : JSON.stringify(body),
  ];
  return JSON.parse(execFileSync("docker", args, { encoding: "utf8" }));
}

/**
 * Waits for an audit row to arrive.
 * Called by: P9-54.
 *
 * @returns the document, or the last "not found" answer when time ran out.
 */
async function waitForDoc(id: number, timeoutMs = 30_000): Promise<any> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const doc = os(`/rudrm-audit/_doc/${id}`);
    if (doc.found) return doc;
    if (Date.now() > until) return doc;
    await sleep(1000);
  }
}

describe.skipIf(!enabled)("P9 log shipping to OpenSearch", () => {
  it("P9-54 a new audit row reaches OpenSearch with its people resolved, once, and nothing before it is missing", async () => {
    const item = await createContent("alice", "text-basic.json", {
      title: "P9-54 shipped",
    });
    const id = Number(
      psql(
        `select id from audit_log where event_type = 'content.created' and content_id = '${item.id}'`,
      ),
    );
    expect(id).toBeGreaterThan(0);

    const doc = await waitForDoc(id);
    expect(doc.found, `audit row ${id} not in OpenSearch after 30 s`).toBe(
      true,
    );
    expect(doc._id).toBe(String(id));
    expect(doc._source).toMatchObject({
      id,
      kind: "audit",
      event_type: "content.created",
      actor_email: emails.alice(),
      content_id: item.id,
      chain_ok: true,
    });
    expect(doc._source.actor_number).toMatch(/^\d{7}$/);
    expect(doc._source.detail).toMatchObject({ contentType: "text" });

    // The shipper sends in id order, so every earlier row is there too, each exactly once.
    os("/rudrm-audit/_refresh", {});
    const inPostgres = Number(
      psql(`select count(*) from audit_log where id <= ${id}`),
    );
    const inOpenSearch = os("/rudrm-audit/_count", {
      query: { range: { id: { lte: id } } },
    }).count;
    expect(inOpenSearch).toBe(inPostgres);
  });

  it("P9-63 the server's metrics reach OpenSearch, and no label names a person or a content item", () => {
    os("/rudrm-metrics-*/_refresh", {});
    const newest = os("/rudrm-metrics-*/_search", {
      size: 1,
      sort: [{ timestamp: "desc" }],
      query: { prefix: { name: "rudrm_" } },
      _source: ["timestamp", "name"],
    }).hits.hits[0];
    expect(newest, "no server metrics in rudrm-metrics-*").toBeTruthy();
    // Vector scrapes every 30 s.
    expect(Date.now() - Date.parse(newest._source.timestamp)).toBeLessThan(
      90_000,
    );

    const labels: string[] = os("/rudrm-metrics-*/_search", {
      size: 0,
      aggs: { l: { terms: { field: "label", size: 2000 } } },
    }).aggregations.l.buckets.map((b: any) => b.key);
    expect(labels.length).toBeGreaterThan(0);
    const uuid =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    expect(labels.filter((l) => l.includes("@") || uuid.test(l))).toEqual([]);
  });

  it("P9-64 every metrics alert monitor is loaded and runs without errors", () => {
    const found = os("/_plugins/_alerting/monitors/_search", {
      size: 100,
      query: { match_phrase_prefix: { "monitor.name": "RUDRM" } },
    }).hits.hits;
    // A monitor search hit's _source is the monitor itself.
    const metricMonitors = found.filter((h: any) =>
      h._source.inputs?.[0]?.search?.indices?.includes("rudrm-metrics-*"),
    );
    expect(metricMonitors.length).toBe(11);
    for (const m of metricMonitors) {
      const run = os(
        `/_plugins/_alerting/monitors/${m._id}/_execute?dryrun=true`,
        {},
      );
      expect(run.input_results.error, m._source.name).toBeFalsy();
      for (const t of Object.values<any>(run.trigger_results)) {
        expect(t.error, m._source.name).toBeFalsy();
      }
    }
  });
});
