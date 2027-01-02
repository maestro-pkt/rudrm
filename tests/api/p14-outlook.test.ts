/**
 * @module tests/api/p14-outlook.test
 * site/verify/test-plan.md phase 14 (protected clips in email, API level).
 * The sender gets a public reference to put in an email; every reader is
 * checked on their own by POST /api/clip/read, then leases like any Office clip.
 * The Outlook add-in itself is checked by hand.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  aesGcmDecrypt,
  certFingerprint,
  clipLease,
  decodeToken,
  deviceKeyFor,
  deviceSigned,
  emails,
  fixture,
  http,
  lease,
} from "../lib/drm.mjs";
import { createContent, deviceId, expectStatus, getJson, psql } from "./util";

/** The people these tests use. */
type Who = "alice" | "bob" | "carol";

describe("P14 protected clips in email", () => {
  /** The fixture's text, one entry per segment. */
  const paragraphs = (fixture("text-clip.json").text as string).split("\n\n");
  /** The item's policies: whether Tier D may be copied to Outlook is what the tests vary. */
  const policies = (outlook: boolean) => [
    { tier: "D", canView: true, canClipOutlook: outlook, canShare: true },
    { tier: "E", canView: true, canClipOutlook: false },
  ];
  /** Item that allows Copy to Outlook. */
  let id: string;
  /** Item that doesn't. */
  let off: string;
  /** device-01's id. */
  let dev: string;

  /**
   * An item from bob, addressed to alice on Tier D.
   * Called by: beforeAll.
   */
  const make = async (outlook: boolean) =>
    (
      await createContent("bob", "text-clip.json", {
        policies: policies(outlook),
        recipients: [{ email: emails.alice(), allowedTiers: ["D"] }],
      })
    ).id;

  /**
   * Reads a clip as the add-in does: the person's certificate and a device signature over the
   * reference.
   * Called by: P14-01, P14-04, P14-05, P14-06, P14-07 and P14-08.
   *
   * @param ref - what the email holds: item and range.
   * @param signedRef - what the device signs instead, to test a mismatch.
   */
  async function read(who: Who, ref: string, signedRef = ref) {
    const fields = await deviceSigned(
      dev,
      deviceKeyFor(),
      `clip-read\n${signedRef}`,
    );
    return http(who, "POST", "/api/clip/read", { ...fields, ref });
  }
  /**
   * The sender's side: asks for a reference to put in an email.
   * Called by: P14-01 and P14-03.
   */
  const copy = (
    who: Who,
    contentId: string,
    extra: Record<string, unknown> = {},
  ) =>
    http(who, "POST", "/api/clip", {
      contentId,
      tier: "D",
      targetApp: "outlook",
      ...extra,
    });

  beforeAll(async () => {
    dev = await deviceId();
    id = await make(true);
    off = await make(false);
  });

  it("P14-01 the tier's policy must allow Copy to Outlook, for the sender and for the reader", async () => {
    expectStatus(
      await copy("alice", off),
      403,
      "does not allow clipping to outlook",
    );
    expectStatus(await read("alice", `${off}:whole`), 403, "Outlook");
  });

  it("P14-02 the policy round-trips to the creator", async () => {
    const meta = await getJson("bob", `/api/content/${id}`);
    expect(meta.policies.find((p: any) => p.tier === "D").canClipOutlook).toBe(
      true,
    );
  });

  it("P14-03 copy returns a reference, makes no grant, and is audited", async () => {
    const res = await copy("alice", id, {
      range: {
        kind: "range",
        startIndex: 0,
        endIndex: 1,
        startOffset: 5,
        endOffset: 9,
      },
    });
    expectStatus(res, 200);
    expect(res.data).toEqual({ ref: `${id}:0+5-1+9` });
    expect(
      psql(`select count(*) from clip_grants where content_id = '${id}'`),
    ).toBe("0");
    expect(
      psql(
        `select count(*) from audit_log where content_id = '${id}' and event_type = 'clip.granted'`,
      ),
    ).toBe("1");
  });

  it("P14-04 an addressed reader gets ciphertext and a license bound to them, and can lease it", async () => {
    const res = await read("alice", `${id}:0-1`);
    expectStatus(res, 200);
    expect(res.data).toMatchObject({
      contentId: id,
      tier: "D",
      targetApp: "outlook",
    });
    const cnf = decodeToken(res.data.license).payload.cnf;
    expect(cnf["x5t#S256"]).toBe(certFingerprint("alice"));
    expect(res.data.segments.map((s: any) => s.index)).toEqual([0, 1]);

    const l = await clipLease(
      dev,
      deviceKeyFor(),
      res.data.licenseId,
      res.data.segments.map((s: any) => s.segmentId),
    );
    expect(l.error).toBeUndefined();
    for (const s of res.data.segments) {
      expect(
        aesGcmDecrypt(
          l.deks.get(s.segmentId),
          Buffer.from(s.ciphertext, "base64"),
        ).toString("utf8"),
      ).toBe(paragraphs[s.index]);
    }
    const browser = await lease("alice", res.data.licenseId, [
      res.data.segments[0].segmentId,
    ]);
    expect(browser.status).toBe(403);
    expect(
      psql(
        `select count(*) from audit_log where content_id = '${id}' and event_type = 'clip.read'`,
      ),
    ).toBe("1");

    // Revoking the reader's clip license stops the next renewal.
    expectStatus(
      await http("bob", "POST", `/api/license/${res.data.licenseId}/revoke`),
      200,
    );
    const after = await clipLease(dev, deviceKeyFor(), res.data.licenseId, [
      res.data.segments[0].segmentId,
    ]);
    expect(after.status).toBeGreaterThanOrEqual(400);
  });

  it("P14-05 a snippet reference is trimmed by the lease", async () => {
    const res = await read("alice", `${id}:0+5-1+9`);
    expectStatus(res, 200);
    const l = await clipLease(
      dev,
      deviceKeyFor(),
      res.data.licenseId,
      res.data.segments.map((s: any) => s.segmentId),
    );
    expect(l.trim).toEqual({
      startIndex: 0,
      startOffset: 5,
      endIndex: 1,
      endOffset: 9,
    });
  });

  it("P14-06 someone the content was never addressed or shared to is refused", async () => {
    expectStatus(await read("carol", `${id}:whole`), 403, "not addressed");
  });

  it("P14-07 a share recipient reads only within the shared range", async () => {
    expectStatus(
      await http("alice", "POST", "/api/share", {
        contentId: id,
        sharedToEmail: emails.carol(),
        tier: "D",
        range: { kind: "range", startIndex: 0, endIndex: 1 },
      }),
      200,
    );
    expectStatus(await read("carol", `${id}:0-1`), 200);
    expectStatus(
      await read("carol", `${id}:0-2`),
      403,
      "outside the shared range",
    );
    expectStatus(
      await read("carol", `${id}:whole`),
      403,
      "outside the shared range",
    );
  });

  it("P14-08 a malformed reference, or a signature over another one, is refused", async () => {
    for (const bad of [
      "x",
      `${id}`,
      `${id}:2-1`,
      `${id}:0+3-1`,
      `${id}:0-99`,
      `${id}:whole\n`,
    ]) {
      expectStatus(await read("alice", bad), 400);
    }
    expectStatus(
      await read("alice", `${id}:whole`, `${id}:0-0`),
      401,
      "signature does not verify",
    );
  });

  it("P14-09 the lease names the reader, not the sender, by user number", async () => {
    const res = await read("alice", `${id}:0-0`);
    expectStatus(res, 200);
    const l = await clipLease(dev, deviceKeyFor(), res.data.licenseId, [
      res.data.segments[0].segmentId,
    ]);
    expect(l.userNumber).toBe(
      psql(`select user_number from users where email = '${emails.alice()}'`),
    );
    expect(l.userNumber).toMatch(/^[1-9][0-9]{6}$/);
  });
});
