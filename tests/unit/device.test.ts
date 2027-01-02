/**
 * @module tests/unit/device.test
 * The managed PC's side of the server, against a real schema (unit/pg.ts) and a software TPM
 * (lib/tpm.mjs): nonces, device authentication, Tier E tokens, enrollment, TPM attestation and the
 * company machine certificate. Integration coverage: tests/api/p10-*.test.ts and p13-*.test.ts.
 */
import { execFileSync } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign,
  type KeyObject,
} from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "../../server/node_modules/drizzle-orm/index.js";
import {
  activateCredential,
  CA_EXT,
  certifyInfo,
  issueCert,
  nameOf,
  quoteInfo,
  softwareTpm,
  testEkCa,
  tpmSignature,
} from "../lib/tpm.mjs";
import { db, inHours, makeUser, schema } from "./pg.ts";

const signing = generateKeyPairSync("ml-dsa-87");
vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));
vi.mock("../../server/server/utils/events.ts", () => ({ publish: vi.fn() }));
vi.mock("../../server/server/utils/license-signer", () => ({
  licenseVerifyKey: () => signing.publicKey,
  signWithLicenseKey: async (data: Buffer) =>
    sign(null, data, signing.privateKey),
}));

const nonces = await import("../../server/server/utils/attestation-nonces.ts");
const auth = await import("../../server/server/utils/device-auth.ts");
const tierE = await import("../../server/server/utils/tier-e.ts");
const enrollment = await import("../../server/server/utils/enrollment.ts");
const attestation = await import("../../server/server/utils/attestation.ts");
const machine = await import("../../server/server/utils/machine-cert.ts");
const { keyFingerprint } =
  await import("../../server/server/utils/device-keys.ts");

const work = mkdtempSync(join(tmpdir(), "rudrm-device-unit-"));
const ekDir = join(work, "ek-ca");
const companyDir = join(work, "company-ca");
const b64 = (data: Buffer) => data.toString("base64");
const spki = (key: KeyObject) =>
  b64(key.export({ type: "spki", format: "der" }) as Buffer);
const der = (name: string) =>
  execFileSync("openssl", [
    "x509",
    "-in",
    join(work, `${name}.crt`),
    "-outform",
    "DER",
  ]);
const EC = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-384"];
const MACHINE_EXT = (dns: string) =>
  `basicConstraints=critical,CA:FALSE\nextendedKeyUsage=clientAuth\n${dns}`;

beforeAll(() => {
  testEkCa(work, ekDir);
  issueCert(work, "Company CA", undefined, `${CA_EXT},cRLSign`);
  issueCert(
    work,
    "pc",
    "Company CA",
    MACHINE_EXT("subjectAltName=DNS:PC1.corp.test"),
    EC,
  );
  issueCert(
    work,
    "nameless",
    "Company CA",
    MACHINE_EXT("subjectAltName=email:pc@corp.test"),
    EC,
  );
  issueCert(
    work,
    "gone",
    "Company CA",
    MACHINE_EXT("subjectAltName=DNS:gone.corp.test"),
    EC,
  );
  issueCert(work, "other-root", undefined, CA_EXT);
  issueCert(
    work,
    "foreign",
    "other-root",
    MACHINE_EXT("subjectAltName=DNS:pc.other.test"),
    EC,
  );
  // The company CA's revocation list, with "gone" on it.
  mkdirSync(companyDir, { recursive: true });
  writeFileSync(join(work, "index.txt"), "");
  // OpenSSL reads a backslash in a config file as an escape, so a Windows path needs forward slashes.
  writeFileSync(
    join(work, "ca.cnf"),
    `[ca]\ndefault_ca=c\n[c]\ndatabase=${join(work, "index.txt").replaceAll("\\", "/")}\ndefault_md=sha256\ndefault_crl_days=2\n`,
  );
  const ca = [
    "ca",
    "-config",
    join(work, "ca.cnf"),
    "-cert",
    join(work, "Company CA.crt"),
    "-keyfile",
    join(work, "Company CA.key"),
  ];
  execFileSync("openssl", [...ca, "-revoke", join(work, "gone.crt")], {
    stdio: "pipe",
  });
  execFileSync(
    "openssl",
    [...ca, "-gencrl", "-out", join(companyDir, "company.crl")],
    { stdio: "pipe" },
  );
  writeFileSync(
    join(companyDir, "company.crt"),
    readFileSync(join(work, "Company CA.crt")),
  );
  process.env.DEVICE_EK_CA_DIR = ekDir;
});
afterAll(() => rmSync(work, { recursive: true, force: true }));
afterEach(() => {
  delete process.env.DEVICE_ATTESTATION;
  delete process.env.DEVICE_ENROLL_CA_DIR;
  delete process.env.DEVICE_REQUIRE_TPM;
});

