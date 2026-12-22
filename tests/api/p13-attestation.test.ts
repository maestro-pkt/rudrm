// site/verify/test-plan.md P13: TPM key attestation at enrollment
// (site/history/tpm-attestation-design.md). The "TPM" is tests/lib/tpm.mjs with a
// maker CA the test stack is told to trust; the test stack runs in `report`
// mode, and the `require` block recreates the app container.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, X509Certificate } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONTAINERS, deviceSigned, enrollRequest, http, PKI_OUT } from "../lib/drm.mjs";
import { restartApp, TEST_CONTAINERS } from "../lib/test-stack.mjs";
import {
  activateCredential, bootLog, bootQuote, certifyInfo, EK_EXT, goodBoot, issueCert, nameOf, quoteInfo, readCert,
  secureBootEvent, softwareTpm, testEkCa, tpmSignature,
} from "../lib/tpm.mjs";
import { expectStatus, machinePki, psql } from "./util";

const stamp = Date.now();
const work = mkdtempSync(join(tmpdir(), "rudrm-p13-"));
const caDir = join(PKI_OUT, "ek-ca");
const enrollDirs = [join(PKI_OUT, "enroll-ca"), join(PKI_OUT, "enroll-test")];
const b64 = (b: Buffer) => b.toString("base64");

function newMachine(ca = "Test TPM CA") {
  const id = `ek-${randomUUID().slice(0, 8)}`;
  issueCert(work, id, ca, EK_EXT, undefined, "/");
  const ek = createPrivateKey(readFileSync(join(work, `${id}.key`)));
  const tpm = softwareTpm({ privateKey: ek, publicKey: createPublicKey(ek) });
  return {
    tpm,
    ekChain: [new X509Certificate(readCert(work, id)).raw],
    keys: { mlDsa: generateKeyPairSync("ml-dsa-65"), tpm: tpm.device },
  };
}
type Machine = ReturnType<typeof newMachine>;

/** Asserts the status and hands back the body. */
function ok(res: { status: number; data: unknown }, status = 200): any {
  expectStatus(res, status);
  return res.data;
}

const challenge = (m: Machine) =>
  http("none", "POST", "/api/enroll/challenge", { ekChain: m.ekChain.map(b64), akPublic: b64(m.tpm.akPublic) });

/** The `attestation` part of an enroll request, answering `c`. */
const answer = (m: Machine, c: any, { wrongSecret = false, keyPublic = m.tpm.keyPublic } = {}) => (signed: Buffer) => {
  const secret = activateCredential(m.tpm.ek.privateKey, nameOf(m.tpm.akPublic), {
    credential: Buffer.from(c.credential, "base64"),
    encryptedSecret: Buffer.from(c.encryptedSecret, "base64"),
  });
  if (wrongSecret) secret[0] ^= 1;
  const attest = certifyInfo(nameOf(keyPublic), createHash("sha256").update(signed).digest());
  return {
    challengeId: c.challengeId,
    secret: b64(secret),
    keyPublic: b64(keyPublic),
    certifyInfo: b64(attest),
    signature: b64(tpmSignature(m.tpm.ak.privateKey, attest)),
  };
};

async function enroll(m: Machine, name: string, extra: Record<string, unknown> = {}, opts = {}) {
  const c = ok(await challenge(m), 200);
  return ok(await enrollRequest({ ...m.keys, name: `p13-${name}`, attestation: answer(m, c, opts), ...extra }), 200);
}

const admin = async () => ok(await http("alice", "GET", "/api/admin/devices"), 200);
const pendingRow = async (name: string) => (await admin()).pending.find((p: any) => p.name === `p13-${name}`);
const deviceRow = async (id: string) => (await admin()).devices.find((d: any) => d.id === id);
const approve = async (id: string) =>
  ok(await http("alice", "POST", `/api/admin/device-enrollments/${id}/approve`), 200).deviceId as string;

function companyCert(label: string) {
  const name = `${label}-${stamp}.corp.test`;
  machinePki("issue", name);
  return {
    chainPem: [readFileSync(join(PKI_OUT, "enroll-test", `${name}.crt`), "utf8")],
    key: createPrivateKey(readFileSync(join(PKI_OUT, "enroll-test", `${name}.key`))),
  };
}

/** One real /api/attest call by an enrolled machine. */
async function attest(m: Machine, deviceId: string) {
  return http("none", "POST", "/api/attest", await deviceSigned(deviceId, m.keys.mlDsa.privateKey, "", m.tpm.device.privateKey));
}

type Events = ReturnType<typeof goodBoot>;
const unsafeBoot = () => [secureBootEvent(false), ...goodBoot().slice(1)];

