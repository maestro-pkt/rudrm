/**
 * @module tests/unit/lease.test
 * server/utils/lease-core.ts (the only way keys are released), live-lease.ts and revoke.ts against a
 * real schema (unit/pg.ts), with real ML-KEM. The KMS and the SSE push are stubbed. Integration
 * coverage: tests/api/p3-*.test.ts, p9-rights-off.test.ts.
 */
import {
  createDecipheriv,
  createPrivateKey,
  decapsulate,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "../../server/node_modules/drizzle-orm/index.js";
import {
  address,
  db,
  inHours,
  makeContent,
  makeLicense,
  makeUser,
  schema,
  share,
} from "./pg.ts";

const publish = vi.fn();
/** Run once from inside the KMS stub: the window between the checks and the keys leaving. */
let duringUnwrap: (() => Promise<unknown>) | undefined;
const authenticateDevice = vi.fn();
vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));
vi.mock("../../server/server/utils/events.ts", () => ({ publish }));
/** The stub KMS "wraps" a key by writing it in base64. */
vi.mock("../../server/server/utils/kms.ts", () => ({
  unwrapKey: async (wrapped: string) => {
    const change = duringUnwrap;
    duringUnwrap = undefined;
    await change?.();
    return Buffer.from(wrapped, "base64");
  },
  wrapKey: async (key: Buffer) => key.toString("base64"),
}));
vi.mock("../../server/server/utils/device-auth.ts", () => ({
  authenticateDevice,
  tierELeasePurpose: () => "purpose",
}));

const { issueLease, validateLeaseFields } =
  await import("../../server/server/utils/lease-core.ts");
const { requireLiveLease } =
  await import("../../server/server/utils/live-lease.ts");
const revoke = await import("../../server/server/utils/revoke.ts");
const { deriveLeaseWrapKey } = await import("../../server/server/utils/pqc.ts");

const kem = generateKeyPairSync("ml-kem-1024");
const clientKemPub = kem.publicKey.export({ format: "jwk" }) as {
  kty: string;
  alg: string;
  pub: string;
};
const FINGERPRINT = "F".repeat(64);

beforeEach(() => {
  publish.mockClear();
  duringUnwrap = undefined;
  authenticateDevice.mockReset();
});

/** An item of `count` segments, its creator, an addressed reader and the reader's license. */
async function setup({
  count = 3,
  item = {},
  rights = {},
  license = {},
}: {
  count?: number;
  item?: object;
  rights?: object;
  license?: object;
} = {}) {
  const [creator, reader] = await Promise.all([makeUser(), makeUser()]);
  const content = await makeContent(creator.id, item, rights);
  const deks = Array.from({ length: count }, () => randomBytes(32));
  const segments = await db
    .insert(schema.segments)
    .values(
      deks.map((dek, i) => ({
        contentId: content.id,
        segmentIndex: i,
        kind: "text_paragraph" as const,
        objectKey: `k${i}`,
        wrappedDek: dek.toString("base64"),
        sizeBytes: 1,
      })),
    )
    .returning();
  await address(content.id, reader.id, creator.id, {
    allowedTiers: content.allowedTiers,
  });
  const held = await makeLicense(content.id, reader.id, license);
  const caller = {
    userId: reader.id,
    fingerprint: FINGERPRINT,
    channel: "browser" as const,
  };
  const request = {
    licenseId: held.id,
    clientKemPub,
    segmentIds: segments.map((s) => s.id),
  };
  return {
    creator,
    reader,
    content,
    segments,
    deks,
    license: held,
    caller,
    request,
  };
}

const refused = (statusCode: number, statusMessage: RegExp) =>
  expect.objectContaining({
    statusCode,
    statusMessage: expect.stringMatching(statusMessage),
  });

/** What the client does with a lease: derives the wrap key and opens one wrapped segment key. */
function openKey(
  lease: { leaseId: string; kemCiphertext: string },
  wrappedKey: string,
): Buffer {
  const shared = decapsulate(
    createPrivateKey(kem.privateKey.export({ type: "pkcs8", format: "pem" })),
    Buffer.from(lease.kemCiphertext, "base64"),
  );
  const key = deriveLeaseWrapKey(shared, Buffer.from(lease.leaseId, "utf8"));
  const blob = Buffer.from(wrappedKey, "base64");
  const gcm = createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
  gcm.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([gcm.update(blob.subarray(28)), gcm.final()]);
}