/** One PC's keys. `ek` gives a second PC the same TPM. */
function newPc(ek?: ReturnType<typeof softwareTpm>["ek"]) {
  const tpm = softwareTpm(ek);
  const mlDsa = generateKeyPairSync("ml-dsa-87");
  const mlDsaSpki = spki(mlDsa.publicKey);
  return {
    tpm,
    mlDsa,
    mlDsaSpki,
    tpmSpki: spki(tpm.device.publicKey),
    fingerprint: keyFingerprint(mlDsaSpki),
  };
}
type Pc = ReturnType<typeof newPc>;

const tpmSign = (pc: Pc, data: Buffer) =>
  b64(
    sign("sha256", data, {
      key: pc.tpm.device.privateKey,
      dsaEncoding: "ieee-p1363",
    }),
  );
const ekChain = (pc: Pc) => {
  writeFileSync(
    join(work, "ek.pub"),
    pc.tpm.ek.publicKey.export({ type: "spki", format: "pem" }),
  );
  // The maker certifies this TPM's endorsement key: a certificate for a given public key.
  writeFileSync(
    join(work, "ek-ext.cnf"),
    "[e]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,keyEncipherment\nextendedKeyUsage=2.23.133.8.1\n",
  );
  const cert = execFileSync("openssl", [
    "x509",
    "-new",
    "-days",
    "2",
    "-subj",
    "/CN=ek",
    "-force_pubkey",
    join(work, "ek.pub"),
    "-CA",
    join(work, "Test TPM CA.crt"),
    "-CAkey",
    join(work, "Test TPM CA.key"),
    "-extfile",
    join(work, "ek-ext.cnf"),
    "-extensions",
    "e",
    "-outform",
    "DER",
  ]);
  return [b64(cert)];
};

/** The `attestation` part of an enrollment: takes a challenge and answers it with the TPM. */
async function attest(pc: Pc, { wrongSecret = false } = {}) {
  const challenge = (await attestation.createChallenge({
    ekChain: ekChain(pc),
    akPublic: b64(pc.tpm.akPublic),
  })) as {
    challengeId: string;
    credential: string;
    encryptedSecret: string;
    reason?: string;
  };
  expect(challenge.reason).toBeUndefined();
  const secret = activateCredential(
    pc.tpm.ek.privateKey,
    nameOf(pc.tpm.akPublic),
    {
      credential: Buffer.from(challenge.credential, "base64"),
      encryptedSecret: Buffer.from(challenge.encryptedSecret, "base64"),
    },
  );
  if (wrongSecret) secret[0] ^= 1;
  return (signed: Buffer) => {
    const info = certifyInfo(
      nameOf(pc.tpm.keyPublic),
      createHash("sha256").update(signed).digest(),
    );
    return {
      challengeId: challenge.challengeId,
      secret: b64(secret),
      keyPublic: b64(pc.tpm.keyPublic),
      certifyInfo: b64(info),
      signature: b64(tpmSignature(pc.tpm.ak.privateKey, info)),
    };
  };
}

interface EnrollOptions {
  name?: string;
  withTpm?: boolean;
  machineCert?: string;
  answer?: Awaited<ReturnType<typeof attest>>;
}

