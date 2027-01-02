/**
 * @module tests/api/p12-print.test
 * Print requests (2026-12-16): a viewer asks the creator for ONE print, with a
 * justification, optionally without watermarks. The creator decides, the
 * requester is told over /api/events, an approval is spent by one print, and
 * un-watermarked image tiles come only inside the window after a clean print
 * was used.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { aesGcmDecrypt, http, lease, openEvents } from "../lib/drm.mjs";
import { createContent, expectStatus, getJson, license } from "./util";

/** A text item that may be printed on request. */
let item: Awaited<ReturnType<typeof createContent>>;
/** The same, as an image. */
let image: Awaited<ReturnType<typeof createContent>>;
/** Tier D may view and may ask to print. */
const rules = [{ tier: "D", canView: true, canRequestPrint: true }];
/**
 * A print request.
 * Called by: P12-01, P12-02, P12-03, P12-06 and P12-07.
 *
 * @param clean - ask for a print without watermarks.
 */
const ask = (
  who: "bob" | "carol",
  contentId: string,
  clean = false,
  justification = "For the Monday review",
) =>
  http(who, "POST", "/api/print-requests", { contentId, justification, clean });

describe("P12 print requests", () => {
  beforeAll(async () => {
    item = await createContent("alice", "text-basic.json", {
      title: `P12 print ${Date.now()}`,
      policies: rules,
    });
    image = await createContent("alice", "image-basic.json", {
      title: `P12 print image ${Date.now()}`,
      policies: rules,
    });
  });

  it("P12-01 the creator's rules decide whether people may ask", async () => {
    const closed = await createContent("alice", "text-basic.json");
    expectStatus(await ask("bob", closed.id), 403, "can't be requested");
    expect(
      (await getJson("bob", `/api/content/${item.id}`)).policies.find(
        (p: any) => p.tier === "D",
      ).canRequestPrint,
    ).toBe(true);
    expect(
      (await getJson("bob", `/api/content/${closed.id}`)).policies.find(
        (p: any) => p.tier === "D",
      ).canRequestPrint,
    ).toBe(false);
  });

  it("P12-02 a justification is required; creator and strangers can't ask", async () => {
    expectStatus(await ask("bob", item.id, false, "  "), 400, "justification");
    expectStatus(
      await ask("bob", item.id, false, "x".repeat(501)),
      400,
      "at most",
    );
    expectStatus(await ask("alice" as any, item.id), 400, "you made this item");
    expectStatus(
      await http("mallory", "POST", "/api/print-requests", {
        contentId: item.id,
        justification: "x",
      }),
      401,
    );
    expectStatus(
      await http("none", "POST", "/api/print-requests", {
        contentId: item.id,
        justification: "x",
      }),
      401,
    );
  });

  it("P12-03 asking tells the creator over SSE, shows in their list, and is one open request per kind", async () => {
    const events = openEvents("alice");
    try {
      await events.ready;
      await events.next("ready");
      const before = (
        await getJson("alice", "/api/extension-requests/pending-count")
      ).pending;
      const res = await ask("bob", item.id);
      expectStatus(res, 200);
      const ev = await events.next("print-request");
      expect(ev.json).toMatchObject({
        requestId: (res.data as any).requestId,
        contentId: item.id,
      });
      expect(
        (await getJson("alice", "/api/extension-requests/pending-count"))
          .pending,
      ).toBe(before + 1);
    } finally {
      events.close();
    }
    expectStatus(await ask("bob", item.id), 409, "already asked");
    expectStatus(await ask("bob", item.id, true), 200); // a clean ask is its own request
    const list = await getJson("alice", "/api/print-requests");
    expect(
      list.incoming
        .filter((r: any) => r.contentId === item.id)
        .map((r: any) => r.justification),
    ).toContain("For the Monday review");
    expect(
      (await getJson("bob", `/api/print-requests?contentId=${item.id}`))
        .outgoing,
    ).toHaveLength(2);
    expect(
      (await getJson("carol", `/api/print-requests?contentId=${item.id}`))
        .outgoing,
    ).toHaveLength(0);
  });

  // From here on the tests build on each other: bob has one open request of each kind.
  it("P12-04 only the creator decides; the requester is told; an answer is final", async () => {
    const mine = (
      await getJson("bob", `/api/print-requests?contentId=${item.id}`)
    ).outgoing.find((r: any) => !r.clean);
    expectStatus(
      await http("bob", "POST", `/api/print-requests/${mine.id}/decide`, {
        decision: "approve",
      }),
      404,
    );
    expectStatus(
      await http("alice", "POST", `/api/print-requests/${mine.id}/decide`, {
        decision: "maybe",
      }),
      400,
    );
    const events = openEvents("bob");
    try {
      await events.ready;
      await events.next("ready");
      expectStatus(
        await http("alice", "POST", `/api/print-requests/${mine.id}/decide`, {
          decision: "approve",
        }),
        200,
      );
      expect((await events.next("print-decided")).json).toMatchObject({
        requestId: mine.id,
        status: "approved",
        clean: false,
      });
    } finally {
      events.close();
    }
    expectStatus(
      await http("alice", "POST", `/api/print-requests/${mine.id}/decide`, {
        decision: "decline",
      }),
      409,
    );
  });

  it("P12-05 an approval is spent by one print, and only by the requester", async () => {
    const mine = (
      await getJson("bob", `/api/print-requests?contentId=${item.id}`)
    ).outgoing.find((r: any) => !r.clean);
    expectStatus(
      await http("carol", "POST", `/api/print-requests/${mine.id}/use`, {}),
      404,
    );
    expectStatus(
      await http("bob", "POST", `/api/print-requests/${mine.id}/use`, {}),
      200,
    );
    expectStatus(
      await http("bob", "POST", `/api/print-requests/${mine.id}/use`, {}),
      409,
      "already used",
    );
    const open = (
      await getJson("bob", `/api/print-requests?contentId=${item.id}`)
    ).outgoing.find((r: any) => r.clean);
    expectStatus(
      await http("bob", "POST", `/api/print-requests/${open.id}/use`, {}),
      409,
      "isn't approved",
    ); // still pending
  });

  it("P12-06 a declined request can't be used, and the requester can ask again", async () => {
    const clean = (
      await getJson("bob", `/api/print-requests?contentId=${item.id}`)
    ).outgoing.find((r: any) => r.clean);
    const events = openEvents("bob");
    try {
      await events.ready;
      await events.next("ready");
      expectStatus(
        await http("alice", "POST", `/api/print-requests/${clean.id}/decide`, {
          decision: "decline",
        }),
        200,
      );
      expect((await events.next("print-decided")).json).toMatchObject({
        status: "declined",
        clean: true,
      });
    } finally {
      events.close();
    }
    expectStatus(
      await http("bob", "POST", `/api/print-requests/${clean.id}/use`, {}),
      409,
    );
    expectStatus(await ask("bob", item.id, true, "Second try"), 200);
  });

  it("P12-07 un-watermarked tiles come only after an approved clean print was used", async () => {
    const m = await getJson("bob", `/api/content/${image.id}`);
    const ids = m.segments.map((s: any) => s.id);
    const lic = (await license("bob", image.id, "D")).data.licenseId;
    const l = await lease("bob", lic, ids);
    /** The first tile, watermarked or not. */
    const tile = (clean: boolean) =>
      http(
        "bob",
        "GET",
        `/api/segment/${ids[0]}?leaseId=${l.leaseId}${clean ? "&clean=1" : ""}`,
        undefined,
        { raw: true },
      );
    expectStatus(await tile(true), 403, "no approved clean print");

    const req = (await ask("bob", image.id, true)).data as any;
    expectStatus(await tile(true), 403); // asking isn't enough
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/print-requests/${req.requestId}/decide`,
        { decision: "approve" },
      ),
      200,
    );
    expectStatus(await tile(true), 403); // nor is approval: the print must be spent first
    expectStatus(
      await http("bob", "POST", `/api/print-requests/${req.requestId}/use`, {}),
      200,
    );

    const clean = await tile(true);
    const marked = await tile(false);
    expectStatus(clean, 200);
    expectStatus(marked, 200);
    const plain = aesGcmDecrypt(l.deks.get(ids[0]), clean.data);
    expect(plain.equals(aesGcmDecrypt(l.deks.get(ids[0]), marked.data))).toBe(
      false,
    );
  });
});
