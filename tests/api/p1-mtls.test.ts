/**
 * @module tests/api/p1-mtls.test
 * site/verify/test-plan.md phase 1 - PKI + mTLS. Browser rows (P1-11 to P1-15) stay
 * manual; the landing page's server side is covered at the end.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { certFingerprint, http, PKI_OUT, emails } from "../lib/drm.mjs";
import { dockerAvailable, expectStatus } from "./util";

/**
 * openssl inside alpine/openssl with pki/out mounted at /p (the test plan's own commands).
 * Called by: P1-01, P1-02 and P1-03.
 *
 * @returns the exit code, and openssl's output (stdout and stderr together when it fails).
 */
function openssl(args: string[]): { code: number; out: string } {
  try {
    // MSYS_NO_PATHCONV: Git Bash on Windows would turn the container's paths into Windows ones.
    const out = execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "-v",
        `${PKI_OUT}:/p:ro`,
        "alpine/openssl:latest",
        ...args,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, MSYS_NO_PATHCONV: "1" },
      },
    );
    return { code: 0, out };
  } catch (e: any) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

describe.skipIf(!dockerAvailable())(
  "P1 certificate chains (openssl in docker)",
  () => {
    it("P1-01 classical chain verifies (server + alice)", () => {
      const r = openssl([
        "verify",
        "-CAfile",
        "/p/web/root.crt",
        "-untrusted",
        "/p/web/ca-bundle.pem",
        "/p/web/server/server.crt",
        "/p/web/users/alice.crt",
      ]);
      expect(r.out).toContain("server.crt: OK");
      expect(r.out).toContain("alice.crt: OK");
    });

    it("P1-02 PQ chain verifies (device-01 + license signer)", () => {
      const r = openssl([
        "verify",
        "-CAfile",
        "/p/pq/ca/root.crt",
        "-untrusted",
        "/p/pq/intermediate/intermediate.crt",
        "/p/pq/devices/device-01.crt",
        "/p/pq/license/license-signing.crt",
      ]);
      expect(r.out).toContain("device-01.crt: OK");
      expect(r.out).toContain("license-signing.crt: OK");
    });

    it("P1-03 mallory is revoked in the CRL", () => {
      const r = openssl([
        "verify",
        "-crl_check",
        "-CRLfile",
        "/p/web/issuers/users-g1-p384.crl",
        "-CAfile",
        "/p/web/root.crt",
        "-untrusted",
        "/p/web/issuers/users-g1-p384.crt",
        "/p/web/users/mallory.crt",
      ]);
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/error 23 .*certificate revoked/);
    });
  },
);

describe("P1 mTLS identity mapping", () => {
  it("P1-04 alice: 200 over X25519MLKEM768, mapped to a user", async () => {
    const res = await http("alice", "GET", "/api/whoami");
    expectStatus(res, 200);
    expect(res.group).toBe("X25519MLKEM768");
    expect(res.data).toMatchObject({
      ownerType: "user",
      hierarchy: "classical",
      fingerprint: certFingerprint("alice"),
    });
  });

  it("P1-05 carol: valid cert, no rights needed for whoami", async () => {
    expectStatus(await http("carol", "GET", "/api/whoami"), 200);
  });

  it("P1-06 mallory: 401 client certificate revoked", async () => {
    expectStatus(
      await http("mallory", "GET", "/api/whoami"),
      401,
      "client certificate revoked",
    );
  });

  it("P1-07 no cert: a proper 401, not a dropped connection", async () => {
    expectStatus(
      await http("none", "GET", "/api/whoami"),
      401,
      "client certificate required",
    );
  });

  it("P1-08 device-01: PQ hierarchy, mapped to a device", async () => {
    const res = await http("device-01", "GET", "/api/whoami");
    expectStatus(res, 200);
    expect(res.data).toMatchObject({ hierarchy: "pq", ownerType: "device" });
    expect(res.data.deviceId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("P1-09 handshake succeeds with only the hybrid group offered", async () => {
    const res = await http("alice", "GET", "/api/whoami", undefined, {
      ecdhCurve: "X25519MLKEM768",
    });
    expectStatus(res, 200);
    expect(res.group).toBe("X25519MLKEM768");
  });
});

describe("P1 public landing page (no cert needed) vs everything else", () => {
  it("P1-14 / and /api/session work without a cert; /api/session says why not signed in", async () => {
    expectStatus(await http("none", "GET", "/"), 200);
    const s = await http("none", "GET", "/api/session");
    expectStatus(s, 200);
    expect(s.data).toEqual({
      signedIn: false,
      reason: "client certificate required",
    });
  });

  it("P1-15 /api/session names the signed-in user, or the cert problem", async () => {
    expect((await http("alice", "GET", "/api/session")).data).toMatchObject({
      signedIn: true,
      email: emails.alice(),
    });
    expect((await http("mallory", "GET", "/api/session")).data).toMatchObject({
      signedIn: false,
      reason: "client certificate revoked",
    });
  });

  it("other pages still require a cert, and errors keep their status (not 500)", async () => {
    expectStatus(
      await http("none", "GET", "/viewer/00000000-0000-0000-0000-000000000000"),
      401,
    );
    expectStatus(await http("none", "GET", "/nope"), 401);
    expectStatus(await http("alice", "GET", "/nope"), 404);
  });
});