/** A whole, correctly signed enrollment request. */
async function request(
  pc: Pc,
  { name = "pc", withTpm = true, machineCert, answer }: EnrollOptions = {},
) {
  const nonce = await nonces.issueNonce(pc.fingerprint, "enroll");
  const body = {
    mlDsaSpki: pc.mlDsaSpki,
    name,
    nonce,
    ...(withTpm ? { tpmSpki: pc.tpmSpki } : { noTpm: "none" as const }),
  };
  const leaf = machineCert ? der(machineCert) : undefined;
  const purpose = enrollment.enrollPurpose(
    body,
    leaf ? createHash("sha256").update(leaf).digest("hex") : "",
  );
  const signed = auth.deviceSigningInput(nonce, purpose);
  return {
    ...body,
    signature: b64(sign(null, signed, pc.mlDsa.privateKey)),
    ...(withTpm ? { tpmSignature: tpmSign(pc, signed) } : {}),
    ...(leaf
      ? {
          machine: {
            chain: [b64(leaf)],
            signature: b64(
              sign(
                "sha384",
                signed,
                readFileSync(join(work, `${machineCert}.key`)),
              ),
            ),
          },
        }
      : {}),
    ...(answer ? { attestation: answer(signed) } : {}),
  };
}
const enroll = async (pc: Pc, options?: EnrollOptions) =>
  enrollment.handleEnroll(await request(pc, options));
const deviceRow = async (id: string) =>
  (await db.select().from(schema.devices).where(eq(schema.devices.id, id)))[0]!;
const refused = (statusCode: number, statusMessage: RegExp) =>
  expect.objectContaining({
    statusCode,
    statusMessage: expect.stringMatching(statusMessage),
  });

/** An enrolled device with these fields, and its keys. */
async function device(
  fields: Partial<typeof schema.devices.$inferInsert> = {},
) {
  const pc = newPc();
  const [row] = await db
    .insert(schema.devices)
    .values({
      name: "d",
      mldsaSpkiDer: pc.mlDsaSpki,
      keyFingerprint: pc.fingerprint,
      tpmPublicKeySpkiDer: pc.tpmSpki,
      hardware: "verified",
      akPublic: b64(pc.tpm.akPublic),
      ...fields,
    })
    .returning();
  return { pc, row: row! };
}

/** What that device sends to prove itself for `purpose`. */
async function proof(
  { pc, row }: Awaited<ReturnType<typeof device>>,
  purpose: string,
) {
  const nonce = await nonces.issueNonce(row.id);
  const signed = auth.deviceSigningInput(nonce, purpose);
  return {
    deviceId: row.id,
    nonce,
    signature: b64(sign(null, signed, pc.mlDsa.privateKey)),
    tpmSignature: tpmSign(pc, signed),
  };
}

describe("nonces", () => {
  it("is single use, and only for the device it was issued to", async () => {
    const nonce = await nonces.issueNonce("a");
    expect(await nonces.consumeNonce(nonce, "a")).toBe(true);
    expect(await nonces.consumeNonce(nonce, "a")).toBe(false);
    const other = await nonces.issueNonce("a");
    expect(await nonces.consumeNonce(other, "b")).toBe(false);
    expect(await nonces.consumeNonce(other, "a")).toBe(false);
  });

  it("expires, and keeps only a few per device", async () => {
    const old = await nonces.issueNonce("c");
    await db
      .update(schema.deviceNonces)
      .set({ expiresAt: inHours(-1) })
      .where(eq(schema.deviceNonces.nonce, old));
    expect(await nonces.consumeNonce(old, "c")).toBe(false);
    const issued = [];
    for (let i = 0; i <= nonces.MAX_PER_DEVICE; i++)
      issued.push(await nonces.issueNonce("d"));
    expect(await nonces.consumeNonce(issued[0]!, "d")).toBe(false);
    expect(await nonces.consumeNonce(issued.at(-1)!, "d")).toBe(true);
  });
});