/** A device proof with the TPM quote of a boot that measured `events`, over this very request. */
async function quoted(m: Machine, deviceId: string, purpose: string, events: Events) {
  const proof = await deviceSigned(deviceId, m.keys.mlDsa.privateKey, purpose, m.tpm.device.privateKey);
  const signed = purpose ? `${proof.nonce}\n${purpose}` : proof.nonce;
  const { pcrs, pcrDigest } = bootQuote(events);
  const info = quoteInfo(pcrs, pcrDigest, createHash("sha256").update(signed).digest());
  return { ...proof, quote: { attest: b64(info), signature: b64(tpmSignature(m.tpm.ak.privateKey, info)) } };
}
const attestQuoted = async (m: Machine, id: string, events: Events) =>
  http("none", "POST", "/api/attest", await quoted(m, id, "", events));

/** POST /api/attest/boot, as the device service does. `quotedEvents` differs from the log in the forged case. */
async function reportBoot(m: Machine, id: string, events: Events, quotedEvents = events) {
  const log = bootLog(events);
  const purpose = `boot\n${createHash("sha256").update(log).digest("hex")}`;
  return http("none", "POST", "/api/attest/boot", { ...(await quoted(m, id, purpose, quotedEvents)), log: b64(log) });
}

/** A machine whose TPM the server has verified, approved by an administrator. */
async function verifiedDevice(name: string) {
  const m = newMachine();
  await enroll(m, name);
  return { m, id: await approve((await pendingRow(name)).id) };
}

beforeAll(() => {
  testEkCa(work, caDir);
  machinePki("init");
}, 120_000);
afterAll(() => {
  psql(`delete from device_enrollments where name like 'p13-%'`);
  psql(`delete from revocations where target_type = 'device' and target_id in (select id from devices where name like 'p13-%')`);
  psql(`delete from devices where name like 'p13-%'`);
  for (const dir of [work, caDir, ...enrollDirs]) rmSync(dir, { recursive: true, force: true });
});