describe("issueLease", () => {
  it("delivers each segment's key, wrapped to the client's ML-KEM key, and audits it", async () => {
    const { request, caller, deks, segments, content } = await setup();
    const lease = await issueLease(caller, request);
    for (const [i, s] of segments.entries()) {
      expect(
        openKey(
          lease,
          lease.segments.find((w) => w.segmentId === s.id)!.wrappedKey,
        ),
      ).toEqual(deks[i]);
    }
    const audit = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.contentId, content.id));
    expect(audit.map((a) => a.eventType)).toEqual(["lease.granted"]);
  });

  it("supersedes the previous lease on renewal, and only one of this license", async () => {
    const one = await setup();
    const other = await setup();
    const first = await issueLease(one.caller, one.request);
    const foreign = await issueLease(other.caller, other.request);
    await issueLease(one.caller, {
      ...one.request,
      previousLeaseId: foreign.leaseId,
    });
    const renewed = await issueLease(one.caller, {
      ...one.request,
      previousLeaseId: first.leaseId,
    });
    const row = async (id: string) =>
      (
        await db.select().from(schema.leases).where(eq(schema.leases.id, id))
      )[0]!;
    expect((await row(first.leaseId)).revokedAt).not.toBeNull();
    expect((await row(foreign.leaseId)).revokedAt).toBeNull();
    expect((await row(renewed.leaseId)).renewalCount).toBe(1);
  });

  it.each([
    ["another user", { userId: randomUUID() }, 403, /does not belong/],
    [
      "another certificate",
      { fingerprint: "A".repeat(64) },
      401,
      /different certificate/,
    ],
  ])("refuses %s", async (_who, change, status, message) => {
    const { request, caller } = await setup();
    await expect(issueLease({ ...caller, ...change }, request)).rejects.toEqual(
      refused(status, message),
    );
  });

  it.each([
    [
      "a revoked license",
      { license: { revokedAt: new Date() } },
      401,
      /revoked/,
    ],
    [
      "an expired license",
      { license: { expiresAt: inHours(-1) } },
      401,
      /expired/,
    ],
    ["a revoked item", { item: { status: "revoked" } }, 403, /not active/],
    [
      "an item not yet open",
      { item: { notBefore: inHours(1) } },
      403,
      /access window/,
    ],
    [
      "an item past its window",
      { item: { notAfter: inHours(-1) } },
      403,
      /access window/,
    ],
    [
      "viewing switched off",
      { rights: { canView: false } },
      403,
      /isn't allowed/,
    ],
  ])("refuses %s", async (_what, options, status, message) => {
    const { request, caller } = await setup(options);
    await expect(issueLease(caller, request)).rejects.toEqual(
      refused(status, message),
    );
  });

  it("refuses an unknown license", async () => {
    const { request, caller } = await setup();
    await expect(
      issueLease(caller, { ...request, licenseId: randomUUID() }),
    ).rejects.toEqual(refused(404, /not found/));
  });

  it("refuses someone no longer addressed", async () => {
    const { request, caller, content } = await setup();
    await db
      .delete(schema.contentRecipients)
      .where(eq(schema.contentRecipients.contentId, content.id));
    await expect(issueLease(caller, request)).rejects.toEqual(
      refused(403, /no longer allowed/),
    );
  });

  type Setup = Awaited<ReturnType<typeof setup>>;
  it.each<[string, (s: Setup) => Promise<unknown>, number, RegExp]>([
    [
      "the license is revoked",
      (s) =>
        db
          .update(schema.licenses)
          .set({ revokedAt: new Date() })
          .where(eq(schema.licenses.id, s.license.id)),
      401,
      /revoked/,
    ],
    [
      "the recipient is removed",
      (s) =>
        db
          .delete(schema.contentRecipients)
          .where(eq(schema.contentRecipients.contentId, s.content.id)),
      403,
      /no longer allowed/,
    ],
    [
      "the item is revoked",
      (s) =>
        db
          .update(schema.content)
          .set({ status: "revoked" })
          .where(eq(schema.content.id, s.content.id)),
      403,
      /not active/,
    ],
    [
      "a new version replaces the segments",
      (s) =>
        db
          .delete(schema.segments)
          .where(eq(schema.segments.contentId, s.content.id)),
      400,
      /do not belong/,
    ],
    [
      "the reader is disabled",
      (s) =>
        db
          .update(schema.users)
          .set({ status: "disabled" })
          .where(eq(schema.users.id, s.reader.id)),
      401,
      /disabled/,
    ],
  ])(
    "releases no key when %s while the keys are being unwrapped",
    async (_what, change, status, message) => {
      const s = await setup();
      duringUnwrap = () => change(s);
      await expect(issueLease(s.caller, s.request)).rejects.toEqual(
        refused(status, message),
      );
      expect(
        await db
          .select()
          .from(schema.leases)
          .where(eq(schema.leases.licenseId, s.license.id)),
      ).toEqual([]);
      expect(
        await db
          .select()
          .from(schema.auditLog)
          .where(eq(schema.auditLog.contentId, s.content.id)),
      ).toEqual([]);
    },
  );

  it("refuses a segment of another item", async () => {
    const one = await setup();
    const other = await setup();
    await expect(
      issueLease(one.caller, {
        ...one.request,
        segmentIds: [other.segments[0]!.id],
      }),
    ).rejects.toEqual(refused(400, /do not belong/));
  });

  it("caps a lease at the license, and at 300 s on tier D", async () => {
    const short = await setup({
      license: { expiresAt: new Date(Date.now() + 30_000) },
    });
    expect((await issueLease(short.caller, short.request)).expiresAt).toEqual(
      short.license.expiresAt,
    );
    const long = await setup({ item: { leaseTtlDefaultSeconds: 3600 } });
    const lease = await issueLease(long.caller, long.request);
    expect(lease.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(300_000);
  });

  it("keeps a share to its range and its end", async () => {
    const { content, reader, segments, request } = await setup();
    const other = await makeUser();
    const end = new Date(Date.now() + 20_000);
    await share(content.id, content.createdBy, other.id, {
      sourceRangeKind: "range",
      sourceRangeStart: 1,
      sourceRangeEnd: 1,
      notAfter: end,
    });
    expect(reader.id).not.toBe(other.id);
    const held = await makeLicense(content.id, other.id);
    const caller = {
      userId: other.id,
      fingerprint: FINGERPRINT,
      channel: "browser" as const,
    };
    const ask = (ids: string[]) =>
      issueLease(caller, { ...request, licenseId: held.id, segmentIds: ids });
    await expect(ask([segments[0]!.id, segments[1]!.id])).rejects.toEqual(
      refused(403, /shared range/),
    );
    expect((await ask([segments[1]!.id])).expiresAt).toEqual(end);
  });

  it("keeps a clip to its range", async () => {
    const { caller, request } = await setup();
    await expect(
      issueLease(caller, request, {
        segmentIndexRange: { startIndex: 0, endIndex: 1 },
      }),
    ).rejects.toEqual(refused(403, /clipped range/));
  });

  it("lets a clip license be leased only by the agent, and only while its app is allowed", async () => {
    const { caller, request, content, reader, license } = await setup();
    await db.insert(schema.clipGrants).values({
      contentId: content.id,
      userId: reader.id,
      targetApp: "word",
      tier: "D",
      rangeKind: "whole",
      certFingerprint: FINGERPRINT,
      nonce: randomUUID(),
      expiresAt: inHours(1),
      signature: "s",
      licenseId: license.id,
    });
    await expect(issueLease(caller, request)).rejects.toEqual(
      refused(403, /only be leased by rudrm-agent/),
    );
    const agent = { ...caller, channel: "agent" as const };
    await expect(issueLease(agent, request)).rejects.toEqual(
      refused(403, /no longer allows clipping to word/),
    );
    await db
      .update(schema.policies)
      .set({ canClipWord: true })
      .where(eq(schema.policies.contentId, content.id));
    expect((await issueLease(agent, request)).segments).toHaveLength(3);
  });

  it("needs a tier E license's own device to sign a browser lease", async () => {
    const [device, stranger] = await db
      .insert(schema.devices)
      .values([{ name: "a" }, { name: "b" }])
      .returning();
    const { caller, request } = await setup({
      license: { tier: "E", attestedDeviceId: device!.id },
    });
    await expect(issueLease(caller, request)).rejects.toEqual(
      refused(403, /needs a device proof/),
    );
    const proof = { deviceId: device!.id, nonce: "n", signature: "s" };
    authenticateDevice.mockResolvedValueOnce({ device: stranger });
    await expect(
      issueLease(caller, { ...request, deviceProof: proof }),
    ).rejects.toEqual(refused(403, /different device/));
    authenticateDevice.mockResolvedValueOnce({ device });
    expect(
      (await issueLease(caller, { ...request, deviceProof: proof })).segments,
    ).toHaveLength(3);
  });

  it("sends the reader's annotation key with a browser lease, and keeps the layer alive", async () => {
    const { caller, request, content, reader } = await setup();
    const dek = randomBytes(32);
    const [layer] = await db
      .insert(schema.annotationLayers)
      .values({
        contentId: content.id,
        userId: reader.id,
        wrappedDek: dek.toString("base64"),
        lastAccessedAt: inHours(-48),
      })
      .returning();
    const lease = await issueLease(caller, request);
    expect(lease.annotations?.layerId).toBe(layer!.id);
    expect(openKey(lease, lease.annotations!.wrappedKey)).toEqual(dek);
    const [after] = await db
      .select()
      .from(schema.annotationLayers)
      .where(eq(schema.annotationLayers.id, layer!.id));
    expect(after!.lastAccessedAt.getTime()).toBeGreaterThan(
      layer!.lastAccessedAt.getTime(),
    );
  });

  it("validates the request's fields", () => {
    const good = {
      licenseId: randomUUID(),
      clientKemPub,
      segmentIds: [randomUUID()],
    };
    expect(() => validateLeaseFields(good)).not.toThrow();
    for (const bad of [
      undefined,
      {},
      { ...good, segmentIds: [] },
      { ...good, licenseId: "x" },
      { ...good, segmentIds: ["x"] },
      { ...good, previousLeaseId: "x" },
      { ...good, clientKemPub: {} },
    ]) {
      expect(() => validateLeaseFields(bad as never)).toThrow(
        expect.objectContaining({ statusCode: 400 }),
      );
    }
  });
});

