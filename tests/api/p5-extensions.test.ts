/**
 * @module tests/api/p5-extensions.test
 * site/verify/test-plan.md phase 5, P5-20 to P5-28: extension requests (2026-12-12).
 * Someone whose access timed out asks the item's creator for more time; an
 * approval gives only that person a later end (server/utils/extensions.ts).
 * The window is closed by moving content/share dates into the past in
 * Postgres, so no test waits for real time to pass.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { http, lease, openEvents, emails } from "../lib/drm.mjs";
import { createContent, expectStatus, getJson, license, psql } from "./util";

/** alice's item, whose window P5-21 closes. */
let item: Awaited<ReturnType<typeof createContent>>;
/** bob's share of its first two paragraphs with carol. */
let shareId: string;
/** bob's extension request, made in P5-21. */
let bobReq: string;
/** carol's, for her share. */
let carolReq: string;
/**
 * An end date for approvals.
 * Called by: P5-22, P5-23, P5-25 and P5-32.
 */
const inAnHour = () => new Date(Date.now() + 3600e3).toISOString();

describe("P5 extension requests", () => {
  beforeAll(async () => {
    // bob addressed on D; the D policy allows snippet sharing and Word clips.
    item = await createContent("alice", "text-basic.json", {
      title: `P5-20 extension ${Date.now()}`,
      policies: [
        {
          tier: "D",
          canView: true,
          canShare: true,
          canShareWhole: false,
          canClipWord: true,
        },
        { tier: "E", canView: true, canShare: true, canShareWhole: true },
      ],
    });
    const share = await http("bob", "POST", "/api/share", {
      contentId: item.id,
      sharedToEmail: emails.carol(),
      tier: "D",
      range: { kind: "range", startIndex: 0, endIndex: 1 },
    });
    expectStatus(share, 200);
    shareId = (share.data as any).shareId;
  });

  it("P5-20 access that hasn't timed out can't be extended", async () => {
    expectStatus(
      await http("bob", "POST", "/api/extension-requests", {
        contentId: item.id,
      }),
      409,
      "hasn't timed out",
    );
    expectStatus(
      await http("carol", "POST", "/api/extension-requests", {
        contentId: item.id,
        shareId,
      }),
      409,
      "hasn't timed out",
    );
    expectStatus(
      await http("alice", "POST", "/api/extension-requests", {
        contentId: item.id,
      }),
      400,
      "you made this item",
    );
    expectStatus(
      await http("none", "POST", "/api/extension-requests", {
        contentId: item.id,
      }),
      401,
    );
  });

  it("P5-21 once the window closes, the inbox offers a request and the owner is told over SSE", async () => {
    psql(
      `update content set not_before = now() - interval '2 hours', not_after = now() - interval '1 minute' where id = '${item.id}'`,
    );
    psql(
      `update shares set not_after = now() - interval '1 minute' where id = '${shareId}'`,
    );
    expectStatus(
      await license("bob", item.id, "D"),
      403,
      "outside its access window",
    );

    const received = (await getJson("bob", "/api/content/received")).rows.find(
      (r: any) => r.contentId === item.id,
    );
    expect(received).toMatchObject({
      status: "closed",
      canRequestExtension: true,
      extensionRequest: null,
    });
    const shared = (await getJson("carol", "/api/shares/inbox")).rows.find(
      (r: any) => r.shareId === shareId,
    );
    expect(shared).toMatchObject({
      status: "expired",
      canRequestExtension: true,
      ownerEmail: emails.alice(),
    });

    const events = openEvents("alice");
    try {
      expect(await events.ready).toBe(200);
      await events.next("ready");
      const before = (
        await getJson("alice", "/api/extension-requests/pending-count")
      ).pending;
      const res = await http("bob", "POST", "/api/extension-requests", {
        contentId: item.id,
        message: "Need it for Monday's review",
      });
      expectStatus(res, 200);
      bobReq = (res.data as any).requestId;
      const ev = await events.next("extension-request");
      expect(ev.json).toMatchObject({ requestId: bobReq, contentId: item.id });
      expect(
        (await getJson("alice", "/api/extension-requests/pending-count"))
          .pending,
      ).toBe(before + 1);
    } finally {
      events.close();
    }
    // One open request per person and item.
    expectStatus(
      await http("bob", "POST", "/api/extension-requests", {
        contentId: item.id,
      }),
      409,
      "already asked",
    );
    expect(
      (await getJson("bob", "/api/content/received")).rows.find(
        (r: any) => r.contentId === item.id,
      ),
    ).toMatchObject({
      canRequestExtension: false,
      extensionRequest: { id: bobReq, status: "pending" },
    });

    const res = await http("carol", "POST", "/api/extension-requests", {
      contentId: item.id,
      shareId,
    });
    expectStatus(res, 200);
    carolReq = (res.data as any).requestId;
  });

  it("P5-22 the owner sees the requests; nobody else can answer them", async () => {
    const { incoming } = await getJson("alice", "/api/extension-requests");
    const bob = incoming.find((r: any) => r.id === bobReq);
    expect(bob).toMatchObject({
      kind: "recipient",
      status: "pending",
      requesterEmail: emails.bob(),
      message: "Need it for Monday's review",
    });
    expect(incoming.find((r: any) => r.id === carolReq)).toMatchObject({
      kind: "share",
      share: { sharedByEmail: emails.bob(), range: { start: 0, end: 1 } },
    });
    expect(
      (await getJson("bob", "/api/extension-requests")).outgoing.map(
        (r: any) => r.id,
      ),
    ).toContain(bobReq);
    expect(
      (await getJson("carol", "/api/extension-requests")).incoming.some(
        (r: any) => r.id === bobReq,
      ),
    ).toBe(false);
    for (const who of ["bob", "carol"] as const) {
      expectStatus(
        await http(who, "POST", `/api/extension-requests/${bobReq}/decide`, {
          decision: "approve",
          until: inAnHour(),
        }),
        404,
      );
    }
    expectStatus(
      await http("alice", "POST", `/api/extension-requests/${bobReq}/decide`, {
        decision: "approve",
      }),
      400,
      "until is required",
    );
    expectStatus(
      await http("alice", "POST", `/api/extension-requests/${bobReq}/decide`, {
        decision: "approve",
        until: new Date(Date.now() - 60e3).toISOString(),
      }),
      400,
      "at least a minute",
    );
    expectStatus(
      await http("alice", "POST", `/api/extension-requests/${bobReq}/decide`, {
        decision: "maybe",
      }),
      400,
    );
  });

  it("P5-23 approving lets only the requester view again, until the chosen date", async () => {
    const events = openEvents("bob");
    try {
      expect(await events.ready).toBe(200);
      await events.next("ready");
      const until = inAnHour();
      expectStatus(
        await http(
          "alice",
          "POST",
          `/api/extension-requests/${bobReq}/decide`,
          { decision: "approve", until },
        ),
        200,
      );
      expect((await events.next("extension-decided")).json).toMatchObject({
        requestId: bobReq,
        status: "approved",
      });

      const lic = await license("bob", item.id, "D");
      expectStatus(lic, 200);
      expect(
        Math.abs(
          new Date((lic.data as any).expiresAt).getTime() -
            new Date(until).getTime(),
        ),
      ).toBeLessThan(2000);
      const meta = await getJson("bob", `/api/content/${item.id}`);
      const l: any = await lease(
        "bob",
        (lic.data as any).licenseId,
        meta.segments.map((s: any) => s.id),
      );
      expect(l.status).toBe(200);
      expect(
        (await getJson("bob", "/api/content/received")).rows.find(
          (r: any) => r.contentId === item.id,
        ),
      ).toMatchObject({
        status: "active",
        extensionRequest: { status: "approved" },
      });
    } finally {
      events.close();
    }
    // carol's share is still expired: bob's extension is his alone.
    expectStatus(await license("carol", item.id, "D"), 403);
  });

  it("P5-24 an extension is for viewing: no re-sharing and no clipping past the item's own end", async () => {
    expectStatus(
      await http("bob", "POST", "/api/share", {
        contentId: item.id,
        sharedToEmail: emails.carol(),
        tier: "D",
        range: { kind: "range", startIndex: 2, endIndex: 2 },
      }),
      403,
      "outside its access window",
    );
    expectStatus(
      await http("bob", "POST", "/api/clip", {
        contentId: item.id,
        tier: "D",
        targetApp: "word",
      }),
      403,
      "outside its access window",
    );
  });

  it("P5-25 approving a share request extends that share, within its range", async () => {
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/extension-requests/${carolReq}/decide`,
        { decision: "approve", until: inAnHour() },
      ),
      200,
    );
    const lic = await license("carol", item.id, "D");
    expectStatus(lic, 200);
    const meta = await getJson("carol", `/api/content/${item.id}`);
    expect(meta.segments.map((s: any) => s.segmentIndex).sort()).toEqual([
      0, 1,
    ]);
    expect(
      (
        (await lease(
          "carol",
          (lic.data as any).licenseId,
          meta.segments.map((s: any) => s.id),
        )) as any
      ).status,
    ).toBe(200);
    const all = item.segments.map((s) => s.id);
    expect(
      ((await lease("carol", (lic.data as any).licenseId, all)) as any).status,
    ).toBe(403);
    expect(
      (await getJson("carol", "/api/shares/inbox")).rows.find(
        (r: any) => r.shareId === shareId,
      ),
    ).toMatchObject({ status: "active" });
  });

  it("P5-26 ending an extension revokes the requester's live licenses", async () => {
    const res = await http(
      "alice",
      "POST",
      `/api/extension-requests/${bobReq}/decide`,
      { decision: "end" },
    );
    expectStatus(res, 200);
    expect((res.data as any).revokedLicenses.length).toBeGreaterThan(0);
    expectStatus(
      await license("bob", item.id, "D"),
      403,
      "outside its access window",
    );
    // Answered requests can't be answered again.
    expectStatus(
      await http("alice", "POST", `/api/extension-requests/${bobReq}/decide`, {
        decision: "decline",
      }),
      409,
    );
  });

  it("P5-27 a declined request grants nothing, and the person may ask again", async () => {
    const res = await http("bob", "POST", "/api/extension-requests", {
      contentId: item.id,
    });
    expectStatus(res, 200);
    const id = (res.data as any).requestId;
    expectStatus(
      await http("alice", "POST", `/api/extension-requests/${id}/decide`, {
        decision: "decline",
      }),
      200,
    );
    expectStatus(await license("bob", item.id, "D"), 403);
    expect(
      (await getJson("bob", "/api/content/received")).rows.find(
        (r: any) => r.contentId === item.id,
      ),
    ).toMatchObject({
      status: "closed",
      canRequestExtension: true,
      extensionRequest: { status: "declined" },
    });
    const audit = psql(
      `select string_agg(event_type, ',' order by id) from audit_log where content_id = '${item.id}' and event_type like 'extension.%'`,
    );
    expect(audit.split(",")).toEqual(
      expect.arrayContaining([
        "extension.requested",
        "extension.approved",
        "extension.ended",
        "extension.declined",
      ]),
    );
  });

  it("P5-28 a revoked share can't be extended", async () => {
    expectStatus(
      await http("alice", "POST", `/api/share/${shareId}/revoke`),
      200,
    );
    psql(
      `update shares set not_after = now() - interval '1 minute' where id = '${shareId}'`,
    );
    expectStatus(
      await http("carol", "POST", "/api/extension-requests", {
        contentId: item.id,
        shareId,
      }),
      403,
      "revoked",
    );
  });

  afterAll(() => {
    // Leave nothing pending in alice's Requests list.
    if (item)
      psql(
        `update extension_requests set status = 'declined' where content_id = '${item.id}' and status = 'pending'`,
      );
  });
});

// Security review of the extension routes (2026-12-12): an extension belongs
// to the access path it was approved for, and ending one never leaves the
// share with more time than it had.
describe("P5 extensions stay on their own access path", () => {
  it("P5-32 ending a share extension closes the share now, even while the item's window is open", async () => {
    const it2 = await createContent("alice", "text-basic.json", {
      title: `P5-32 end share ext ${Date.now()}`,
      policies: [
        { tier: "D", canView: true, canShare: true, canShareWhole: false },
      ],
    });
    const share = await http("bob", "POST", "/api/share", {
      contentId: it2.id,
      sharedToEmail: emails.carol(),
      tier: "D",
      range: { kind: "range", startIndex: 0, endIndex: 0 },
    });
    expectStatus(share, 200);
    const sid = (share.data as any).shareId;
    // The share timed out; the item's own window still runs for 7 days.
    psql(
      `update shares set not_after = now() - interval '1 minute' where id = '${sid}'`,
    );
    const req = await http("carol", "POST", "/api/extension-requests", {
      contentId: it2.id,
      shareId: sid,
    });
    expectStatus(req, 200);
    const rid = (req.data as any).requestId;
    expectStatus(
      await http("alice", "POST", `/api/extension-requests/${rid}/decide`, {
        decision: "approve",
        until: inAnHour(),
      }),
      200,
    );
    expectStatus(await license("carol", it2.id, "D"), 200);

    expectStatus(
      await http("alice", "POST", `/api/extension-requests/${rid}/decide`, {
        decision: "end",
      }),
      200,
    );
    // Before the fix the share was set to the item's end (7 days), so carol kept access.
    expect(
      psql(`select not_after <= now() from shares where id = '${sid}'`),
    ).toBe("t");
    expectStatus(await license("carol", it2.id, "D"), 403);
  });

  it("P5-33 a share extension never extends the same person's addressed access", async () => {
    // bob is addressed (whole item, D) and also holds a 1-paragraph share from alice.
    const it3 = await createContent("alice", "text-basic.json", {
      title: `P5-33 two paths ${Date.now()}`,
      policies: [
        { tier: "D", canView: true, canShare: true, canShareWhole: false },
      ],
    });
    const share = await http("alice", "POST", "/api/share", {
      contentId: it3.id,
      sharedToEmail: emails.bob(),
      tier: "D",
      range: { kind: "range", startIndex: 0, endIndex: 0 },
    });
    expectStatus(share, 200);
    const sid = (share.data as any).shareId;
    psql(
      `update content set not_before = now() - interval '2 hours', not_after = now() - interval '1 minute' where id = '${it3.id}'`,
    );
    psql(
      `update shares set not_after = now() - interval '1 minute' where id = '${sid}'`,
    );

    // An addressed person asks for their own access, not the share.
    expectStatus(
      await http("bob", "POST", "/api/extension-requests", {
        contentId: it3.id,
        shareId: sid,
      }),
      409,
      "addressed to you",
    );

    // Even an approved share extension on record (as an older server allowed)
    // doesn't reopen his addressed, whole-item access.
    psql(`insert into extension_requests (content_id, requested_by, kind, share_id, status, extended_until, decided_at)
          select '${it3.id}', id, 'share', '${sid}', 'approved', now() + interval '1 hour', now() from users where email = '${emails.bob()}'`);
    psql(
      `update shares set not_after = now() + interval '1 hour' where id = '${sid}'`,
    );
    expectStatus(
      await license("bob", it3.id, "D"),
      403,
      "outside its access window",
    );
    // ...while a recipient extension does.
    psql(`insert into extension_requests (content_id, requested_by, kind, status, extended_until, decided_at)
          select '${it3.id}', id, 'recipient', 'approved', now() + interval '1 hour', now() from users where email = '${emails.bob()}'`);
    expectStatus(await license("bob", it3.id, "D"), 200);
  });
});