describe("authenticateDevice", () => {
  beforeAll(() => {
    process.env.DEVICE_ATTESTATION = "report";
  });
  const run = async (
    fields: Parameters<typeof device>[0] = {},
    change: object = {},
    signedFor = "p",
    asked = "p",
  ) => {
    process.env.DEVICE_ATTESTATION ??= "report";
    const d = await device(fields);
    return auth.authenticateDevice(
      { ...(await proof(d, signedFor)), ...change },
      asked,
    );
  };

  it("accepts both signatures over a fresh nonce", async () => {
    expect(await run()).toMatchObject({ keyStorage: "tpm" });
  });

  it("refuses a proof made for another action, and a replay", async () => {
    await expect(
      run({}, {}, "clip-redeem\n1", "tier-e-lease\n2"),
    ).rejects.toEqual(refused(401, /does not verify/));
    process.env.DEVICE_ATTESTATION = "report";
    const d = await device();
    const sent = await proof(d, "p");
    await auth.authenticateDevice(sent, "p");
    await expect(auth.authenticateDevice(sent, "p")).rejects.toEqual(
      refused(401, /nonce/),
    );
  });

  it.each([
    ["a retired device", { status: "revoked" as const }, {}, 401, /not active/],
    [
      "a machine-certificate device not re-verified in time",
      { method: "machine_cert" as const, verifiedAt: new Date(0) },
      {},
      401,
      /machine certificate again/,
    ],
    [
      "no TPM signature",
      {},
      { tpmSignature: undefined },
      401,
      /TPM signature required/,
    ],
    [
      "a wrong TPM signature",
      {},
      { tpmSignature: Buffer.alloc(64).toString("base64") },
      401,
      /TPM signature does not verify/,
    ],
    [
      "a device without a TPM key",
      { tpmPublicKeySpkiDer: null },
      {},
      401,
      /no TPM key/,
    ],
  ])("refuses %s", async (_what, fields, change, status, message) => {
    await expect(run(fields, change)).rejects.toEqual(refused(status, message));
  });

  it("lets a device without a TPM through only when it was approved without one", async () => {
    expect(
      await run({ tpmPublicKeySpkiDer: null, hardware: "exempt" }),
    ).toMatchObject({ keyStorage: "software" });
  });

  it("refuses an unverified TPM, an unknown device and an incomplete proof", async () => {
    process.env.DEVICE_ATTESTATION = "require";
    const d = await device({ hardware: "unverified" });
    await expect(
      auth.authenticateDevice(await proof(d, "p"), "p"),
    ).rejects.toEqual(refused(401, /not been verified/));
    await expect(
      auth.authenticateDevice(
        { deviceId: randomUUID(), nonce: "n", signature: "s" },
        "p",
      ),
    ).rejects.toEqual(refused(404, /not enrolled/));
    await expect(
      auth.authenticateDevice({ deviceId: d.row.id }, "p"),
    ).rejects.toEqual(refused(400, /required/));
  });

  describe("under DEVICE_ATTESTATION=require, a verified device's quote", () => {
    const pcrs = [0, 2, 4, 7, 11, 12, 13, 14];
    const bootDigest = createHash("sha256").update("boot").digest();
    async function quoted(
      fields: object,
      { covered = pcrs, digest = bootDigest, over = "p" } = {},
    ) {
      process.env.DEVICE_ATTESTATION = "require";
      const d = await device({
        bootPcrDigest: bootDigest.toString("hex"),
        ...fields,
      });
      const sent = await proof(d, "p");
      const attest = quoteInfo(
        covered,
        digest,
        createHash("sha256")
          .update(auth.deviceSigningInput(sent.nonce, over))
          .digest(),
      );
      return auth.authenticateDevice(
        {
          ...sent,
          quote: {
            attest: b64(attest),
            signature: b64(tpmSignature(d.pc.tpm.ak.privateKey, attest)),
          },
        },
        "p",
      );
    }

    it("accepts the boot it reported", async () => {
      await expect(quoted({})).resolves.toBeDefined();
    });
    it.each([
      ["other PCRs", { covered: [0, 7] }, {}, /boot PCRs/],
      ["another boot", { digest: Buffer.alloc(32) }, {}, /current boot/],
      ["another request", { over: "q" }, {}, /TPM quote/],
      [
        "a rejected boot",
        {},
        { bootProblems: "test signing is on" },
        /boot was rejected/,
      ],
    ])("refuses %s", async (_what, quote, fields, message) => {
      await expect(quoted(fields, quote)).rejects.toEqual(
        refused(401, message),
      );
    });
    it("is required", async () => {
      process.env.DEVICE_ATTESTATION = "require";
      const d = await device();
      await expect(
        auth.authenticateDevice(await proof(d, "p"), "p"),
      ).rejects.toEqual(refused(401, /quote .* is required/));
    });
  });
});