describe("requireLiveLease", () => {
  async function leased() {
    const s = await setup();
    const { leaseId } = await issueLease(s.caller, s.request);
    const caller = { userId: s.reader.id, fingerprint: FINGERPRINT } as never;
    const set = (
      table: typeof schema.leases | typeof schema.licenses,
      id: string,
      fields: object,
    ) => db.update(table).set(fields).where(eq(table.id, id));
    return { ...s, leaseId, caller, set };
  }

  it("returns the lease's segments to its holder only", async () => {
    const { caller, leaseId, request, reader } = await leased();
    expect((await requireLiveLease(caller, leaseId)).segmentIds).toEqual(
      request.segmentIds,
    );
    await expect(
      requireLiveLease(
        { userId: reader.id, fingerprint: "A" } as never,
        leaseId,
      ),
    ).rejects.toEqual(refused(403, /does not belong/));
    await expect(requireLiveLease(caller, randomUUID())).rejects.toEqual(
      refused(404, /not found/),
    );
  });

  it("refuses an expired or revoked lease or license, after any grace", async () => {
    const past = new Date(Date.now() - 5_000);
    for (const [field, message] of [
      ["expiresAt", /lease expired/],
      ["revokedAt", /lease revoked/],
    ] as const) {
      const { caller, leaseId, set } = await leased();
      await set(schema.leases, leaseId, { [field]: past });
      await expect(requireLiveLease(caller, leaseId)).rejects.toEqual(
        refused(401, message),
      );
      await expect(
        requireLiveLease(caller, leaseId, 60_000),
      ).resolves.toBeDefined();
    }
    const { caller, leaseId, license, set } = await leased();
    await set(schema.licenses, license.id, { revokedAt: past });
    await expect(requireLiveLease(caller, leaseId)).rejects.toEqual(
      refused(401, /license revoked/),
    );
  });
});

