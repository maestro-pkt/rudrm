/**
 * Groups (utils/groups.ts), the recipient rule (utils/recipients.ts) and certificate standing
 * (utils/cert-standing.ts), against a real schema (unit/pg.ts) and a throwaway trust directory.
 */
import { X509Certificate } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "../../server/node_modules/drizzle-orm/index.js";
import { db, inHours, makeUser, schema } from "./pg.ts";
import { issuerPki } from "./issuer-pki.ts";

vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));

const dir = mkdtempSync(join(tmpdir(), "rudrm-groups-"));
mkdirSync(join(dir, "pq", "intermediate"), { recursive: true });
process.env.CLASSICAL_PKI_DIR = dir;
process.env.PKI_OUT = dir;
process.env.CRL_RECHECK_MS = "0";

const groups = await import("../../server/server/utils/groups.ts");
const recipients = await import("../../server/server/utils/recipients.ts");
const standing = await import("../../server/server/utils/cert-standing.ts");
const schemaModule = schema;

let pki: ReturnType<typeof issuerPki>;
let serial = 400;

const refused = (statusCode: number, statusMessage: RegExp) =>
  expect.objectContaining({
    statusCode,
    statusMessage: expect.stringMatching(statusMessage),
  });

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
  // The PQ CRL is read without a signature check: any CRL at its path does.
  writeFileSync(
    join(dir, "pq", "intermediate", "intermediate.crl"),
    readFileSync(pki.at("users-a.crl")),
  );
});
afterAll(() => {
  delete process.env.CLASSICAL_PKI_DIR;
  delete process.env.PKI_OUT;
  delete process.env.CRL_RECHECK_MS;
  rmSync(dir, { recursive: true, force: true });
});

/** A person with an enrolled, in-date certificate from users-a. */
async function enrolled(fields: Parameters<typeof makeUser>[0] = {}) {
  const user = await makeUser(fields);
  const certSerial = String(++serial);
  await db.insert(schemaModule.certs).values({
    ownerType: "user",
    ownerId: user.id,
    hierarchy: "classical",
    issuer: "users-a",
    serialNumber: certSerial,
    subject: "s",
    fingerprintSha256: `F${certSerial}`.padEnd(64, "0"),
    notBefore: inHours(-1),
    notAfter: inHours(1),
  });
  return user;
}

