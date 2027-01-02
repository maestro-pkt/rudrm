/**
 * @module tests/api/p13-attestation.test
 * site/verify/test-plan.md P13: TPM key attestation at enrollment
 * (site/history/tpm-attestation-design.md). The "TPM" is tests/lib/tpm.mjs with a
 * maker CA the test stack is told to trust; the test stack runs in `report`
 * mode, and the `require` block recreates the app container.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CONTAINERS,
  deviceSigned,
  enrollRequest,
  http,
  PKI_OUT,
  retryRateLimit,
} from "../lib/drm.mjs";
import { restartApp, TEST_CONTAINERS } from "../lib/test-stack.mjs";
import {
  activateCredential,
  bootLog,
  bootQuote,
  certifyInfo,
  EK_EXT,
  goodBoot,
  issueCert,
  nameOf,
  quoteInfo,
  readCert,
  secureBootEvent,
  softwareTpm,
  testEkCa,
  tpmSignature,
} from "../lib/tpm.mjs";
import { expectStatus, machinePki, psql } from "./util";

/** Makes this run's company certificate names unique. */
const stamp = Date.now();
/** Where the test maker CA and the EK certificates are made. */
const work = mkdtempSync(join(tmpdir(), "rudrm-p13-"));
/** The TPM makers the server trusts (DEVICE_EK_CA_DIR in docker-compose.test.yml). */
const caDir = join(PKI_OUT, "ek-ca");
/** What machinePki() writes; removed at the end. */
const enrollDirs = [join(PKI_OUT, "enroll-ca"), join(PKI_OUT, "enroll-test")];
/** The encoding of every binary field in the API. */
const b64 = (b: Buffer) => b.toString("base64");

/**
 * A PC with a TPM: its keys, and an EK certificate from `ca`.
 * Called by: verifiedDevice(), P13-01, P13-02, P13-03, P13-04 and other tests here.
 *
 * @param ca - a name under `work`; by default the maker the server trusts.
 */
function newMachine(ca = "Test TPM CA") {
  const id = `ek-${randomUUID().slice(0, 8)}`;
  issueCert(work, id, ca, EK_EXT, undefined, "/");
  const ek = createPrivateKey(readFileSync(join(work, `${id}.key`)));
  const tpm = softwareTpm({ privateKey: ek, publicKey: createPublicKey(ek) });
  return {
    tpm,
    ekChain: [new X509Certificate(readCert(work, id)).raw],
    keys: { mlDsa: generateKeyPairSync("ml-dsa-87"), tpm: tpm.device },
  };
}
/** What newMachine() returns. */
type Machine = ReturnType<typeof newMachine>;

/**
 * Asserts the status and returns the body.
 * Called by: the helpers below and nearly every test here.
 */
function ok(res: { status: number; data: unknown }, status = 200): any {
  expectStatus(res, status);
  return res.data;
}

/**
 * Asks for a MakeCredential challenge for the machine's EK and AK.
 * Called by: enroll(), P13-02, P13-03 and P13-09.
 */
const challenge = (m: Machine) =>
  retryRateLimit(() =>
    http("none", "POST", "/api/enroll/challenge", {
      ekChain: m.ekChain.map(b64),
      akPublic: b64(m.tpm.akPublic),
    }),
  );

/**
 * The `attestation` part of an enroll request, answering challenge `c`. Returns the function that
 * enrollRequest() calls with the bytes the request signs.
 * Called by: enroll(), P13-03 and P13-09.
 *
 * @param options.wrongSecret - answer with a secret that is one bit off.
 * @param options.keyPublic - certify this device key instead of the machine's.
 */
const answer =
  (
    m: Machine,
    c: any,
    { wrongSecret = false, keyPublic = m.tpm.keyPublic } = {},
  ) =>
  (signed: Buffer) => {
    const secret = activateCredential(
      m.tpm.ek.privateKey,
      nameOf(m.tpm.akPublic),
      {
        credential: Buffer.from(c.credential, "base64"),
        encryptedSecret: Buffer.from(c.encryptedSecret, "base64"),
      },
    );
    if (wrongSecret) secret[0] ^= 1;
    const attest = certifyInfo(
      nameOf(keyPublic),
      createHash("sha256").update(signed).digest(),
    );
    return {
      challengeId: c.challengeId,
      secret: b64(secret),
      keyPublic: b64(keyPublic),
      certifyInfo: b64(attest),
      signature: b64(tpmSignature(m.tpm.ak.privateKey, attest)),
    };
  };

