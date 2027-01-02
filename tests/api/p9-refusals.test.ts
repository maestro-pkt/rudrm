/**
 * @module tests/api/p9-refusals.test
 * "access.refused" (plugins/refusals.ts) and the answer time on decisions.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { describe, expect, it } from "vitest";
import { http } from "../lib/drm.mjs";
import { createContent, expectStatus, license, psql, sleep } from "./util";

/** The item's refusal rows, waiting for the hook, which writes beside the response. */
async function refusals(contentId: string): Promise<string[]> {
  await sleep(1000);
  const out = psql(
    `select detail->>'action' || ' ' || (detail->>'status') || ' ' || coalesce((select email from users where id = actor_user_id), '') ` +
      `from audit_log where event_type = 'access.refused' and content_id = '${contentId}' order by id`,
  );
  return out.split("\n").filter(Boolean);
}

describe("P9 refused access is audited", () => {
  it("P9-128 a refused open and print request are audited once each, with who and which item", async () => {
    const item = await createContent("alice", "text-basic.json", {
      policies: [{ tier: "D", canView: true }],
    });
    // carol isn't addressed; bob may view but not ask to print.
    expectStatus(await license("carol", item.id), 403);
    expectStatus(await license("carol", item.id), 403);
    expectStatus(
      await http("bob", "POST", "/api/print-requests", {
        contentId: item.id,
        justification: "x",
      }),
      403,
    );
    const rows = await refusals(item.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^open 403 carol@/);
    expect(rows[1]).toMatch(/^print 403 bob@/);
  });

  it("P9-129 a decision records how long the owner took", async () => {
    const item = await createContent("alice", "text-basic.json", {
      policies: [{ tier: "D", canView: true, canRequestPrint: true }],
    });
    const asked = await http("bob", "POST", "/api/print-requests", {
      contentId: item.id,
      justification: "x",
    });
    expectStatus(asked, 200);
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/print-requests/${(asked.data as any).requestId}/decide`,
        { decision: "decline" },
      ),
      200,
    );
    expect(
      psql(
        `select detail->>'waitedSeconds' from audit_log where event_type = 'print.declined' and content_id = '${item.id}'`,
      ),
    ).toMatch(/^\d+/);
  });
});
