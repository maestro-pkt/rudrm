/** Inviting someone who has a certificate but no account (utils/invitations.ts). */
import { X509Certificate } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "../../server/node_modules/drizzle-orm/index.js";
import { db, inHours, makeContent, makeUser, schema } from "./pg.ts";
import { issuerPki } from "./issuer-pki.ts";

vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));

const dir = mkdtempSync(join(tmpdir(), "rudrm-invitations-"));
process.env.CLASSICAL_PKI_DIR = dir;
process.env.CRL_RECHECK_MS = "0";

const inv = await import("../../server/server/utils/invitations.ts");

let pki: ReturnType<typeof issuerPki>;
let serial = 700;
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
afterAll(() => {
  for (const name of [
    "CLASSICAL_PKI_DIR",
    "CRL_RECHECK_MS",
    "INVITE_DOMAINS",
    "INVITE_DAYS",
    "SMTP_URL",
    "MAIL_FROM",
    "RUDRM_PUBLIC_URL",
  ])
    delete process.env[name];
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  process.env.INVITE_DOMAINS = "invite.rudrm.test, Other.Test";
  process.env.SMTP_URL = "smtp://mail.test:25";
  process.env.MAIL_FROM = "noreply@rudrm.test";
  process.env.RUDRM_PUBLIC_URL = "https://rudrm.test/";
  delete process.env.INVITE_DAYS;
});

const person = (cn: string, signer = "users-a") =>
  new X509Certificate(pki.leaf(`inv${++serial}`, cn, signer, serial).cert);
const emails = (rows: { email: string }[]) => rows.map((r) => r.email);

describe("settings and the mail text", () => {
  it("is off until domains, mail and a public address are all set", () => {
    expect(inv.inviteSettings()).toEqual({
      domains: ["invite.rudrm.test", "other.test"],
      url: "https://rudrm.test",
      days: 14,
    });
    process.env.INVITE_DAYS = "30";
    expect(inv.inviteSettings()!.days).toBe(30);
    process.env.INVITE_DAYS = "0";
    expect(inv.inviteSettings()!.days).toBe(14);
    process.env.INVITE_DAYS = "soon";
    expect(inv.inviteSettings()!.days).toBe(14);
    for (const name of [
      "INVITE_DOMAINS",
      "SMTP_URL",
      "MAIL_FROM",
      "RUDRM_PUBLIC_URL",
    ]) {
      const env = { ...process.env, [name]: "" };
      expect(inv.inviteSettings(env), name).toBeUndefined();
    }
  });

  it("allows an address only in a listed domain", () => {
    const domains = ["invite.rudrm.test", "other.test"];
    for (const ok of ["a@invite.rudrm.test", "first.last+tag@other.test"])
      expect(inv.allowedAddress(ok, domains)).toBe(true);
    for (const no of [
      "a@rudrm.test",
      "not-an-email",
      "a@invite.rudrm.test.evil",
      "@invite.rudrm.test",
      "a@other.test.",
    ]) {
      expect(inv.allowedAddress(no, domains), no).toBe(false);
    }
  });

  it("writes a mail with the inviter and link, never the content", () => {
    const out = inv.inviteMail(
      { displayName: "Ann   Smith", email: "ann@rudrm.test" },
      "bob@invite.rudrm.test",
      "https://rudrm.test",
      14,
    );
    expect(out.subject).toBe("Ann Smith invited you to RUDRM");
    expect(out.text).toContain("Ann Smith (ann@rudrm.test)");
    expect(out.text).toContain("https://rudrm.test");
    expect(out.text).toContain("bob@invite.rudrm.test");
    expect(out.text).toContain("14 days");
  });
});