/**
 * Takes a challenge, answers it and enrolls.
 * Called by: verifiedDevice(), P13-01, P13-03, P13-04, P13-10 and other tests here.
 *
 * @param name - the device name, without its `p13-` prefix.
 * @param extra - more fields for enrollRequest().
 * @param opts - for answer().
 * @returns the reply's body.
 */
async function enroll(
  m: Machine,
  name: string,
  extra: Record<string, unknown> = {},
  opts = {},
) {
  const c = ok(await challenge(m), 200);
  return ok(
    await enrollRequest({
      ...m.keys,
      name: `p13-${name}`,
      attestation: answer(m, c, opts),
      ...extra,
    }),
    200,
  );
}

/**
 * What an administrator sees: waiting requests and devices.
 * Called by: pendingRow() and deviceRow().
 */
const admin = async () =>
  ok(await http("alice", "GET", "/api/admin/devices"), 200);
/**
 * The waiting request with this name (without `p13-`), if there is one.
 * Called by: P13-01, P13-02, P13-03, P13-04, P13-11 and other tests here.
 */
const pendingRow = async (name: string) =>
  (await admin()).pending.find((p: any) => p.name === `p13-${name}`);
/**
 * The device, as the console lists it.
 * Called by: P13-01, P13-04, P13-06, P13-07, P13-10 and other tests here.
 */
const deviceRow = async (id: string) =>
  (await admin()).devices.find((d: any) => d.id === id);
/**
 * An administrator admits a waiting request.
 * Called by: P13-04, P13-11, P13-12, P13-17 and P13-18.
 *
 * @returns the new device's id.
 */
const approve = async (id: string) =>
  ok(
    await http("alice", "POST", `/api/admin/device-enrollments/${id}/approve`),
    200,
  ).deviceId as string;

/**
 * A company machine certificate, in the form enrollRequest() takes.
 * Called by: P13-05, P13-10 and P13-19.
 */
function companyCert(label: string) {
  const name = `${label}-${stamp}.corp.test`;
  machinePki("issue", name);
  return {
    chainPem: [
      readFileSync(join(PKI_OUT, "enroll-test", `${name}.crt`), "utf8"),
    ],
    key: createPrivateKey(
      readFileSync(join(PKI_OUT, "enroll-test", `${name}.key`)),
    ),
  };
}

/**
 * One real /api/attest call by an enrolled machine.
 * Called by: P13-01, P13-05, P13-06, P13-11 and other tests here.
 */
async function attest(m: Machine, deviceId: string) {
  return http(
    "none",
    "POST",
    "/api/attest",
    await deviceSigned(
      deviceId,
      m.keys.mlDsa.privateKey,
      "",
      m.tpm.device.privateKey,
    ),
  );
}

/** What a boot measured, in order. */
type Events = ReturnType<typeof goodBoot>;
/**
 * A boot with Secure Boot off, and otherwise normal.
 * Called by: P13-06, P13-07, P13-13 and P13-15.
 */
const unsafeBoot = () => [secureBootEvent(false), ...goodBoot().slice(1)];

/**
 * A device proof with the TPM quote of a boot that measured `events`, over this very request.
 * Called by: attestQuoted(), reportBoot() and P13-07.
 *
 * @param purpose - what the proof is for; empty means attestation.
 */
async function quoted(
  m: Machine,
  deviceId: string,
  purpose: string,
  events: Events,
) {
  const proof = await deviceSigned(
    deviceId,
    m.keys.mlDsa.privateKey,
    purpose,
    m.tpm.device.privateKey,
  );
  const signed = purpose ? `${proof.nonce}\n${purpose}` : proof.nonce;
  const { pcrs, pcrDigest } = bootQuote(events);
  // The quote's extraData is the hash of what the device keys sign, which binds it to this request.
  const info = quoteInfo(
    pcrs,
    pcrDigest,
    createHash("sha256").update(signed).digest(),
  );
  return {
    ...proof,
    quote: {
      attest: b64(info),
      signature: b64(tpmSignature(m.tpm.ak.privateKey, info)),
    },
  };
}
/**
 * An /api/attest call with the quote of a boot that measured `events`.
 * Called by: P13-10, P13-13 and P13-15.
 */
const attestQuoted = async (m: Machine, id: string, events: Events) =>
  http("none", "POST", "/api/attest", await quoted(m, id, "", events));

/**
 * POST /api/attest/boot, as the device service does. `quotedEvents` differs from the log in the
 * forged case.
 * Called by: P13-06, P13-07, P13-10, P13-13, P13-14 and P13-15.
 */
async function reportBoot(
  m: Machine,
  id: string,
  events: Events,
  quotedEvents = events,
) {
  const log = bootLog(events);
  const purpose = `boot\n${createHash("sha256").update(log).digest("hex")}`;
  return http("none", "POST", "/api/attest/boot", {
    ...(await quoted(m, id, purpose, quotedEvents)),
    log: b64(log),
  });
}

