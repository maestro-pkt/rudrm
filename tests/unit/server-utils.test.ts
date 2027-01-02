/**
 * @module tests/unit/server-utils.test
 * The smaller server/utils that sit on the database, against a real schema (unit/pg.ts): a person's
 * certificate and demo enrollment (with a real CA from unit/issuer-pki.ts), clips, drafts, the audit
 * chain, who is an admin, paging, metadata, unopened items, user numbers and item mark keys.
 */
import {
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  X509Certificate,
} from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
import { issuerPki } from "./issuer-pki.ts";

const publish = vi.fn();
const signing = generateKeyPairSync("ml-dsa-87");
const objects = new Map<string, Buffer>();
vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));
vi.mock("../../server/server/utils/events.ts", () => ({ publish }));
/** The stub KMS "wraps" a key by writing it in base64. */
vi.mock("../../server/server/utils/kms.ts", () => ({
  unwrapKey: async (wrapped: string) => Buffer.from(wrapped, "base64"),
  wrapKey: async (key: Buffer) => key.toString("base64"),
}));
vi.mock("../../server/server/utils/s3.ts", () => ({
  getObject: async (key: string) => objects.get(key)!,
  putObject: async (key: string, body: Buffer) => void objects.set(key, body),
  deleteObject: async (key: string) => void objects.delete(key),
}));
vi.mock("../../server/server/utils/license-signer", () => ({
  licenseVerifyKey: () => signing.publicKey,
  signWithLicenseKey: async (data: Buffer) =>
    sign(null, data, signing.privateKey),
}));
/** The mark itself is pinned by forensic-mark.test.ts; here only what reaches it matters. */
const markTile = vi.fn(async (png: Buffer) =>
  Buffer.concat([png, Buffer.from("+marked")]),
);
vi.mock("../../server/server/utils/watermark.ts", () => ({ markTile }));

const dir = mkdtempSync(join(tmpdir(), "rudrm-utils-unit-"));
process.env.CLASSICAL_PKI_DIR = dir;

const audit = await import("../../server/server/utils/audit.ts");
const userCerts = await import("../../server/server/utils/user-certs.ts");
const { demoEnroll } = await import("../../server/server/utils/demo-enroll.ts");
const { addressSamples, ensureSamples, sampleButton, SAMPLE_USER_EMAIL } =
  await import("../../server/server/utils/samples.ts");
const clipIssue = await import("../../server/server/utils/clip-issue.ts");
const clipRef = await import("../../server/server/utils/clip-ref.ts");
const clipSegments = await import("../../server/server/utils/clip-segments.ts");
const drafts = await import("../../server/server/utils/drafts.ts");
const auth = await import("../../server/server/utils/auth.ts");
const paging = await import("../../server/server/utils/paging.ts");
const { validateMetadata, MAX_METADATA } =
  await import("../../server/server/utils/metadata.ts");
const { unopenedContentIds } =
  await import("../../server/server/utils/unopened.ts");
const numbers = await import("../../server/server/utils/user-number.ts");
const markKeys = await import("../../server/server/utils/item-mark-key.ts");
const { aesGcmDecrypt, aesGcmEncrypt } =
  await import("../../server/server/utils/aes-gcm.ts");
const { verifyCompact } =
  await import("../../server/server/utils/license-token.ts");

let pki: ReturnType<typeof issuerPki>;
let serial = 100;
/** A new certificate for `cn` from `signer`. */
const person = (cn: string, signer = "users-a") =>
  pki.leaf(`p${++serial}`, cn, signer, serial).cert;