describe("listing invitations", () => {
  it("shows status, inviter and waiting items, newest first, with filters", async () => {
    const [inviter, other] = await Promise.all([
      makeUser({ email: "inviter@x.test" }),
      makeUser(),
    ]);
    const item = await makeContent(inviter.id);
    const future = inHours(2);
    const rows = await db
      .insert(schema.invitations)
      .values([
        {
          email: "waiting@invite.rudrm.test",
          invitedBy: inviter.id,
          expiresAt: future,
          sentAt: new Date("2026-01-01T00:00:00Z"),
        },
        {
          email: "accepted@invite.rudrm.test",
          invitedBy: inviter.id,
          expiresAt: future,
          acceptedAt: new Date(),
        },
        {
          email: "cancelled@invite.rudrm.test",
          invitedBy: inviter.id,
          expiresAt: future,
          cancelledAt: new Date(),
        },
        {
          email: "expired@invite.rudrm.test",
          invitedBy: inviter.id,
          expiresAt: inHours(-1),
        },
        {
          email: "other@invite.rudrm.test",
          invitedBy: other.id,
          expiresAt: future,
        },
      ])
      .returning();
    const waiting = rows.find((r) => r.email.startsWith("waiting"))!;
    await db.insert(schema.invitationItems).values({
      invitationId: waiting.id,
      contentId: item.id,
      allowedTiers: ["D"],
    });
    const all = await inv.listInvitations(undefined);
    expect(Object.fromEntries(all.map((r) => [r.email, r.status]))).toEqual({
      "waiting@invite.rudrm.test": "waiting",
      "accepted@invite.rudrm.test": "accepted",
      "cancelled@invite.rudrm.test": "cancelled",
      "expired@invite.rudrm.test": "expired",
      "other@invite.rudrm.test": "waiting",
    });
    expect(all.find((r) => r.email.startsWith("waiting"))).toMatchObject({
      id: waiting.id,
      invitedBy: "inviter@x.test",
      contentIds: [item.id],
    });
    expect(emails(await inv.listInvitations(inviter.id))).toHaveLength(4);
    expect(
      (await inv.listInvitations(undefined, item.id)).map((r) => r.email),
    ).toEqual(["waiting@invite.rudrm.test"]);
    expect(
      (await inv.listInvitations(undefined, undefined, waiting.id)).map(
        (r) => r.email,
      ),
    ).toEqual(["waiting@invite.rudrm.test"]);
  });

  it("counts only waiting invitations for one inviter", async () => {
    const [inviter, other] = await Promise.all([makeUser(), makeUser()]);
    await db.insert(schema.invitations).values([
      {
        email: "a@invite.rudrm.test",
        invitedBy: inviter.id,
        expiresAt: inHours(1),
      },
      {
        email: "b@invite.rudrm.test",
        invitedBy: inviter.id,
        expiresAt: inHours(1),
        acceptedAt: new Date(),
      },
      {
        email: "c@invite.rudrm.test",
        invitedBy: inviter.id,
        expiresAt: inHours(-1),
      },
      {
        email: "d@invite.rudrm.test",
        invitedBy: other.id,
        expiresAt: inHours(1),
      },
    ]);
    expect(await inv.openCount(inviter.id)).toBe(1);
    expect(await inv.openCount(other.id)).toBe(1);
  });
});