/**
 * A machine whose TPM the server has verified, and which was therefore admitted at once.
 * Called by: P13-03, P13-06, P13-07, P13-13, P13-14 and P13-15.
 */
async function verifiedDevice(name: string) {
  const m = newMachine();
  return { m, id: (await enroll(m, name)).deviceId as string };
}

beforeAll(() => {
  testEkCa(work, caDir);
  machinePki("init");
}, 120_000);
afterAll(() => {
  psql(`delete from device_enrollments where name like 'p13-%'`);
  psql(
    `delete from revocations where target_type = 'device' and target_id in (select id from devices where name like 'p13-%')`,
  );
  psql(`delete from devices where name like 'p13-%'`);
  for (const dir of [work, caDir, ...enrollDirs])
    rmSync(dir, { recursive: true, force: true });
});

describe("P13 TPM key attestation (report mode)", () => {
  it("P13-01 a genuine TPM is admitted at once, with nobody approving", async () => {
    const m = newMachine();
    const reply = await enroll(m, "genuine");
    expect(reply).toMatchObject({ status: "enrolled", attested: true });
    expect(await pendingRow("genuine")).toBeUndefined();
    expect(await deviceRow(reply.deviceId)).toMatchObject({
      hardware: "verified",
      method: "tpm",
      ekMaker: "Test TPM CA",
    });
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'device.enrolled' and detail->>'deviceId' = '${reply.deviceId}' and detail->>'method' = 'tpm'`,
      ),
    ).toBe("1");
    ok(await attest(m, reply.deviceId), 200);
  });

  /**
   * The same TPM with new keys: a re-imaged PC, or someone trying again.
   * Called by: P13-16 and P13-17.
   */
  const rekeyed = (m: Machine): Machine => {
    const tpm = softwareTpm(m.tpm.ek);
    return {
      tpm,
      ekChain: m.ekChain,
      keys: { mlDsa: generateKeyPairSync("ml-dsa-87"), tpm: tpm.device },
    };
  };

  it("P13-16 a re-imaged PC replaces its own old device", async () => {
    const m = newMachine();
    const old = await enroll(m, "reimage");
    const now = await enroll(rekeyed(m), "reimage");
    expect(now.status).toBe("enrolled");
    expect(now.deviceId).not.toBe(old.deviceId);
    expect(await deviceRow(old.deviceId)).toMatchObject({ status: "revoked" });
    expectStatus(await attest(m, old.deviceId), 401);
    // Replaced, not turned away: it can be re-imaged again.
    expect((await enroll(rekeyed(m), "reimage")).status).toBe("enrolled");
  });

  it("P13-17 a TPM an administrator turned away is not admitted by making new keys", async () => {
    // Retired by an administrator.
    const m = newMachine();
    const { deviceId } = await enroll(m, "retired");
    ok(
      await http("alice", "POST", `/api/admin/devices/${deviceId}/retire`, {}),
    );
    const queued = await enroll(rekeyed(m), "retired");
    expect(queued).toMatchObject({
      status: "pending",
      reason: expect.stringMatching(/turned this PC away/),
    });
    // Rejected: still remembered after the 30 days a request is kept.
    const row = await pendingRow("retired");
    ok(
      await http(
        "alice",
        "POST",
        `/api/admin/device-enrollments/${row.id}/reject`,
        {},
      ),
    );
    psql(
      `update device_enrollments set created_at = now() - interval '40 days' where id = '${row.id}'`,
    );
    const third = rekeyed(m);
    expect((await enroll(third, "retired")).status).toBe("pending");
    // Until an administrator lets it back in.
    await approve((await pendingRow("retired")).id);
    expect((await enroll(third, "retired")).status).toBe("enrolled");
    expect((await enroll(rekeyed(m), "retired")).status).toBe("enrolled");
  });

  // Anyone who has a machine's certificate can ask for challenges; that must not spoil its own.
  it("P13-09 other requests for challenges do not push out a machine's own", async () => {
    const m = newMachine();
    const first = ok(await challenge(m), 200);
    for (let i = 0; i < 6; i++) ok(await challenge(m), 200);
    expect(
      ok(
        await enrollRequest({
          ...m.keys,
          name: "p13-crowded",
          attestation: answer(m, first),
        }),
        200,
      ),
    ).toMatchObject({ status: "enrolled", attested: true });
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
    expect(ok(await reportBoot(m, id, goodBoot()))).toEqual({
      recorded: true,
      reasons: [],
    });
    expect(await deviceRow(id)).toMatchObject({ bootProblems: null });
    expect(ok(await reportBoot(m, id, unsafeBoot()))).toEqual({
      recorded: true,
      reasons: ["Secure Boot is off"],
    });
    expect(await deviceRow(id)).toMatchObject({
      bootProblems: "Secure Boot is off",
    });
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'device.boot_rejected' and detail->>'deviceId' = '${id}'`,
      ),
    ).toBe("1");
    ok(await attest(m, id), 200);
  });

  it("P13-07 a log the quote does not match, or a quote for another request, is refused", async () => {
    const { m, id } = await verifiedDevice("boot-forged");
    expectStatus(await reportBoot(m, id, goodBoot(), unsafeBoot()), 400);
    const log = bootLog(goodBoot());
    const stale = await quoted(m, id, "", goodBoot()); // its quote covers another purpose
    const fresh = await deviceSigned(
      id,
      m.keys.mlDsa.privateKey,
      `boot\n${createHash("sha256").update(log).digest("hex")}`,
      m.tpm.device.privateKey,
    );
    expectStatus(
      await http("none", "POST", "/api/attest/boot", {
        ...fresh,
        quote: stale.quote,
        log: b64(log),
      }),
      401,
    );
    expect(await deviceRow(id)).toMatchObject({ bootReportedAt: null });
  });

  it("P13-03 a wrong secret, a reused challenge or another key is not attested", async () => {
    const lateBefore = psql(
      `select count(*) from audit_log where event_type = 'device.attestation_failed' and detail->>'name' = 'p13-late-fail'`,
    );
    const wrong = newMachine();
    await enroll(wrong, "wrong-secret", {}, { wrongSecret: true });

    const other = newMachine();
    const stranger = softwareTpm().keyPublic;
    await enroll(other, "other-key", {}, { keyPublic: stranger });

    const replay = newMachine();
    const c = ok(await challenge(replay), 200);
    ok(
      await enrollRequest({
        ...replay.keys,
        name: "p13-first-use",
        attestation: answer(replay, c),
      }),
      200,
    );
    const again = { ...replay.keys, mlDsa: generateKeyPairSync("ml-dsa-87") };
    ok(
      await enrollRequest({
        ...again,
        name: "p13-replay",
        attestation: answer(replay, c),
      }),
      200,
    );

    for (const name of ["wrong-secret", "other-key", "replay"]) {
      const row = await pendingRow(name);
      expect(row, name).toMatchObject({ hardware: "unverified" });
      expect(row.reason).toMatch(/TPM attestation/);
    }
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'device.attestation_failed' and detail->>'name' = 'p13-wrong-secret'`,
      ),
    ).not.toBe("0"); // earlier runs' rows stay
    // The first failure of a request already waiting is recorded too, once.
    const late = newMachine();
    ok(await enrollRequest({ ...late.keys, name: "p13-late-fail" }), 200);
    for (let i = 0; i < 2; i++)
      await enroll(late, "late-fail", {}, { wrongSecret: true });
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'device.attestation_failed' and detail->>'name' = 'p13-late-fail'`,
      ),
    ).toBe(String(1 + Number(lateBefore)));

    // An enrolled device is named as the server knows it, not as the request calls it.
    const known = await verifiedDevice("known-fail");
    await enroll(known.m, "someone-else", {}, { wrongSecret: true });
    expect(
      psql(
        `select detail->>'name' || ' ' || (detail->>'claimedName') from audit_log where event_type = 'device.attestation_failed' and detail->>'deviceId' = '${known.id}'`,
      ),
    ).toBe("p13-known-fail p13-someone-else");

    // Asking again while waiting adds nothing: this route is unauthenticated.
    const rows = () =>
      psql(
        `select count(*) from audit_log where event_type = 'device.attestation_failed' and detail->>'name' = 'p13-wrong-secret'`,
      );
    const before = rows();
    ok(
      await enrollRequest({
        ...wrong.keys,
        name: "p13-wrong-secret",
        attestation: answer(wrong, ok(await challenge(wrong), 200), {
          wrongSecret: true,
        }),
      }),
      200,
    );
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
    const reply = ok(
      await enrollRequest({
        ...m.keys,
        name: "p13-cert",
        machine: companyCert("report"),
      }),
      200,
    );
    expect(reply.status).toBe("enrolled");
    ok(await attest(m, reply.deviceId), 200);
  });

  it("P13-19 a company certificate does not admit a PC without a TPM", async () => {
    const k = {
      mlDsa: generateKeyPairSync("ml-dsa-87"),
      tpm: null,
      noTpm: "none",
      name: "p13-cert-notpm",
    };
    const reply = ok(
      await enrollRequest({ ...k, machine: companyCert("notpm") }),
      200,
    );
    expect(reply).toMatchObject({
      status: "pending",
      reason: expect.stringMatching(/no TPM 2\.0/),
    });
  });
});

