/**
 * @module tests/api/p16-replacement.test
 * A person adds their own replacement certificate (site/verify/test-plan.md phase 16).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { X509Certificate, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  aesGcmDecrypt,
  fixture,
  http,
  lease,
  PKI_USER_DOMAIN,
  decodeToken,
} from "../lib/drm.mjs";
import { addIssuers } from "./issuers.ts";
import { createContent, expectStatus, getJson, license, psql } from "./util.ts";

/** Marks this run's people. */
const run = randomBytes(4).toString("hex");
/**
 * This run's address for a person.
 * Called by: issue(), person(), P16-01 and P16-03.
 */
const email = (name: string) => `${name}.${run}@${PKI_USER_DOMAIN}`;
/** A client certificate and its key, as PEM. */
type Identity = { cert: string; key: string };
/** The extra CAs; see addIssuers(). */
let extra: Awaited<ReturnType<typeof addIssuers>>;
/** The next serial: each certificate and its files get their own. */
let serial = 500;
/**
 * A new certificate, by default the replacement kind: from Users CA B, for the person's own
 * address.
 * Called by: person(), beforeAll, P16-01, P16-05 and P16-06.
 *
 * @param signer - the CA's id.
 * @param cn - the address in it.
 */
const issue = (name: string, signer = "users-b", cn = email(name)) =>
  extra.pki.leaf(`${name}-${serial}`, cn, signer, serial++);
/**
 * The fingerprint as the server writes it.
 * Called by: P16-03 and P16-04.
 */
const fingerprint = (who: Identity) =>
  new X509Certificate(who.cert).fingerprint256.replace(/:/g, "");

/** Ids of the people added, to remove at the end. */
const added: string[] = [];
/**
 * A new person, enrolled by the admin with a certificate from Users CA A.
 * Called by: beforeAll and P16-06.
 */
async function person(name: string) {
  const res = await http("alice", "POST", "/api/admin/users", {
    email: email(name),
    displayName: name,
    canReceive: true,
  });
  expectStatus(res, 200);
  const { id } = res.data as { id: string };
  added.push(id);
  const old = issue(name, "users-a");
  expectStatus(
    await http("alice", "POST", `/api/admin/users/${id}/certs`, {
      certificate: old.cert,
    }),
    200,
  );
  return { id, old };
}
/**
 * A person sends their own replacement certificate.
 * Called by: P16-01, P16-03, P16-05 and P16-06.
 *
 * @param as - the certificate they are signed in with.
 */
const replace = (as: Identity, certificate: string) =>
  http(as, "POST", "/api/me/certs", { certificate });

/** The person whose certificate is replaced. */
let frank: Awaited<ReturnType<typeof person>>;
/** frank's replacement, which P16-03 adds. */
let next: Identity;

beforeAll(async () => {
  extra = await addIssuers();
  frank = await person("frank");
  next = issue("frank");
});

afterAll(async () => {
  extra.restore();
  for (const id of added)
    await http("alice", "DELETE", `/api/admin/users/${id}`);
});

describe("P16 replacing your own certificate", () => {
  it("P16-01 refuses another person's, another CA's, a revoked and an enrolled certificate, and a key", async () => {
    expectStatus(
      await replace(
        frank.old,
        issue("frank", "users-b", email("someone")).cert,
      ),
      400,
      "not " + email("frank"),
    );
    expectStatus(
      await replace(frank.old, issue("frank", "services").cert),
      400,
      "not issued by the RUDRM user CA",
    );
    expectStatus(
      await replace(frank.old, frank.old.cert),
      409,
      "already enrolled",
    );
    expectStatus(await replace(frank.old, next.key), 400, "private key");
    const revoked = issue("frank");
    extra.pki.crl("users-b", [`frank-${serial - 1}`]);
    extra.publish("users-b.crl");
    expectStatus(
      await replace(frank.old, revoked.cert),
      400,
      "revocation list",
    );
    expectStatus(
      await http(frank.old, "POST", "/api/me/certs", {
        certificate: next.cert,
        userId: "x",
      }),
      400,
      "unknown",
    );
  });

  it("P16-02 needs a signed-in person", async () => {
    expectStatus(
      await http("none", "POST", "/api/me/certs", { certificate: next.cert }),
      401,
    );
    expectStatus(
      await http("device-01", "POST", "/api/me/certs", {
        certificate: next.cert,
      }),
      401,
    );
  });

  it("P16-03 adds the replacement, and content opens with it", async () => {
    const item = await createContent("alice", "text-basic.json", {
      recipients: [{ email: email("frank"), allowedTiers: ["D"] }],
    });
    expectStatus(await replace(frank.old, next.cert), 200);

    const lic = await license(next, item.id);
    expectStatus(lic, 200);
    expect(decodeToken(lic.data.license).payload.cnf["x5t#S256"]).toBe(
      fingerprint(next),
    );
    const meta = await getJson(next, `/api/content/${item.id}`);
    const l = await lease(
      next,
      lic.data.licenseId,
      meta.segments.map((s: any) => s.id),
      undefined,
      undefined,
    );
    expect(l.error).toBeUndefined();
    const seg = meta.segments[0];
    const res = await http(
      next,
      "GET",
      `/api/segment/${seg.id}?leaseId=${l.leaseId}`,
      undefined,
      { raw: true },
    );
    expectStatus(res, 200);
    expect(aesGcmDecrypt(l.deks.get(seg.id), res.data).toString("utf8")).toBe(
      (fixture("text-basic.json").text as string).split("\n\n")[0],
    );
    // The old one keeps working until it expires or is revoked.
    expectStatus(await http(frank.old, "GET", "/api/whoami"), 200);
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'user.cert_replaced' and actor_user_id = '${frank.id}'`,
      ),
    ).toBe("1");
  });

  it("P16-04 lists your certificates and says which one you're using", async () => {
    const mine = await getJson(next, "/api/me/certs");
    expect(
      mine.map((c: any) => [c.fingerprint, c.current, c.state]).sort(),
    ).toEqual(
      [
        [fingerprint(frank.old), false, "valid"],
        [fingerprint(next), true, "valid"],
      ].sort(),
    );
  });

  it("P16-05 refuses a second one the same day, from either certificate", async () => {
    const third = issue("frank");
    expectStatus(await replace(next, third.cert), 429, "24 hours");
    expectStatus(await replace(frank.old, third.cert), 429, "24 hours");
  });

  it("P16-06 takes only one of two sent at once", async () => {
    const gina = await person("gina");
    const [a, b] = [issue("gina"), issue("gina")];
    const answers = await Promise.all([
      replace(gina.old, a.cert),
      replace(gina.old, b.cert),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 429]);
  });
});