beforeAll(() => {
  pki = issuerPki(dir);
  const entry = (id: string, role: string) => ({
    id,
    role,
    state: "issuing",
    certificate: `${id}.crt`,
    crl: `${id}.crl`,
  });
  writeFileSync(
    pki.at("generations.json"),
    JSON.stringify({
      root: "root.crt",
      generations: [entry("users-a", "users"), entry("services", "services")],
    }),
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const refused = (statusCode: number, statusMessage: RegExp) =>
  expect.objectContaining({
    statusCode,
    statusMessage: expect.stringMatching(statusMessage),
  });

/** A person with a certificate that is enrolled and in date. */
async function enrolled(fields: Parameters<typeof makeUser>[0] = {}) {
  const user = await makeUser(fields);
  await db.insert(schema.certs).values({
    ownerType: "user",
    ownerId: user.id,
    hierarchy: "classical",
    issuer: "users-a",
    serialNumber: randomUUID(),
    subject: "s",
    fingerprintSha256: randomUUID(),
    notBefore: inHours(-1),
    notAfter: inHours(1),
  });
  return user;
}

describe("audit chain (T-13)", () => {
  it("links each row to the one before, and finds a changed or removed one", async () => {
    for (let i = 0; i < 3; i++)
      await audit.appendAudit("test.event", null, null, { i });
    const rows = await db
      .select()
      .from(schema.auditLog)
      .orderBy(schema.auditLog.id);
    expect(await audit.verifyAuditChain()).toEqual({
      ok: true,
      rowsChecked: rows.length,
    });
    const [, second, third] =
      rows.slice(-3).length === 3 ? rows.slice(-3) : rows;
    await db
      .update(schema.auditLog)
      .set({ detail: { i: 9 } })
      .where(eq(schema.auditLog.id, second!.id));
    expect(await audit.verifyAuditChain()).toMatchObject({
      ok: false,
      brokenAtId: second!.id,
      reason: "hash mismatch",
    });
    await db.delete(schema.auditLog).where(eq(schema.auditLog.id, second!.id));
    expect(await audit.verifyAuditChain()).toMatchObject({
      ok: false,
      brokenAtId: third!.id,
      reason: "prevHash mismatch",
    });
  });
});

describe("checkUserCertificate", () => {
  it("accepts a user CA's certificate for that address", async () => {
    expect(
      await userCerts.checkUserCertificate(person("ann@x.test"), "Ann@x.test"),
    ).toMatchObject({ ok: true, info: { issuer: "users-a" } });
  });

  it.each([
    ["nothing", () => " ", /required/],
    ["a private key", () => "-----BEGIN PRIVATE KEY-----", /private key/],
    [
      "two certificates",
      () => person("ann@x.test") + person("ann@x.test"),
      /exactly one/,
    ],
    [
      "an unreadable one",
      () => "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
      /readable/,
    ],
    ["a services CA's", () => person("ann@x.test", "services"), /user CA/],
    ["another person's", () => person("bob@x.test"), /is for bob/],
  ])("refuses %s", async (_what, pem, reason) => {
    expect(await userCerts.checkUserCertificate(pem(), "ann@x.test")).toEqual({
      ok: false,
      status: 400,
      reason: expect.stringMatching(reason),
    });
  });

  it("refuses a revoked one and one already enrolled", async () => {
    const gone = pki.leaf("gone", "gone@x.test", "users-a", 7).cert;
    pki.crl("users-a", ["gone"]);
    expect(
      await userCerts.checkUserCertificate(gone, "gone@x.test"),
    ).toMatchObject({ reason: expect.stringMatching(/revocation list/) });
    const pem = person("twice@x.test");
    const check = (await userCerts.checkUserCertificate(
      pem,
      "twice@x.test",
    )) as { info: object };
    const user = await makeUser();
    await db.insert(schema.certs).values({
      ownerType: "user",
      ownerId: user.id,
      hierarchy: "classical",
      ...check.info,
    } as never);
    expect(
      await userCerts.checkUserCertificate(pem, "twice@x.test"),
    ).toMatchObject({ ok: false, status: 409 });
  });
});

describe("demo enrollment", () => {
  const people = (email: string) =>
    db.select().from(schema.users).where(eq(schema.users.email, email));
  const run = (pem: string) => demoEnroll(new X509Certificate(pem));

  it("creates a person only in the demo domain, and addresses the samples to them", async () => {
    await run(person("off@demo.test"));
    expect(await people("off@demo.test")).toEqual([]);
    process.env.DEMO_ENROLL_DOMAIN = "demo.test";
    expect(sampleButton()).toBe(false);
    process.env.SAMPLE_CONTENT_BUTTON = "1";
    expect(sampleButton()).toBe(true);
    // Demo User is there already, with one open item and one past it: makeMissing() is the API
    // suite's (P18-04), which has an object store.
    const owner = await makeUser({ email: SAMPLE_USER_EMAIL });
    const open = await makeContent(owner.id);
    await makeContent(owner.id, { notAfter: inHours(-1) });
    const other = await makeUser({ email: "author@demo.test" });
    await makeContent(other.id);
    const pem = person("new@demo.test");
    await run(pem);
    await run(pem);
    const [made] = await people("new@demo.test");
    expect(made).toMatchObject({ isAdmin: false, canCreate: true });
    const sent = await db
      .select()
      .from(schema.contentRecipients)
      .where(eq(schema.contentRecipients.userId, made!.id));
    expect(sent.map((r) => r.contentId)).toEqual([open.id]);
    // The button: someone already here gets what is open, once.
    const old = await makeUser({ email: "old@demo.test" });
    const add = () => db.transaction((tx) => addressSamples(old.id, tx));
    expect(await add()).toEqual({ open: 1, added: [open.id] });
    expect(await add()).toEqual({ open: 1, added: [] });
    delete process.env.SAMPLE_CONTENT_BUTTON;
    expect(await add()).toEqual({ open: 0, added: [] });
    await run(person("new@elsewhere.test"));
    await run(person("svc@demo.test", "services"));
    expect([
      ...(await people("new@elsewhere.test")),
      ...(await people("svc@demo.test")),
    ]).toEqual([]);
    delete process.env.DEMO_ENROLL_DOMAIN;
  });
});

describe("sample content", () => {
  it("makes Demo User and the four documents on an empty server, once", async () => {
    process.env.SAMPLE_CONTENT_BUTTON = "1";
    // The server runs in server/, where samples/ is.
    const cwd = vi
      .spyOn(process, "cwd")
      .mockReturnValue(join(import.meta.dirname, "../../server"));
    // The Demo User the test above made by hand steps aside, so that there is none yet.
    await db
      .update(schema.users)
      .set({ email: "gone@samples.invalid" })
      .where(eq(schema.users.email, SAMPLE_USER_EMAIL));
    try {
      await Promise.all([ensureSamples(), ensureSamples()]);
      await ensureSamples();
      const reader = await makeUser({ email: "reader@x.test" });
      const add = () => db.transaction((tx) => addressSamples(reader.id, tx));
      const first = await add();
      expect(first.added).toHaveLength(4);
      const [demo] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, SAMPLE_USER_EMAIL));
      expect(demo).toMatchObject({
        displayName: "Demo User",
        canCreate: false,
        canReceive: false,
        isAdmin: false,
      });
      const items = await db
        .select()
        .from(schema.content)
        .where(eq(schema.content.createdBy, demo!.id));
      expect(items).toHaveLength(4);
    } finally {
      cwd.mockRestore();
      delete process.env.SAMPLE_CONTENT_BUTTON;
    }
  }, 60_000);
});

describe("clips", () => {
  it("round-trips a reference, and refuses a malformed one", () => {
    const id = randomUUID();
    for (const range of [
      { kind: "whole" as const },
      { kind: "range" as const, startIndex: 1, endIndex: 3 },
      {
        kind: "range" as const,
        startIndex: 2,
        endIndex: 2,
        startOffset: 1,
        endOffset: 4,
      },
    ]) {
      expect(clipRef.parseClipRef(clipRef.formatClipRef(id, range))).toEqual({
        contentId: id,
        version: 1,
        range: { startOffset: undefined, endOffset: undefined, ...range },
      });
    }
    // A replaced item's references name the version; the first one's stay as they were.
    expect(clipRef.formatClipRef(id, { kind: "whole" }, 3)).toBe(
      `${id}:v3:whole`,
    );
    expect(clipRef.parseClipRef(`${id}:v3:0-1`).version).toBe(3);
    for (const bad of [
      5,
      "x:whole",
      `${id}:v:whole`,
      `${id}:v2:v3:whole`,
      `${id}:3-1`,
      `${id}:1+4-1+2`,
      `${id}:1+4-2`,
    ]) {
      expect(() => clipRef.parseClipRef(bad)).toThrow(
        expect.objectContaining({ statusCode: 400 }),
      );
    }
    expect(() => clipRef.cleanRange({ kind: "part" } as never)).toThrow();
  });

  it("keeps a share holder's clip inside the share", () => {
    const access = {
      via: "share" as const,
      allowedTiers: ["D" as const],
      shareRange: { kind: "range" as const, startIndex: 2, endIndex: 4 },
    };
    expect(() =>
      clipIssue.assertWithinShare(access, {
        kind: "range",
        startIndex: 2,
        endIndex: 4,
      }),
    ).not.toThrow();
    for (const range of [
      { kind: "whole" as const },
      { kind: "range" as const, startIndex: 1, endIndex: 3 },
      { kind: "range" as const, startIndex: 3, endIndex: 5 },
    ]) {
      expect(() => clipIssue.assertWithinShare(access, range)).toThrow(
        expect.objectContaining({ statusCode: 403 }),
      );
    }
  });

  it("limits pictures by number and size", () => {
    const tile = (blockIndex: number, sizeBytes = 1) => ({
      kind: "image_tile",
      blockIndex,
      sizeBytes,
    });
    const { maxPictures, maxPictureBytes } = clipSegments.CLIP_LIMITS;
    expect(() =>
      clipSegments.assertClipFits(
        Array.from({ length: maxPictures }, (_, i) => tile(i)),
      ),
    ).not.toThrow();
    expect(() =>
      clipSegments.assertClipFits(
        Array.from({ length: maxPictures + 1 }, (_, i) => tile(i)),
      ),
    ).toThrow(expect.objectContaining({ statusCode: 413 }));
    expect(() =>
      clipSegments.assertClipFits([tile(0, maxPictureBytes), tile(0)]),
    ).toThrow(expect.objectContaining({ statusCode: 413 }));
  });

  it("issues a clip license bound to the person and the device, marking picture tiles only", async () => {
    const creator = await makeUser();
    const reader = await makeUser({ email: "clipper@x.test" });
    const item = await makeContent(creator.id, {}, { canClipWord: true });
    const dek = randomBytes(32);
    objects.set("text", Buffer.from("sealed text"));
    objects.set("tile", aesGcmEncrypt(dek, Buffer.from("png")));
    await db.insert(schema.segments).values([
      {
        contentId: item.id,
        segmentIndex: 0,
        kind: "rich_text" as const,
        objectKey: "text",
        wrappedDek: "a",
        sizeBytes: 1,
        place: [0, 0, 2] as [number, number, number],
      },
      {
        contentId: item.id,
        segmentIndex: 1,
        kind: "image_tile" as const,
        objectKey: "tile",
        wrappedDek: dek.toString("base64"),
        sizeBytes: 1,
        blockIndex: 1,
        tileLeft: 0,
        tileTop: 0,
        tileWidth: 8,
        tileHeight: 8,
      },
      {
        contentId: item.id,
        segmentIndex: 2,
        kind: "page_text" as const,
        objectKey: "header",
        wrappedDek: "a",
        sizeBytes: 1,
      },
    ]);
    const [policyRow] = await db
      .select()
      .from(schema.policies)
      .where(eq(schema.policies.contentId, item.id));
    const record = vi.fn(async () => {});
    const shareEnd = inHours(1);
    const out = await clipIssue.issueClip({
      contentRow: item,
      access: { via: "share", allowedTiers: ["D"], shareNotAfter: shareEnd },
      policyRow: policyRow!,
      userId: reader.id,
      userFingerprint: "U".repeat(64),
      deviceId: "dev",
      deviceFingerprint: "K".repeat(64),
      tier: "D",
      targetApp: "word",
      grantId: "grant",
      range: { kind: "whole" },
      event: "clip.redeemed",
      record,
    });
    // The page header never goes into a clip.
    expect(out.segments.map((s) => s.index)).toEqual([0, 1]);
    expect(Buffer.from(out.segments[0]!.ciphertext, "base64").toString()).toBe(
      "sealed text",
    );
    expect(
      aesGcmDecrypt(
        dek,
        Buffer.from(out.segments[1]!.ciphertext, "base64"),
      ).toString(),
    ).toBe("png+marked");
    expect(markTile.mock.calls[0]![2]).toMatch(/clipper@x\.test .* clip:/);
    expect(out.expiresAt).toEqual(shareEnd);
    expect(
      verifyCompact<{ cnf: object }>(out.license, "DRM-LICENSE").cnf,
    ).toEqual({ "x5t#S256": "U".repeat(64), "dev#S256": "K".repeat(64) });
    const [license] = await db
      .select()
      .from(schema.licenses)
      .where(eq(schema.licenses.id, out.licenseId));
    expect(license).toMatchObject({
      userId: reader.id,
      certFingerprint: "U".repeat(64),
    });
    expect(record).toHaveBeenCalledOnce();
  });
});

describe("drafts", () => {
  it("shows a draft to its owner and to members who may still receive, and no one else", async () => {
    const owner = await enrolled();
    const member = await enrolled();
    const disabled = await enrolled({ status: "disabled" });
    const stranger = await enrolled();
    const wrappedDek = await drafts.newDraftKey();
    const [draft] = await db
      .insert(schema.drafts)
      .values({ ownerId: owner.id, title: "t", state: "", wrappedDek })
      .returning();
    await db.insert(schema.draftMembers).values([
      { draftId: draft!.id, userId: member.id },
      { draftId: draft!.id, userId: disabled.id },
    ]);

    expect((await drafts.findDraft(draft!.id, member.id)).id).toBe(draft!.id);
    for (const who of [disabled, stranger])
      await expect(drafts.findDraft(draft!.id, who.id)).rejects.toEqual(
        refused(404, /no such draft/),
      );
    await expect(drafts.findDraft("not-an-id", owner.id)).rejects.toEqual(
      refused(404, /no such draft/),
    );
    await expect(drafts.findDraft(draft!.id, member.id, true)).rejects.toEqual(
      refused(403, /owner/),
    );
    expect((await drafts.draftPeople(draft!.id, owner.id)).sort()).toEqual(
      [owner.id, member.id].sort(),
    );
    expect(await drafts.draftEveryone(draft!.id, owner.id)).toHaveLength(3);
    expect(await drafts.draftMembersOf(draft!.id)).toHaveLength(2);
    publish.mockClear();
    await drafts.commentsChanged(draft!);
    expect(publish.mock.calls.map((c) => c[0]).sort()).toEqual(
      [owner.id, member.id].sort(),
    );
  });

  it("seals the text under the draft's key", async () => {
    const row = { wrappedDek: await drafts.newDraftKey() };
    const sealed = await drafts.sealText(row, "hello");
    expect(sealed).not.toContain("hello");
    expect(await drafts.openText(row, sealed)).toBe("hello");
    expect(await drafts.openState({ ...row, state: "" })).toHaveLength(0);
  });

  it("takes a user certificate only", () => {
    const event = (mtls: object | undefined) =>
      ({ context: { mtls } }) as never;
    expect(drafts.draftUser(event({ ownerType: "user", userId: "u" }))).toBe(
      "u",
    );
    for (const mtls of [undefined, { ownerType: "device" }]) {
      expect(() => drafts.draftUser(event(mtls))).toThrow(
        expect.objectContaining({ statusCode: 401 }),
      );
      expect(() => auth.requireUser(event(mtls))).toThrow(
        expect.objectContaining({ statusCode: 401 }),
      );
    }
  });
});

describe("admin, paging, metadata", () => {
  it("requires the admin role", async () => {
    const [admin, other] = await Promise.all([
      makeUser({ isAdmin: true }),
      makeUser(),
    ]);
    const event = (userId: string) =>
      ({ context: { mtls: { ownerType: "user", userId } } }) as never;
    expect((await auth.requireAdmin(event(admin.id))).userId).toBe(admin.id);
    await expect(auth.requireAdmin(event(other.id))).rejects.toEqual(
      refused(403, /admin/),
    );
    expect(await auth.isAdmin(randomUUID())).toBe(false);
  });

  it("takes a limit of 1-100 and an offset of 0 or more", async () => {
    const at = (query: string) =>
      ({ path: `/x?${query}`, node: { req: {} } }) as never;
    expect(paging.pageParams(at(""))).toEqual({
      limit: paging.DEFAULT_PAGE_SIZE,
      offset: 0,
    });
    expect(paging.pageParams(at("limit=100&offset=5"))).toEqual({
      limit: 100,
      offset: 5,
    });
    for (const bad of [
      "limit=0",
      "limit=101",
      "limit=1.5",
      "offset=-1",
      "offset=x",
    ]) {
      expect(() => paging.pageParams(at(bad))).toThrow(
        expect.objectContaining({ statusCode: 400 }),
      );
    }
    const user = await makeUser();
    expect(
      await paging.countRows(schema.users, eq(schema.users.id, user.id)),
    ).toBe(1);
  });

  it("trims metadata and refuses too much of it", () => {
    expect(validateMetadata(undefined)).toEqual([]);
    expect(
      validateMetadata([{ tag: " a ", value: " b " }, { tag: "c" }]),
    ).toEqual([
      { tag: "a", value: "b" },
      { tag: "c", value: "" },
    ]);
    for (const bad of [
      "x",
      [{ value: "v" }],
      [{ tag: "t".repeat(101) }],
      [{ tag: "t", value: "v".repeat(1001) }],
      Array.from({ length: MAX_METADATA + 1 }, () => ({ tag: "t" })),
    ]) {
      expect(() => validateMetadata(bad)).toThrow(/metadata/);
    }
  });
});

describe("unopened items", () => {
  it("counts what can be opened now and never was", async () => {
    const creator = await makeUser();
    const reader = await makeUser();
    const item = async (fields: object = {}) => {
      const made = await makeContent(creator.id, fields);
      await address(made.id, reader.id, creator.id);
      return made;
    };
    const fresh = await item();
    const extended = await item({ notAfter: inHours(-1) });
    await db.insert(schema.extensionRequests).values({
      contentId: extended.id,
      requestedBy: reader.id,
      kind: "recipient",
      status: "approved",
      extendedUntil: inHours(5),
    });
    await item({ notAfter: inHours(-1) });
    await item({ notBefore: inHours(1) });
    await item({ status: "revoked" });
    const opened = await item();
    await makeLicense(opened.id, reader.id);
    const sharedToo = await makeContent(creator.id);
    await share(sharedToo.id, creator.id, reader.id);
    expect(await unopenedContentIds(reader.id)).toEqual(
      new Set([fresh.id, extended.id, sharedToo.id]),
    );
  });
});

describe("user numbers and mark keys", () => {
  it("gives a new person a free seven-digit number, trying again on a clash", async () => {
    const made = await numbers.insertUserWithNumber({
      email: "n@x.test",
      displayName: "n",
    });
    expect(numbers.isUserNumber(made.userNumber)).toBe(true);
    for (const bad of ["123456", "0123456", 1234567])
      expect(numbers.isUserNumber(bad)).toBe(false);
    let tries = 0;
    const exec = {
      select: db.select.bind(db),
      transaction: (fn: never) => {
        if (tries++ === 0)
          throw {
            cause: { code: "23505", constraint: "users_user_number_idx" },
          };
        return db.transaction(fn);
      },
    };
    await numbers.insertUserWithNumber(
      { email: "m@x.test", displayName: "m" },
      exec as never,
    );
    expect(tries).toBe(2);
    const broken = {
      ...exec,
      transaction: () => {
        throw new Error("down");
      },
    };
    await expect(
      numbers.insertUserWithNumber(
        { email: "o@x.test", displayName: "o" },
        broken as never,
      ),
    ).rejects.toThrow("down");
  });

  it("makes an item's mark key once, and marks each person differently", async () => {
    const creator = await makeUser();
    const item = await makeContent(creator.id);
    const key = await markKeys.itemMarkKey(item.id);
    expect(await markKeys.itemMarkKey(item.id)).toEqual(key);
    const [row] = await db
      .select()
      .from(schema.content)
      .where(eq(schema.content.id, item.id));
    expect(row!.wrappedMarkKey).toBe(key.toString("base64"));
    expect(await markKeys.personMarkFor(item.id, "a")).not.toEqual(
      await markKeys.personMarkFor(item.id, "b"),
    );
    // A failure isn't remembered.
    const unknown = randomUUID();
    await expect(markKeys.itemMarkKey(unknown)).rejects.toThrow(/no mark key/);
    await expect(markKeys.itemMarkKey(unknown)).rejects.toThrow(/no mark key/);
  });
});