// Only the suite's own stack may be restarted with another setting.
describe.skipIf(CONTAINERS.nuxtMtls !== TEST_CONTAINERS.nuxtMtls)(
  "P13 TPM key attestation (require mode)",
  () => {
    beforeAll(
      () =>
        restartApp({ DEVICE_ATTESTATION: "require", DEVICE_REQUIRE_TPM: "1" }),
      600_000,
    );
    afterAll(() => restartApp(), 600_000);

    it("P13-10 a company certificate alone no longer admits", async () => {
      const m = newMachine();
      const cert = companyCert("require");
      const queued = ok(
        await enrollRequest({ ...m.keys, name: "p13-req-cert", machine: cert }),
        200,
      );
      expect(queued.status).toBe("pending");
      expect(queued.reason).toMatch(/TPM/);
      const admitted = await enroll(m, "req-cert", { machine: cert });
      expect(admitted).toMatchObject({ status: "enrolled", attested: true });
      expect(await deviceRow(admitted.deviceId)).toMatchObject({
        hardware: "verified",
        method: "machine_cert",
      });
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

    it("P13-18 a PC without a TPM works once an administrator allows it, even with DEVICE_REQUIRE_TPM=1", async () => {
      const m = newMachine();
      const k = {
        mlDsa: m.keys.mlDsa,
        tpm: null,
        noTpm: "none",
        name: "p13-req-notpm",
      };
      ok(await enrollRequest(k), 200);
      const id = await approve((await pendingRow("req-notpm")).id);
      /** An attestation signed by the ML-DSA key alone. */
      const attestWithoutTpm = async () =>
        http(
          "none",
          "POST",
          "/api/attest",
          await deviceSigned(id, m.keys.mlDsa.privateKey, ""),
        );
      ok(await attestWithoutTpm(), 200);
      psql(`update devices set hardware = 'verified' where id = '${id}'`); // not exempt: the setting refuses it
      expectStatus(await attestWithoutTpm(), 401, "no TPM key");
    });

    it("P13-12 an unverified device is refused until an administrator allows it", async () => {
      const m = newMachine();
      ok(await enrollRequest({ ...m.keys, name: "p13-req-old" }), 200);
      const id = await approve((await pendingRow("req-old")).id);
      psql(`update devices set hardware = 'unverified' where id = '${id}'`);
      expectStatus(await attest(m, id), 401);
      expectStatus(
        await http("bob", "POST", `/api/admin/devices/${id}/exempt`),
        403,
      );
      ok(await http("alice", "POST", `/api/admin/devices/${id}/exempt`), 200);
      ok(await attest(m, id), 200);
      expect(
        psql(
          `select count(*) from audit_log where event_type = 'device.hardware_exempted' and detail->>'deviceId' = '${id}'`,
        ),
      ).toBe("2"); // on approval, then by the button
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
      const proof = await deviceSigned(
        id,
        m.keys.mlDsa.privateKey,
        "",
        m.tpm.device.privateKey,
      );
      const info = quoteInfo(
        [16, 23],
        bootQuote(goodBoot()).pcrDigest,
        createHash("sha256").update(proof.nonce).digest(),
      );
      const quote = {
        attest: b64(info),
        signature: b64(tpmSignature(m.tpm.ak.privateKey, info)),
      };
      const refused = await http("none", "POST", "/api/attest", {
        ...proof,
        quote,
      });
      expectStatus(refused, 401);
      expect(JSON.stringify(refused.data)).toContain(
        "does not cover the boot PCRs",
      );
    });

    it("P13-15 an administrator can let in a machine whose boot is rejected, and only then", async () => {
      const { m, id } = await verifiedDevice("req-override");
      /** The administrator lets this device attest whatever its boot settings are. */
      const exempt = () =>
        http("alice", "POST", `/api/admin/devices/${id}/exempt`);
      ok(await reportBoot(m, id, goodBoot()));
      expectStatus(await exempt(), 409); // nothing to override
      ok(await reportBoot(m, id, unsafeBoot()));
      expectStatus(await attestQuoted(m, id, unsafeBoot()), 401);
      ok(await exempt());
      ok(await attestQuoted(m, id, unsafeBoot()), 200);
      expect(await deviceRow(id)).toMatchObject({
        hardware: "exempt",
        bootProblems: "Secure Boot is off",
      });
    });
  },
);