describe("Tier E tokens", () => {
  it("is good for its device, while that device and key stay enrolled", async () => {
    const { row } = await device();
    const { token, expiresAt } = await tierE.issueAttestationToken({
      device: row,
      fingerprint: row.keyFingerprint!,
      keyStorage: "tpm",
    });
    expect(expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
      tierE.ATTESTATION_TTL_SECONDS * 1000,
    );
    expect((await tierE.requireDeviceAttestation(token, row.id)).deviceId).toBe(
      row.id,
    );
    await expect(
      tierE.requireDeviceAttestation(token, randomUUID()),
    ).rejects.toEqual(refused(403, /different device/));
    await db
      .update(schema.devices)
      .set({ keyFingerprint: randomUUID() })
      .where(eq(schema.devices.id, row.id));
    await expect(tierE.requireDeviceAttestation(token)).rejects.toEqual(
      refused(403, /no longer enrolled/),
    );
    await db
      .update(schema.devices)
      .set({ status: "revoked" })
      .where(eq(schema.devices.id, row.id));
    await expect(tierE.requireDeviceAttestation(token)).rejects.toEqual(
      refused(403, /not active/),
    );
  });

  it("refuses no token, a forged one and an expired one", async () => {
    const { row } = await device();
    const old = await tierE.issueAttestationToken(
      { device: row, fingerprint: row.keyFingerprint!, keyStorage: "tpm" },
      new Date(0),
    );
    await expect(tierE.requireDeviceAttestation(undefined)).rejects.toEqual(
      refused(403, /managed device/),
    );
    await expect(tierE.requireDeviceAttestation("a.b.c")).rejects.toEqual(
      refused(403, /not valid/),
    );
    await expect(tierE.requireDeviceAttestation(old.token)).rejects.toEqual(
      refused(403, /expired/),
    );
  });
});