describe("accepting an invitation when the certificate first signs in", () => {
  const usersBy = (email: string) =>
    db.select().from(schema.users).where(eq(schema.users.email, email));

  it("does nothing when invitations are off, the domain isn't listed, or the person exists", async () => {
    await inv.acceptInvitation(person("off@invite.rudrm.test"));
    expect(await usersBy("off@invite.rudrm.test")).toEqual([]);
    const inviter = await makeUser();
    await db.insert(schema.invitations).values({
      email: "out@elsewhere.test",
      invitedBy: inviter.id,
      expiresAt: inHours(1),
    });
    await inv.acceptInvitation(person("out@elsewhere.test"));
    expect(await usersBy("out@elsewhere.test")).toEqual([]);
    const existing = await makeUser({
      email: "there@invite.rudrm.test",
      status: "disabled",
    });
    await db.insert(schema.invitations).values({
      email: "there@invite.rudrm.test",
      invitedBy: inviter.id,
      expiresAt: inHours(1),
    });
    await inv.acceptInvitation(person("there@invite.rudrm.test"));
    expect((await usersBy("there@invite.rudrm.test")).map((u) => u.id)).toEqual(
      [existing.id],
    );
  });

  it("ignores an invitation whose inviter is inactive, that was cancelled or expired, or for no waiting list", async () => {
    const disabled = await makeUser({ status: "disabled" });
    const cannotCreate = await makeUser({ canCreate: false });
    const active = await makeUser();
    const rows = await db
      .insert(schema.invitations)
      .values([
        {
          email: "by-disabled@invite.rudrm.test",
          invitedBy: disabled.id,
          expiresAt: inHours(1),
        },
        {
          email: "by-other@invite.rudrm.test",
          invitedBy: cannotCreate.id,
          expiresAt: inHours(1),
        },
        {
          email: "cancelled@invite.rudrm.test",
          invitedBy: active.id,
          expiresAt: inHours(1),
          cancelledAt: new Date(),
        },
        {
          email: "expired@invite.rudrm.test",
          invitedBy: active.id,
          expiresAt: inHours(-1),
        },
      ])
      .returning();
    expect(rows).toHaveLength(4);
    for (const email of [
      "by-disabled",
      "by-other",
      "cancelled",
      "expired",
      "uninvited",
    ]) {
      await inv.acceptInvitation(person(`${email}@invite.rudrm.test`));
      expect(await usersBy(`${email}@invite.rudrm.test`), email).toEqual([]);
    }
  });

  it("refuses a certificate that doesn't pass the user certificate checks", async () => {
    const inviter = await makeUser();
    await db.insert(schema.invitations).values({
      email: "svc@invite.rudrm.test",
      invitedBy: inviter.id,
      expiresAt: inHours(1),
    });
    await inv.acceptInvitation(person("svc@invite.rudrm.test", "services"));
    expect(await usersBy("svc@invite.rudrm.test")).toEqual([]);
  });

  it("creates the person, enrolls the certificate, addresses valid waiting items and audits it", async () => {
    const [inviter, other] = await Promise.all([makeUser(), makeUser()]);
    const open = await makeContent(inviter.id, { allowedTiers: ["E", "D"] });
    const revoked = await makeContent(inviter.id, { status: "revoked" });
    const deleted = await makeContent(inviter.id, { deletedAt: new Date() });
    const closed = await makeContent(inviter.id, { notAfter: inHours(-1) });
    const foreign = await makeContent(other.id);
    const noTier = await makeContent(inviter.id, { allowedTiers: ["E"] });
    const rows = await db
      .insert(schema.invitations)
      .values([
        {
          email: "new@invite.rudrm.test",
          invitedBy: inviter.id,
          expiresAt: inHours(2),
        },
        {
          email: "new@invite.rudrm.test",
          invitedBy: other.id,
          expiresAt: inHours(2),
        },
      ])
      .returning();
    const wait = rows.find((r) => r.invitedBy === inviter.id)!;
    const waitOther = rows.find((r) => r.invitedBy === other.id)!;
    await db.insert(schema.invitationItems).values([
      { invitationId: wait.id, contentId: open.id, allowedTiers: ["D", "E"] },
      { invitationId: wait.id, contentId: revoked.id, allowedTiers: ["D"] },
      { invitationId: wait.id, contentId: deleted.id, allowedTiers: ["D"] },
      { invitationId: wait.id, contentId: closed.id, allowedTiers: ["D"] },
      { invitationId: wait.id, contentId: noTier.id, allowedTiers: ["D"] },
      { invitationId: wait.id, contentId: foreign.id, allowedTiers: ["D"] },
      {
        invitationId: waitOther.id,
        contentId: foreign.id,
        allowedTiers: ["D"],
      },
    ]);
    // The certificate has to check out: user CA, right name, not revoked.
    await inv.acceptInvitation(person("new@invite.rudrm.test"));
    const [made] = await usersBy("new@invite.rudrm.test");
    expect(made).toMatchObject({
      email: "new@invite.rudrm.test",
      displayName: "new",
      canCreate: false,
      canReceive: true,
      isAdmin: false,
    });
    const certs = await db
      .select()
      .from(schema.certs)
      .where(eq(schema.certs.ownerId, made!.id));
    expect(certs).toMatchObject([{ ownerType: "user", issuer: "users-a" }]);
    const addressed = await db
      .select()
      .from(schema.contentRecipients)
      .where(eq(schema.contentRecipients.userId, made!.id));
    expect(addressed.map((r) => [r.contentId, r.allowedTiers])).toEqual([
      [open.id, ["D", "E"]],
      [foreign.id, ["D"]],
    ]);
    for (const row of rows) {
      expect(
        (
          await db
            .select()
            .from(schema.invitations)
            .where(eq(schema.invitations.id, row.id))
        )[0]!.acceptedAt,
      ).not.toBeNull();
    }
    const audit = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.eventType, "invitation.accepted"));
    expect(
      audit.filter((a) => (a.detail as any).invitationId === wait.id),
    ).toHaveLength(1);
    expect(
      (
        await db
          .select()
          .from(schema.auditLog)
          .where(eq(schema.auditLog.eventType, "user.created"))
      ).some(
        (a) =>
          (a.detail as any).email === "new@invite.rudrm.test" &&
          (a.detail as any).invited === true,
      ),
    ).toBe(true);
    expect(
      (
        await db
          .select()
          .from(schema.auditLog)
          .where(eq(schema.auditLog.eventType, "content.updated"))
      ).some((a) => a.contentId === open.id),
    ).toBe(true);
  });

  it("keeps the tiers an invitation shares with the item, and skips an item that allows none of them", async () => {
    const inviter = await makeUser();
    const item = await makeContent(inviter.id, { allowedTiers: ["D", "E"] });
    const [row] = await db
      .insert(schema.invitations)
      .values({
        email: "tiers@invite.rudrm.test",
        invitedBy: inviter.id,
        expiresAt: inHours(1),
      })
      .returning();
    await db.insert(schema.invitationItems).values({
      invitationId: row!.id,
      contentId: item.id,
      allowedTiers: ["D"],
    });
    // Calling accept twice is safe: the second finds the account and leaves it alone.
    const cert = person("tiers@invite.rudrm.test");
    await inv.acceptInvitation(cert);
    const [user] = await usersBy("tiers@invite.rudrm.test");
    await inv.acceptInvitation(cert);
    expect(await usersBy("tiers@invite.rudrm.test")).toHaveLength(1);
    const [rec] = await db
      .select()
      .from(schema.contentRecipients)
      .where(eq(schema.contentRecipients.userId, user!.id));
    expect(rec!.allowedTiers).toEqual(["D"]);
  });
});