describe("P13 TPM key attestation (report mode)", () => {
  it("P13-01 a genuine TPM is recorded as verified, through approval", async () => {
    const m = newMachine();
    expect((await enroll(m, "genuine")).status).toBe("pending");
    const waiting = await pendingRow("genuine");
    expect(waiting).toMatchObject({ hardware: "verified", ekMaker: "Test TPM CA" });
    const id = await approve(waiting.id);
    expect(await deviceRow(id)).toMatchObject({ hardware: "verified", ekMaker: "Test TPM CA" });
  });

  // Anyone who has a machine's certificate can ask for challenges; that must not spoil its own.
  it("P13-09 other requests for challenges do not push out a machine's own", async () => {
    const m = newMachine();
    const first = ok(await challenge(m), 200);
    for (let i = 0; i < 6; i++) ok(await challenge(m), 200);
    ok(await enrollRequest({ ...m.keys, name: "p13-crowded", attestation: answer(m, first) }), 200);
    expect(await pendingRow("crowded")).toMatchObject({ hardware: "verified" });
  });

  it("P13-02 a maker nobody trusts gets no challenge, and may still enroll unverified", async () => {
    issueCert(work, "rogue", undefined, "basicConstraints=critical,CA:TRUE");
    const m = newMachine("rogue");
    const c = ok(await challenge(m), 200);
    expect(c.challengeId).toBeUndefined();
    expect(c.reason).toMatch(/not issued by a trusted TPM maker/);
    ok(await enrollRequest({ ...m.keys, name: "p13-rogue" }), 200);
    expect(await pendingRow("rogue")).toMatchObject({ hardware: "unverified" });
  });

  it("P13-06 a boot report records what is unsafe, and in report mode blocks nothing", async () => {
    const { m, id } = await verifiedDevice("boot-report");
    expect(ok(await reportBoot(m, id, goodBoot()))).toEqual({ recorded: true, reasons: [] });
    expect(await deviceRow(id)).toMatchObject({ bootProblems: null });
    expect(ok(await reportBoot(m, id, unsafeBoot()))).toEqual({ recorded: true, reasons: ["Secure Boot is off"] });
    expect(await deviceRow(id)).toMatchObject({ bootProblems: "Secure Boot is off" });
    expect(psql(`select count(*) from audit_log where event_type = 'device.boot_rejected' and detail->>'deviceId' = '${id}'`)).toBe("1");
    ok(await attest(m, id), 200);
  });

  it("P13-07 a log the quote does not match, or a quote for another request, is refused", async () => {
    const { m, id } = await verifiedDevice("boot-forged");
    expectStatus(await reportBoot(m, id, goodBoot(), unsafeBoot()), 400);
    const log = bootLog(goodBoot());
    const stale = await quoted(m, id, "", goodBoot()); // its quote covers another purpose
    const fresh = await deviceSigned(id, m.keys.mlDsa.privateKey, `boot\n${createHash("sha256").update(log).digest("hex")}`, m.tpm.device.privateKey);
    expectStatus(await http("none", "POST", "/api/attest/boot", { ...fresh, quote: stale.quote, log: b64(log) }), 401);
    expect(await deviceRow(id)).toMatchObject({ bootReportedAt: null });
  });

  it("P13-03 a wrong secret, a reused challenge or another key is not attested", async () => {
    const lateBefore = psql(`select count(*) from audit_log where event_type = 'device.attestation_failed' and detail->>'name' = 'p13-late-fail'`);
    const wrong = newMachine();
    await enroll(wrong, "wrong-secret", {}, { wrongSecret: true });

    const other = newMachine();
    const stranger = softwareTpm().keyPublic;
    await enroll(other, "other-key", {}, { keyPublic: stranger });

    const replay = newMachine();
    const c = ok(await challenge(replay), 200);
    ok(await enrollRequest({ ...replay.keys, name: "p13-first-use", attestation: answer(replay, c) }), 200);
    const again = { ...replay.keys, mlDsa: generateKeyPairSync("ml-dsa-65") };
    ok(await enrollRequest({ ...again, name: "p13-replay", attestation: answer(replay, c) }), 200);

    for (const name of ["wrong-secret", "other-key", "replay"]) {
      const row = await pendingRow(name);
      expect(row, name).toMatchObject({ hardware: "unverified" });
      expect(row.reason).toMatch(/TPM attestation/);
    }
    expect(psql(`select count(*) from audit_log where event_type = 'device.attestation_failed' and detail->>'name' = 'p13-wrong-secret'`)).not.toBe("0"); // earlier runs' rows stay
    // The first failure of a request already waiting is recorded too, once.
    const late = newMachine();
    ok(await enrollRequest({ ...late.keys, name: "p13-late-fail" }), 200);
    for (let i = 0; i < 2; i++) await enroll(late, "late-fail", {}, { wrongSecret: true });
    expect(psql(`select count(*) from audit_log where event_type = 'device.attestation_failed' and detail->>'name' = 'p13-late-fail'`)).toBe(String(1 + Number(lateBefore)));

    // An enrolled device is named as the server knows it, not as the request calls it.
    const known = await verifiedDevice("known-fail");
    await enroll(known.m, "someone-else", {}, { wrongSecret: true });
    expect(psql(`select detail->>'name' || ' ' || (detail->>'claimedName') from audit_log where event_type = 'device.attestation_failed' and detail->>'deviceId' = '${known.id}'`))
      .toBe("p13-known-fail p13-someone-else");

    // Asking again while waiting adds nothing: this route is unauthenticated.
    const rows = () => psql(`select count(*) from audit_log where event_type = 'device.attestation_failed' and detail->>'name' = 'p13-wrong-secret'`);
    const before = rows();
    ok(await enrollRequest({ ...wrong.keys, name: "p13-wrong-secret", attestation: answer(wrong, ok(await challenge(wrong), 200), { wrongSecret: true }) }), 200);
    expect(rows()).toBe(before);
  });

  it("P13-04 an enrolled device attests on its next request, but only for its own TPM key", async () => {
    const m = newMachine();
    ok(await enrollRequest({ ...m.keys, name: "p13-later" }), 200);
    const id = await approve((await pendingRow("later")).id);
    expect(await deviceRow(id)).toMatchObject({ hardware: "unverified" });

    // Same ML-DSA key, another TPM's device key: that says nothing about the enrolled one.
    const elsewhere = newMachine();
    elsewhere.keys.mlDsa = m.keys.mlDsa;
    expect((await enroll(elsewhere, "later")).attested).toBeUndefined();
    expect(await deviceRow(id)).toMatchObject({ hardware: "unverified" });

    // The reply says the evidence was recorded, so the agent can stop asking daily.
    expect((await enroll(m, "later")).attested).toBe(true);
    expect(await deviceRow(id)).toMatchObject({ hardware: "verified" });
  });

  it("P13-05 a company certificate admits an unverified machine at once", async () => {
    const m = newMachine();
    const reply = ok(await enrollRequest({ ...m.keys, name: "p13-cert", machine: companyCert("report") }), 200);
    expect(reply.status).toBe("enrolled");
    ok(await attest(m, reply.deviceId), 200);
  });
});