describe("groups", () => {
  it("checks a group name", () => {
    expect(groups.groupName("  Team  ")).toBe("Team");
    expect(() => groups.groupName("")).toThrow(refused(400, /1 to 100/));
    expect(() => groups.groupName("x".repeat(101))).toThrow(
      refused(400, /1 to 100/),
    );
    expect(() => groups.groupName(5)).toThrow(refused(400, /1 to 100/));
  });

  it("resolves member addresses, refusing people who cannot receive and the owner", async () => {
    const [owner, member, noCert, disabled] = await Promise.all([
      enrolled(),
      enrolled(),
      makeUser(),
      enrolled({ status: "disabled" }),
    ]);
    const ids = await groups.memberIds(owner.id, [
      member.email.toUpperCase(),
      member.email,
    ]);
    expect(ids).toEqual([member.id]);
    // Someone already on the group may stay even though they can no longer receive.
    expect(
      await groups.memberIds(
        owner.id,
        [disabled.email],
        new Set([disabled.id]),
      ),
    ).toEqual([disabled.id]);
    for (const [emails, message] of [
      ["not a list", /list of at most/],
      [
        Array.from({ length: groups.MAX_MEMBERS + 1 }, () => member.email),
        /list of at most/,
      ],
      [["", member.email], /address is required/],
      [["nobody@rudrm.test"], /no such person/],
      [[noCert.email], /can't receive content/],
      [[owner.email], /your own group/],
      [[disabled.email], /can't receive content/],
    ] as const) {
      await expect(groups.memberIds(owner.id, emails)).rejects.toEqual(
        refused(400, message),
      );
    }
  });

  it("lists a owner's groups and members, before and after a recipient lapses", async () => {
    const [owner, other, bob, cy] = await Promise.all([
      enrolled(),
      enrolled(),
      enrolled(),
      enrolled(),
    ]);
    const [mine] = await db
      .insert(schemaModule.recipientGroups)
      .values({ ownerId: owner.id, name: "Team" })
      .returning();
    await db.insert(schemaModule.recipientGroupMembers).values([
      { groupId: mine!.id, userId: bob.id },
      { groupId: mine!.id, userId: cy.id },
    ]);
    expect(await groups.listGroups(other.id)).toEqual([]);
    expect(await groups.listGroups(owner.id, mine!.id)).toEqual([
      {
        id: mine!.id,
        name: "Team",
        members: expect.arrayContaining([
          {
            email: bob.email,
            displayName: bob.displayName,
            userNumber: bob.userNumber,
            canReceive: true,
          },
          {
            email: cy.email,
            displayName: cy.displayName,
            userNumber: cy.userNumber,
            canReceive: true,
          },
        ]),
      },
    ]);
    const all = await groups.listGroups(owner.id);
    expect(all.find((g) => g.id === mine!.id)?.members).toHaveLength(2);
    await db
      .update(schemaModule.users)
      .set({ canReceive: false })
      .where(eq(schemaModule.users.id, bob.id));
    const after = await groups.listGroups(owner.id, mine!.id);
    expect(
      after[0]!.members.find((m) => m.email === bob.email)?.canReceive,
    ).toBe(false);
    expect(
      await groups.listGroups(owner.id, "11111111-1111-4111-8111-111111111111"),
    ).toEqual([]);
  });

  it("expands group entries into members, keeping direct addresses and the first group winning", async () => {
    const [owner, stranger, bob, cy] = await Promise.all([
      enrolled(),
      enrolled(),
      enrolled(),
      enrolled(),
    ]);
    const [first] = await db
      .insert(schemaModule.recipientGroups)
      .values({ ownerId: owner.id, name: "First" })
      .returning();
    const [second] = await db
      .insert(schemaModule.recipientGroups)
      .values({ ownerId: owner.id, name: "Second" })
      .returning();
    const [theirs] = await db
      .insert(schemaModule.recipientGroups)
      .values({ ownerId: stranger.id, name: "Theirs" })
      .returning();
    await db.insert(schemaModule.recipientGroupMembers).values([
      { groupId: first!.id, userId: bob.id },
      { groupId: first!.id, userId: cy.id },
      { groupId: second!.id, userId: bob.id },
      { groupId: theirs!.id, userId: bob.id },
    ]);
    const out = await groups.expandGroups(owner.id, [
      { groupId: first!.id, allowedTiers: ["D"] },
      { groupId: second!.id, allowedTiers: ["E"] },
      { email: bob.email, allowedTiers: ["E", "D"] },
      { email: "direct@rudrm.test", allowedTiers: ["D"] },
    ]);
    expect(out).toEqual(
      expect.arrayContaining([
        // Bob was named directly, so that entry wins over both groups.
        { groupId: first!.id, allowedTiers: ["D"], email: cy.email },
        { email: bob.email, allowedTiers: ["E", "D"] },
        { email: "direct@rudrm.test", allowedTiers: ["D"] },
      ]),
    );
    expect(out).toHaveLength(3);
    expect(out.filter((r) => r.groupId === second!.id)).toEqual([]);
    expect(
      (await groups.expandGroups(owner.id, [{ email: "A@X.test" }]))[0]!.email,
    ).toBe("A@X.test");
    await expect(
      groups.expandGroups(owner.id, [{ groupId: "x" }]),
    ).rejects.toEqual(refused(400, /no such group/));
    await expect(
      groups.expandGroups(owner.id, [{ groupId: theirs!.id }]),
    ).rejects.toEqual(refused(400, /no such group/));
    await expect(
      groups.expandGroups(owner.id, [
        { groupId: first!.id, email: "x@y.test" },
      ]),
    ).rejects.toEqual(refused(400, /not both/));
    expect(await groups.expandGroups(owner.id, [])).toEqual([]);
  });
});

describe("the recipient rule", () => {
  it("normalizes an address", () => {
    expect(recipients.normalizeEmail("  Ann@X.Test ")).toBe("ann@x.test");
    expect(recipients.normalizeEmail(undefined)).toBe("");
  });

  it("lets a person be addressed only when active, allowed and holding a usable certificate", async () => {
    const ok = await enrolled();
    expect(await recipients.hasUsableCert(ok.id)).toBe(true);
    expect(await recipients.canBeAddressed(ok)).toBe(true);
    for (const change of [
      { status: "disabled" as const },
      { canReceive: false },
    ]) {
      const user = await enrolled(change);
      expect(await recipients.canBeAddressed(user)).toBe(false);
    }
    const noCert = await makeUser({ status: "active", canReceive: true });
    expect(await recipients.hasUsableCert(noCert.id)).toBe(false);
    // An expired, revoked-in-DB or unavailable certificate does not count.
    const expired = await makeUser();
    await db.insert(schemaModule.certs).values({
      ownerType: "user",
      ownerId: expired.id,
      hierarchy: "classical",
      issuer: "users-a",
      serialNumber: "9001",
      subject: "s",
      fingerprintSha256: "E".repeat(64),
      notBefore: inHours(-10),
      notAfter: inHours(-1),
    });
    expect(await recipients.hasUsableCert(expired.id)).toBe(false);
    const revoked = await enrolled();
    await db
      .update(schemaModule.certs)
      .set({ revokedAt: new Date() })
      .where(eq(schemaModule.certs.ownerId, revoked.id));
    expect(await recipients.hasUsableCert(revoked.id)).toBe(false);
    const untrusted = await makeUser();
    await db.insert(schemaModule.certs).values({
      ownerType: "user",
      ownerId: untrusted.id,
      hierarchy: "classical",
      issuer: "gone",
      serialNumber: "9002",
      subject: "s",
      fingerprintSha256: "U".repeat(64),
      notBefore: inHours(-1),
      notAfter: inHours(1),
    });
    expect(await recipients.hasUsableCert(untrusted.id)).toBe(false);
  });

  it("checks an address or user number without naming someone who cannot receive", async () => {
    const ok = await enrolled();
    const lapsed = await enrolled({ canReceive: false });
    expect(await recipients.checkRecipient("email", ok.email)).toEqual({
      query: ok.email,
      status: "ok",
      email: ok.email,
      displayName: ok.displayName,
      userNumber: ok.userNumber,
    });
    expect(
      await recipients.checkRecipient("userNumber", ok.userNumber),
    ).toMatchObject({ status: "ok", email: ok.email });
    expect(
      await recipients.checkRecipient("email", "nobody@rudrm.test"),
    ).toEqual({ query: "nobody@rudrm.test", status: "unknown" });
    expect(await recipients.checkRecipient("email", lapsed.email)).toEqual({
      query: lapsed.email,
      status: "cannot_receive",
    });
  });
});

describe("certificate standing", () => {
  it("reports a good, revoked, untrusted, unavailable, expired or DB-revoked certificate", async () => {
    const row = {
      hierarchy: "classical" as const,
      issuer: "users-a",
      serialNumber: String(++serial),
    };
    expect(standing.certStanding(row)).toBe("good");
    expect(standing.certStanding({ ...row, issuer: "gone" })).toBe("untrusted");
    expect(standing.certStanding({ ...row, issuer: "services" })).toBe(
      "untrusted",
    );
    const cert = pki.leaf(
      "revoked-unit",
      "revoked-unit@x.test",
      "users-a",
      ++serial,
    );
    pki.crl("users-a", ["revoked-unit"]);
    expect(
      standing.certStanding({
        hierarchy: "classical",
        issuer: "users-a",
        serialNumber: new X509Certificate(cert.cert).serialNumber,
      }),
    ).toBe("revoked");
    pki.crl("users-a");
    // PQ rows are checked against the PQ hierarchy's own CRL.
    expect(
      standing.certStanding({
        hierarchy: "pq",
        issuer: "pq",
        serialNumber: "1",
      }),
    ).toBe("good");
    expect(
      standing.certState({ ...row, revokedAt: null, notAfter: inHours(1) }),
    ).toBe("valid");
    expect(
      standing.certState({
        ...row,
        revokedAt: new Date(),
        notAfter: inHours(1),
      }),
    ).toBe("revoked");
    expect(
      standing.certState({ ...row, revokedAt: null, notAfter: inHours(-1) }),
    ).toBe("expired");
    expect(
      standing.certState({
        ...row,
        hierarchy: "pq",
        issuer: "pq",
        revokedAt: null,
        notAfter: inHours(1),
      }),
    ).toBe("valid");
    expect(cert.cert).toContain("BEGIN CERTIFICATE");
  });
});
