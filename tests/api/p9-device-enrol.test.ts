// docs/test-plan.md P9-75 to P9-78: enrolling a device whose keys were made
// on the machine (rudrm-agent enroll). The CA signs the ML-DSA public key
// (pki/device-pki.sh), an admin enrols the certificate with the TPM public
// key, and from then on the device signs with both.
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodeToken, deviceSigned, http, REPO } from "../lib/drm.mjs";
import { devicePki, expectStatus, psql } from "./util";

const PKI = join(REPO, "pki");
const name = `enrol-${Date.now()}.rudrm.test`;
const spkiFile = `out/${name}.spki.der`;

describe("P9 device enrolment", () => {
  const mlDsa = generateKeyPairSync("ml-dsa-65");
  const tpm = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const tpmSpki = tpm.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  let certPem: string;
  let alice: string;
  let deviceId: string | undefined;

  const enrol = (who: "alice" | "bob", body: Record<string, unknown> = {}) =>
    http(who, "POST", "/api/admin/devices", { userId: alice, name, certPem, tpmPublicKeySpki: tpmSpki, ...body });

  beforeAll(() => {
    alice = psql("select id from users where email = 'alice@rudrm.test'");
    writeFileSync(join(PKI, spkiFile), mlDsa.publicKey.export({ type: "spki", format: "der" }));
    devicePki("issue", name, spkiFile);
    certPem = readFileSync(join(PKI, "out", "pq", "devices", `${name}.crt`), "utf8");
  }, 60_000);

  afterAll(() => {
    if (deviceId) {
      psql(`delete from certs where owner_id = '${deviceId}'`);
      psql(`delete from devices where id = '${deviceId}'`);
    }
    rmSync(join(PKI, spkiFile), { force: true });
    rmSync(join(PKI, "out", "pq", "devices", `${name}.crt`), { force: true });
  });

  it("P9-76 only an admin may enrol a device", async () => {
    expectStatus(await enrol("bob"), 403);
  });

  it("P9-77 the certificate must be ours, for this device name, with no private key", async () => {
    const carol = readFileSync(join(PKI, "out", "classical", "users", "carol.crt"), "utf8");
    expectStatus(await enrol("alice", { certPem: carol }), 400, "not issued by the RUDRM PQ intermediate");
    expectStatus(await enrol("alice", { name: "someone-else.rudrm.test" }), 400, `the certificate is for ${name}`);
    expectStatus(await enrol("alice", { certPem: certPem + mlDsa.privateKey.export({ type: "pkcs8", format: "pem" }) }), 400, "private key");
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
    expectStatus(await enrol("alice", { tpmPublicKeySpki: rsa }), 400, "tpmPublicKeySpki");
  });

  it("P9-75 an enrolled device attests with both keys, as tpm", async () => {
    const res = await enrol("alice");
    expectStatus(res, 200);
    deviceId = (res.data as any).deviceId;
    const signed = await deviceSigned(deviceId!, mlDsa.privateKey, "", tpm.privateKey);
    const attested = await http("none", "POST", "/api/attest", signed);
    expectStatus(attested, 200);
    expect(decodeToken((attested.data as any).attestationToken).payload).toMatchObject({ deviceId, userId: alice, keyStorage: "tpm" });
    expect(psql(`select detail->>'name' from audit_log where event_type = 'device.enrolled' order by id desc limit 1`)).toBe(name);
  });

  it("P9-78 the same certificate again is refused", async () => {
    expectStatus(await enrol("alice"), 409, "already enrolled");
  });
});