describe("revoke", () => {
  const licenseOf = async (id: string) =>
    (
      await db.select().from(schema.licenses).where(eq(schema.licenses.id, id))
    )[0]!;

  it("revokes a license once, with a revocation row, an audit row and a push", async () => {
    const { license, creator, reader, content } = await setup();
    expect(await revoke.revokeLicense(license, creator.id, "because")).toBe(
      true,
    );
    // The same stale row again: the database says it is already revoked.
    expect(await revoke.revokeLicense(license, creator.id, "because")).toBe(
      false,
    );
    expect(
      await revoke.revokeLicense(
        await licenseOf(license.id),
        creator.id,
        "because",
      ),
    ).toBe(false);
    expect(
      await db
        .select()
        .from(schema.revocations)
        .where(eq(schema.revocations.targetId, license.id)),
    ).toHaveLength(1);
    expect(publish).toHaveBeenCalledExactlyOnceWith(reader.id, {
      type: "revoke",
      licenseId: license.id,
      contentId: content.id,
    });
  });

  it("keeps what is still allowed", async () => {
    const { content, creator, license } = await setup();
    expect(
      await revoke.reconcileContentAccess(content.id, creator.id, "edit"),
    ).toEqual({ revokedLicenses: [], revokedShares: [] });
    expect((await licenseOf(license.id)).revokedAt).toBeNull();
  });

  it.each([
    [
      "View is switched off",
      async (id: string) =>
        db
          .update(schema.policies)
          .set({ canView: false })
          .where(eq(schema.policies.contentId, id)),
    ],
    [
      "the person is no longer addressed",
      async (id: string) =>
        db
          .delete(schema.contentRecipients)
          .where(eq(schema.contentRecipients.contentId, id)),
    ],
    [
      "the item is revoked",
      async (id: string) =>
        db
          .update(schema.content)
          .set({ status: "revoked" })
          .where(eq(schema.content.id, id)),
    ],
    [
      "the person loses the tier",
      async (id: string) =>
        db
          .update(schema.contentRecipients)
          .set({ allowedTiers: ["E"] })
          .where(eq(schema.contentRecipients.contentId, id)),
    ],
  ])("revokes a license when %s", async (_when, change) => {
    const { content, creator, license } = await setup();
    await change(content.id);
    expect(
      (await revoke.reconcileContentAccess(content.id, creator.id, "edit"))
        .revokedLicenses,
    ).toEqual([license.id]);
    expect((await licenseOf(license.id)).revokedAt).not.toBeNull();
  });

  it("revokes a clip license when its app is switched off (T-46)", async () => {
    const { content, creator, reader, license } = await setup({
      rights: { canClipPpt: true },
    });
    await db.insert(schema.clipGrants).values({
      contentId: content.id,
      userId: reader.id,
      targetApp: "word",
      tier: "D",
      rangeKind: "whole",
      certFingerprint: FINGERPRINT,
      nonce: randomUUID(),
      expiresAt: inHours(1),
      signature: "s",
      licenseId: license.id,
    });
    expect(
      (await revoke.reconcileContentAccess(content.id, creator.id, "edit"))
        .revokedLicenses,
    ).toEqual([license.id]);
  });

  it("revokes fallen shares and the licenses that rested on them", async () => {
    const { content, creator, reader } = await setup({
      rights: { canShareWhole: true },
    });
    const other = await makeUser();
    const made = await share(content.id, reader.id, other.id);
    const held = await makeLicense(content.id, other.id);
    await db
      .update(schema.policies)
      .set({ canShareWhole: false })
      .where(eq(schema.policies.contentId, content.id));
    const out = await revoke.reconcileContentAccess(
      content.id,
      creator.id,
      "edit",
    );
    expect(out).toEqual({
      revokedLicenses: [held.id],
      revokedShares: [made.id],
    });
  });

  it("does nothing for an unknown item", async () => {
    expect(
      await revoke.reconcileContentAccess(randomUUID(), randomUUID(), "x"),
    ).toEqual({ revokedLicenses: [], revokedShares: [] });
  });

  it("revokes a person's live licenses, not their expired ones", async () => {
    const { content, creator, reader, license } = await setup();
    await makeLicense(content.id, reader.id, { expiresAt: inHours(-1) });
    expect(
      await revoke.revokeUserLicenses(reader.id, creator.id, "removed"),
    ).toEqual([license.id]);
  });

  it("revokes what a retired device attested or redeemed, and nothing else", async () => {
    const [device, idle] = await db
      .insert(schema.devices)
      .values([{ name: "d" }, { name: "idle" }])
      .returning();
    const { content, reader, license } = await setup({
      license: { tier: "E" },
    });
    const attested = await makeLicense(content.id, reader.id, {
      attestedDeviceId: device!.id,
    });
    await db.insert(schema.clipGrants).values({
      contentId: content.id,
      userId: reader.id,
      targetApp: "word",
      tier: "D",
      rangeKind: "whole",
      certFingerprint: FINGERPRINT,
      nonce: randomUUID(),
      expiresAt: inHours(1),
      signature: "s",
      redeemedByDeviceId: device!.id,
      licenseId: license.id,
    });
    expect(
      await revoke.revokeDeviceLicenses(idle!.id, null, "retired"),
    ).toEqual([]);
    expect(
      (await revoke.revokeDeviceLicenses(device!.id, null, "retired")).sort(),
    ).toEqual([attested.id, license.id].sort());
  });
});