// Only the suite's own stack may be restarted with another setting.
describe.skipIf(CONTAINERS.nuxtMtls !== TEST_CONTAINERS.nuxtMtls)("P13 TPM key attestation (require mode)", () => {
  beforeAll(() => restartApp({ DEVICE_ATTESTATION: "require" }), 600_000);
  afterAll(() => restartApp(), 600_000);

  it("P13-10 a company certificate alone no longer admits", async () => {
    const m = newMachine();
    const cert = companyCert("require");
    const queued = ok(await enrollRequest({ ...m.keys, name: "p13-req-cert", machine: cert }), 200);
    expect(queued.status).toBe("pending");
    expect(queued.reason).toMatch(/TPM/);
    const admitted = await enroll(m, "req-cert", { machine: cert });
    expect(admitted).toMatchObject({ status: "enrolled", attested: true });
    expect(await deviceRow(admitted.deviceId)).toMatchObject({ hardware: "verified", method: "machine_cert" });
    ok(await reportBoot(m, admitted.deviceId, goodBoot()));
    ok(await attestQuoted(m, admitted.deviceId, goodBoot()), 200);
  });

  it("P13-11 approving an unverified machine exempts it", async () => {
    const m = newMachine();
    ok(await enrollRequest({ ...m.keys, name: "p13-req-exempt" }), 200);
    const id = await approve((await pendingRow("req-exempt")).id);
    expect(await deviceRow(id)).toMatchObject({ hardware: "exempt" });
    ok(await attest(m, id), 200);
  });

  it("P13-12 an unverified device is refused until an administrator allows it", async () => {
    const m = newMachine();
    ok(await enrollRequest({ ...m.keys, name: "p13-req-old" }), 200);
    const id = await approve((await pendingRow("req-old")).id);
    psql(`update devices set hardware = 'unverified' where id = '${id}'`);
    expectStatus(await attest(m, id), 401);
    expectStatus(await http("bob", "POST", `/api/admin/devices/${id}/exempt`), 403);
    ok(await http("alice", "POST", `/api/admin/devices/${id}/exempt`), 200);
    ok(await attest(m, id), 200);
    expect(psql(`select count(*) from audit_log where event_type = 'device.hardware_exempted' and detail->>'deviceId' = '${id}'`)).toBe("2"); // on approval, then by the button
  });

  it("P13-13 a verified device works only with a quote of a boot that passed", async () => {
    const { m, id } = await verifiedDevice("req-boot");
    expectStatus(await attest(m, id), 401); // no quote
    expectStatus(await attestQuoted(m, id, goodBoot()), 401); // never reported
    ok(await reportBoot(m, id, goodBoot()));
    ok(await attestQuoted(m, id, goodBoot()), 200);
    expectStatus(await attestQuoted(m, id, unsafeBoot()), 401); // rebooted since the report
    ok(await reportBoot(m, id, unsafeBoot()));
    const refused = await attestQuoted(m, id, unsafeBoot());
    expectStatus(refused, 401);
    expect(JSON.stringify(refused.data)).toContain("Secure Boot is off");
    expectStatus(await attestQuoted(m, id, goodBoot()), 401); // the last report is the one that counts
  });

  // PCRs 16 and 23 can be reset and refilled by software, so the digest alone says nothing.
  it("P13-14 a quote must cover exactly the boot PCRs, on the report and on every request", async () => {
    const { m, id } = await verifiedDevice("req-selection");
    ok(await reportBoot(m, id, goodBoot()));
    const proof = await deviceSigned(id, m.keys.mlDsa.privateKey, "", m.tpm.device.privateKey);
    const info = quoteInfo([16, 23], bootQuote(goodBoot()).pcrDigest, createHash("sha256").update(proof.nonce).digest());
    const quote = { attest: b64(info), signature: b64(tpmSignature(m.tpm.ak.privateKey, info)) };
    const refused = await http("none", "POST", "/api/attest", { ...proof, quote });
    expectStatus(refused, 401);
    expect(JSON.stringify(refused.data)).toContain("does not cover the boot PCRs");
  });

  it("P13-15 an administrator can let in a machine whose boot is rejected, and only then", async () => {
    const { m, id } = await verifiedDevice("req-override");
    const exempt = () => http("alice", "POST", `/api/admin/devices/${id}/exempt`);
    ok(await reportBoot(m, id, goodBoot()));
    expectStatus(await exempt(), 409); // nothing to override
    ok(await reportBoot(m, id, unsafeBoot()));
    expectStatus(await attestQuoted(m, id, unsafeBoot()), 401);
    ok(await exempt());
    ok(await attestQuoted(m, id, unsafeBoot()), 200);
    expect(await deviceRow(id)).toMatchObject({ hardware: "exempt", bootProblems: "Secure Boot is off" });
  });
});
