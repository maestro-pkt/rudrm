/**
 * @module tests/api/p9-uuid-validation.test
 * site/verify/test-plan.md phase 9 - F-1 from the 2026-12-09 web pentest
 * (reports/pentest-report.md of that engagement). A malformed (non-UUID) id in a
 * path param or body field used to reach a Drizzle eq(<uuid column>, value)
 * and surface as a generic HTTP 500 (Postgres 22P02, uuid.c/string_to_uuid);
 * server/server/utils/ids.ts now rejects it with a 400 *before* the DB call,
 * while a well-formed-but-nonexistent id still falls through to the route's
 * own 403/404 (the fail-closed path must not regress).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { describe, it } from "vitest";
import { http, emails } from "../lib/drm.mjs";
import { createContent, expectStatus, getJson, license } from "./util";

/** An id that Postgres can't cast to uuid. */
const BAD = "not-a-uuid";
/** well-formed v4 UUID that does not exist in the DB */
const ABSENT = "00000000-0000-4000-8000-000000000000";

describe("F-1 malformed-UUID input validation", () => {
  it("router-param routes: non-UUID id -> 400, not 500", async () => {
    expectStatus(
      await http("alice", "GET", `/api/content/${BAD}`),
      400,
      "must be a valid UUID",
    );
    expectStatus(
      await http("alice", "GET", `/api/content/${BAD}/access`),
      400,
      "must be a valid UUID",
    );
    expectStatus(
      await http("alice", "GET", `/api/lease/${BAD}/font`),
      400,
      "must be a valid UUID",
    );
    expectStatus(
      await http("alice", "POST", `/api/license/${BAD}/revoke`),
      400,
      "must be a valid UUID",
    );
    expectStatus(
      await http("alice", "POST", `/api/share/${BAD}/revoke`),
      400,
      "must be a valid UUID",
    );
    expectStatus(
      await http("alice", "GET", `/api/segment/${BAD}?leaseId=${ABSENT}`),
      400,
      "must be a valid UUID",
    );
  });

  it("body-field routes: non-UUID id -> 400, not 500", async () => {
    expectStatus(
      await http("alice", "POST", "/api/license", {
        contentId: BAD,
        tier: "D",
      }),
      400,
      "contentId must be a valid UUID",
    );
    expectStatus(
      await http("alice", "POST", "/api/share", {
        contentId: BAD,
        sharedToEmail: emails.bob(),
        tier: "D",
      }),
      400,
      "contentId must be a valid UUID",
    );
    expectStatus(
      await http("alice", "POST", "/api/clip", {
        contentId: BAD,
        tier: "D",
        targetApp: "word",
      }),
      400,
      "contentId must be a valid UUID",
    );
    const kem = { kty: "AKP", alg: "ML-KEM-1024", pub: "AA" };
    expectStatus(
      await http("alice", "POST", "/api/lease", {
        licenseId: BAD,
        clientKemPub: kem,
        segmentIds: [ABSENT],
      }),
      400,
      "licenseId must be a valid UUID",
    );
    expectStatus(
      await http("alice", "POST", "/api/lease", {
        licenseId: ABSENT,
        clientKemPub: kem,
        segmentIds: [BAD],
      }),
      400,
      "segmentIds must be a valid UUID",
    );
  });

  it("device-signed route (mTLS-exempt): non-UUID deviceId -> 400, not 500", async () => {
    // /api/attest/nonce needs no client cert; the point is the 400 vs 500.
    expectStatus(
      await http("none", "POST", "/api/attest/nonce", { deviceId: BAD }),
      400,
      "deviceId must be a valid UUID",
    );
  });

  it("fail-closed path preserved: well-formed but absent id still 403/404 (not 400/500)", async () => {
    const item = await createContent("alice", "text-basic.json");
    const segId = (await getJson("alice", `/api/content/${item.id}`))
      .segments[0].id;
    // absent content id: row lookup misses -> clean 404 (not 400/500)
    expectStatus(await http("carol", "GET", `/api/content/${ABSENT}`), 404);
    // absent license id on lease -> 404 "license not found"
    const kem = { kty: "AKP", alg: "ML-KEM-1024", pub: "AA" };
    expectStatus(
      await http("alice", "POST", "/api/lease", {
        licenseId: ABSENT,
        clientKemPub: kem,
        segmentIds: [segId],
      }),
      404,
    );
    // absent license request for a real content item alice created still works (200) - the fix didn't break the happy path
    expectStatus(await license("alice", item.id, "D"), 200);
  });
});