describe("TPM attestation", () => {
  it("reads the mode, anything unknown meaning require", () => {
    for (const [value, mode] of [
      ["off", "off"],
      [" Report ", "report"],
      ["require", "require"],
      ["yes", "require"],
    ]) {
      process.env.DEVICE_ATTESTATION = value;
      expect(attestation.attestationMode()).toBe(mode);
    }
    expect(attestation.hardwareAllowed("unverified")).toBe(false);
  });

  it("uses a challenge once, and only with the secret the TPM recovered", async () => {
    const pc = newPc();
    const signed = Buffer.from("request");
    const answer = await attest(pc);
    expect(
      attestation.checkAttestation(answer(signed), signed, pc.tpmSpki),
    ).toMatchObject({ ok: true });
    expect(
      attestation.checkAttestation(answer(signed), signed, pc.tpmSpki),
    ).toEqual({ ok: false, reason: expect.stringMatching(/reused challenge/) });
    const wrong = await attest(pc, { wrongSecret: true });
    expect(
      attestation.checkAttestation(wrong(signed), signed, pc.tpmSpki),
    ).toEqual({ ok: false, reason: expect.stringMatching(/did not recover/) });
    const another = await attest(pc);
    expect(
      attestation.checkAttestation(another(signed), signed, newPc().tpmSpki),
    ).toEqual({
      ok: false,
      reason: expect.stringMatching(/not the device's TPM key/),
    });
    expect(
      attestation.checkAttestation({} as never, signed, pc.tpmSpki),
    ).toEqual({ ok: false, reason: expect.stringMatching(/incomplete/) });
  });

  it("gives no challenge when attestation is off or the key is unusable", async () => {
    const pc = newPc();
    await expect(
      attestation.createChallenge({ ekChain: [], akPublic: "x" }),
    ).rejects.toEqual(refused(400, /required/));
    expect(
      await attestation.createChallenge({
        ekChain: ekChain(pc),
        akPublic: "eA==",
      }),
    ).toEqual({ reason: expect.stringMatching(/attestation key/) });
    process.env.DEVICE_ATTESTATION = "off";
    expect(await attestation.createChallenge(undefined)).toEqual({
      reason: "TPM attestation is off",
    });
  });
});

describe("machine certificate", () => {
  const signed = Buffer.from("request");
  const check = (name: string, over = signed) =>
    machine.checkMachineCert(
      [der(name)],
      signed,
      sign("sha384", over, readFileSync(join(work, `${name}.key`))),
    );

  it("gives the certificate's DNS name", async () => {
    process.env.DEVICE_ENROLL_CA_DIR = companyDir;
    expect(await machine.companyCertsConfigured()).toBe(true);
    expect(await check("pc")).toEqual({ ok: true, identity: "pc1.corp.test" });
  });

  it.each([
    ["a revoked one", "gone", /revoked/],
    ["another CA's", "foreign", /unknown issuer/],
    ["one without a DNS name", "nameless", /no usable DNS name/],
  ])("refuses %s", async (_what, name, message) => {
    process.env.DEVICE_ENROLL_CA_DIR = companyDir;
    expect(await check(name)).toEqual({
      ok: false,
      reason: expect.stringMatching(message),
    });
  });

  it("flags a signature that isn't the certificate key's", async () => {
    process.env.DEVICE_ENROLL_CA_DIR = companyDir;
    expect(await check("pc", Buffer.from("other"))).toMatchObject({
      ok: false,
      badSignature: true,
    });
  });

  it("refuses everything when no CA is configured", async () => {
    expect(await machine.companyCertsConfigured()).toBe(false);
    expect(await check("pc")).toEqual({
      ok: false,
      reason: expect.stringMatching(/no company CA/),
    });
  });
});

describe("enrollment", () => {
  const pending = (fingerprint: string) =>
    db
      .select()
      .from(schema.deviceEnrollments)
      .where(eq(schema.deviceEnrollments.keyFingerprint, fingerprint));

  it("admits a PC with a verified TPM at once, and answers the same key again", async () => {
    const pc = newPc();
    const first = await enroll(pc, { answer: await attest(pc) });
    expect(first).toMatchObject({ status: "enrolled", attested: true });
    const id = (first as { deviceId: string }).deviceId;
    expect(await deviceRow(id)).toMatchObject({
      method: "tpm",
      hardware: "verified",
    });
    expect(await enroll(pc)).toEqual({ status: "enrolled", deviceId: id });
    expect(await enroll(pc, { answer: await attest(pc) })).toEqual({
      status: "enrolled",
      deviceId: id,
      attested: true,
    });
  });

  it("retires the old key when the same TPM enrolls a new one", async () => {
    const first = newPc();
    const again = newPc(first.tpm.ek);
    const old = (await enroll(first, { answer: await attest(first) })) as {
      deviceId: string;
    };
    const now = (await enroll(again, { answer: await attest(again) })) as {
      deviceId: string;
    };
    expect(now.deviceId).not.toBe(old.deviceId);
    expect((await deviceRow(old.deviceId)).status).toBe("revoked");
    expect(await enroll(first)).toEqual({ status: "rejected" });
  });

  it("keeps a TPM an administrator retired out, even with new keys", async () => {
    const admin = await makeUser({ isAdmin: true });
    const pc = newPc();
    const { deviceId } = (await enroll(pc, { answer: await attest(pc) })) as {
      deviceId: string;
    };
    await db
      .update(schema.devices)
      .set({ status: "revoked" })
      .where(eq(schema.devices.id, deviceId));
    await db.insert(schema.revocations).values({
      targetType: "device",
      targetId: deviceId,
      revokedBy: admin.id,
    });
    const back = newPc(pc.tpm.ek);
    expect(await enroll(back, { answer: await attest(back) })).toMatchObject({
      status: "pending",
      reason: expect.stringMatching(/turned this PC away/),
    });
  });

  it("queues a PC without a TPM once, and reports a rejection", async () => {
    const pc = newPc();
    const first = await enroll(pc, { withTpm: false });
    expect(first).toEqual({
      status: "pending",
      code: enrollment.shortCode(pc.fingerprint),
      reason: expect.stringMatching(/no TPM 2\.0/),
    });
    expect(await enroll(pc, { withTpm: false })).toEqual(first);
    expect(await pending(pc.fingerprint)).toHaveLength(1);
    await db
      .update(schema.deviceEnrollments)
      .set({ status: "rejected" })
      .where(eq(schema.deviceEnrollments.keyFingerprint, pc.fingerprint));
    expect(await enroll(pc, { withTpm: false })).toEqual({
      status: "rejected",
    });
  });

  it("queues a PC whose TPM didn't answer the challenge, and records why", async () => {
    const pc = newPc();
    expect(
      await enroll(pc, { answer: await attest(pc, { wrongSecret: true }) }),
    ).toMatchObject({
      status: "pending",
      reason: expect.stringMatching(/did not recover/),
    });
    expect(await pending(pc.fingerprint)).toMatchObject([
      { attestationFailed: true, hardware: "unverified" },
    ]);
  });

  it("admits a PC on its company machine certificate, and re-verifies it", async () => {
    process.env.DEVICE_ENROLL_CA_DIR = companyDir;
    process.env.DEVICE_ATTESTATION = "report";
    const pc = newPc();
    const { deviceId } = (await enroll(pc, { machineCert: "pc" })) as {
      deviceId: string;
    };
    expect(await deviceRow(deviceId)).toMatchObject({
      method: "machine_cert",
      machineIdentity: "pc1.corp.test",
    });
    expect(await enroll(pc, { machineCert: "pc" })).toEqual({
      status: "enrolled",
      deviceId,
      verified: true,
    });
    expect(await enroll(pc)).toEqual({
      status: "enrolled",
      deviceId,
      verified: false,
    });
  });

  it("queues a PC whose machine certificate is refused", async () => {
    process.env.DEVICE_ENROLL_CA_DIR = companyDir;
    const pc = newPc();
    expect(
      await enroll(pc, { withTpm: false, machineCert: "gone" }),
    ).toMatchObject({
      status: "pending",
      reason: expect.stringMatching(/revoked/),
    });
  });

  it("stops at the queue cap", async () => {
    await db.insert(schema.deviceEnrollments).values(
      Array.from({ length: enrollment.QUEUE_CAP }, (_, i) => ({
        name: "q",
        mldsaSpkiDer: "x",
        keyFingerprint: `cap-${i}`,
      })),
    );
    await expect(enroll(newPc(), { withTpm: false })).rejects.toEqual(
      refused(429, /queue is full/),
    );
    await db.delete(schema.deviceEnrollments);
  });

  it.each([
    ["no body", undefined, 400, /JSON body/],
    ["a key that isn't ML-DSA-87", { mlDsaSpki: "AAAA" }, 400, /ML-DSA-87/],
    ["no TPM key and no reason", { tpmSpki: undefined }, 400, /noTpm/],
    ["a TPM key that isn't P-256", { tpmSpki: "AAAA" }, 400, /P-256/],
    ["a bad name", { name: "a b" }, 400, /name must be/],
    ["no signature", { signature: 1 }, 400, /required/],
    [
      "six machine certificates",
      { machine: { chain: ["a", "a", "a", "a", "a", "a"], signature: "s" } },
      400,
      /1-5/,
    ],
    ["a nonce it didn't issue", { nonce: "made-up" }, 401, /nonce/],
    ["a name changed after signing", { name: "other" }, 401, /does not verify/],
    [
      "no TPM signature",
      { tpmSignature: undefined },
      401,
      /TPM signature required/,
    ],
    [
      "a wrong TPM signature",
      { tpmSignature: Buffer.alloc(64).toString("base64") },
      401,
      /TPM signature does not verify/,
    ],
  ])("refuses %s", async (_what, change, status, message) => {
    const body =
      change === undefined
        ? undefined
        : { ...(await request(newPc())), ...change };
    await expect(enrollment.handleEnroll(body as never)).rejects.toEqual(
      refused(status, message),
    );
  });
});
