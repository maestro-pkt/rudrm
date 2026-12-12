// docs/test-plan.md P9-54: the audit log reaches the log store (OpenSearch, deploy/README.md
// "Logs and audit events"). audit-shipper posts new audit_log rows to Vector, which writes them
// to the pqdrm-audit index with the audit id as the document id.
// Skipped unless the opensearch compose profile is running. OpenSearch isn't published to the
// host, so it's queried from inside its own container.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createContent, psql, sleep } from "./util";

function running(name: string): boolean {
  try {
    return execFileSync("docker", ["ps", "--filter", `name=^${name}$`, "--format", "{{.Names}}"],
      { encoding: "utf8" }).trim() === name;
  } catch {
    return false;
  }
}
const enabled = running("drm-opensearch-1") && running("drm-audit-shipper-1") && running("drm-vector-1");

function os(path: string, body?: unknown): any {
  const args = ["exec", "drm-opensearch-1", "sh", "-c",
    'if [ -n "$1" ]; then set -- "$0" -d "$1"; else set -- "$0"; fi; ' +
      'curl -sk -u "admin:$OPENSEARCH_INITIAL_ADMIN_PASSWORD" -H "Content-Type: application/json" "$@"',
    `https://localhost:9200${path}`, body === undefined ? "" : JSON.stringify(body)];
  return JSON.parse(execFileSync("docker", args, { encoding: "utf8" }));
}

async function waitForDoc(id: number, timeoutMs = 30_000): Promise<any> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const doc = os(`/pqdrm-audit/_doc/${id}`);
    if (doc.found) return doc;
    if (Date.now() > until) return doc;
    await sleep(1000);
  }
}

describe.skipIf(!enabled)("P9 log shipping to OpenSearch", () => {
  it("P9-54 a new audit row reaches OpenSearch with its people resolved, once, and nothing before it is missing", async () => {
    const item = await createContent("alice", "text-basic.json", { title: "P9-54 shipped" });
    const id = Number(psql(
      `select id from audit_log where event_type = 'content.created' and content_id = '${item.id}'`));
    expect(id).toBeGreaterThan(0);

    const doc = await waitForDoc(id);
    expect(doc.found, `audit row ${id} not in OpenSearch after 30 s`).toBe(true);
    expect(doc._id).toBe(String(id));
    expect(doc._source).toMatchObject({
      id, kind: "audit", event_type: "content.created",
      actor_email: "alice@pq-drm.test", content_id: item.id, chain_ok: true,
    });
    expect(doc._source.actor_number).toMatch(/^\d{7}$/);
    expect(doc._source.detail).toMatchObject({ contentType: "text" });

    // The shipper sends in id order, so every earlier row is there too, each exactly once.
    os("/pqdrm-audit/_refresh", {});
    const inPostgres = Number(psql(`select count(*) from audit_log where id <= ${id}`));
    const inOpenSearch = os("/pqdrm-audit/_count", { query: { range: { id: { lte: id } } } }).count;
    expect(inOpenSearch).toBe(inPostgres);
  });
});
