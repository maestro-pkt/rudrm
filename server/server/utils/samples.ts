/**
 * @module utils/samples
 * The sample items of "Add sample content" (SAMPLE_CONTENT_BUTTON=1). They belong to "Demo User",
 * who is nobody: an account with no certificate, so nothing can sign in as it. The server makes the
 * account and its items from server/samples/ the first time they are wanted, and addresses them to
 * whoever asks. Used by api/samples.post.ts, and by utils/demo-enroll.ts for a demo's newcomer.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { and, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { db } from "../db/index.ts";
import {
  content,
  contentRecipients,
  policies,
  segments,
  users,
} from "../db/schema.ts";
import { appendAudit } from "./audit.ts";
import { plainContent, segmentRow, storeSegments } from "./content-body.ts";
import { deleteObject } from "./s3.ts";
import { insertUserWithNumber } from "./user-number.ts";

/** An address no certificate can carry: .invalid is reserved. */
export const SAMPLE_USER_EMAIL = "demo-user@samples.invalid";

const SAMPLES = [
  {
    title: "Everybody Wants to Be a Unicorn (a musical)",
    file: "unicorn-musical.html",
    footer: "Everybody Wants to Be a Unicorn • Actor's Script",
    rights: {
      canShare: true,
      canShareWhole: true,
      canClipWord: true,
      canClipPpt: true,
    },
  },
  {
    title: "Acme Safety Inc.: your promotion and compensation",
    file: "acme-safety-promotion.html",
    footer: "Personal and confidential. Sample document, not a real offer.",
    rights: { canAnnotate: false },
  },
  {
    title: "Reasonable Rights Management (research paper)",
    file: "reasonable-rights-management.html",
    footer: "Reasonable Rights Management",
    rights: { canShare: true, canShareWhole: true, canClipWord: true },
  },
  {
    title: "DRAFT: Mutual Confidentiality Agreement",
    file: "draft-mutual-confidentiality-agreement.html",
    footer: "DRAFT 3. Not for signature.",
    rights: { canShare: true, canShareWhole: true },
  },
];

/** Whether the button is offered, and newcomers to a demo are sent the samples. */
export const sampleButton = () =>
  process.env.SAMPLE_CONTENT_BUTTON?.trim() === "1";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Demo User's items that can be opened now. */
const openItems = (tx: Tx | typeof db, ownerId: string) => {
  const now = new Date();
  return tx
    .select({
      id: content.id,
      title: content.title,
      tiers: content.allowedTiers,
      ttl: content.leaseTtlDefaultSeconds,
    })
    .from(content)
    .where(
      and(
        eq(content.createdBy, ownerId),
        eq(content.status, "active"),
        isNull(content.deletedAt),
        lte(content.notBefore, now),
        gt(content.notAfter, now),
      ),
    );
};

const sampleUser = async (tx: Tx | typeof db) =>
  (
    await tx
      .select({ id: users.id, status: users.status })
      .from(users)
      .where(eq(users.email, SAMPLE_USER_EMAIL))
      .limit(1)
  )[0];

/**
 * The document to protect. The musical is a page to copy from, so only its script is taken.
 * Called by: makeMissing().
 */
async function sampleHtml(file: string): Promise<string> {
  const text = await readFile(join(process.cwd(), "samples", file), "utf8");
  const pieces = [
    ...text.matchAll(/<\/h1><div>([\s\S]*?)<\/div><\/section>/g),
  ].map((m) => m[1]);
  return pieces.length ? pieces.join("\n") : text;
}

/**
 * Makes the account and whichever sample items it doesn't have open, each for five years.
 * Called by: ensureSamples(), inside its transaction.
 */
async function makeMissing(tx: Tx, uploaded: string[]): Promise<void> {
  const user =
    (await sampleUser(tx)) ??
    (await insertUserWithNumber(
      {
        email: SAMPLE_USER_EMAIL,
        displayName: "Demo User",
        canCreate: false,
        canReceive: false,
        isAdmin: false,
      },
      tx,
    ));
  if (user.status !== "active") return;
  const open = new Set((await openItems(tx, user.id)).map((i) => i.title));

  // Everything is encrypted and uploaded before the first audit row, whose lock holds up every
  // other audited action until this transaction ends.
  const made = [];
  for (const s of SAMPLES.filter((s) => !open.has(s.title))) {
    const id = randomUUID();
    const plain = await plainContent({
      contentType: "document",
      html: await sampleHtml(s.file),
      page: {
        size: "a4",
        landscape: false,
        margin: "normal",
        header: "",
        footer: s.footer,
      },
    });
    const stored = await storeSegments(
      `content/${id}/segments`,
      plain.segments,
      uploaded,
    );
    made.push({ id, sample: s, plain, stored });
  }

  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + 5);
  for (const { id, sample, plain, stored } of made) {
    await tx.insert(content).values({
      id,
      title: sample.title,
      pageSetup: plain.page?.setup,
      contentType: "document",
      createdBy: user.id,
      notBefore,
      notAfter,
      leaseTtlDefaultSeconds: 600,
      maxOfflineGraceSeconds: 0,
      allowedTiers: ["D"],
      status: "active",
    });
    await tx
      .insert(policies)
      .values({ contentId: id, tier: "D", ...sample.rights });
    for (let from = 0; from < stored.length; from += 500)
      await tx
        .insert(segments)
        .values(
          stored
            .slice(from, from + 500)
            .map((s, i) => segmentRow(id, from + i, s)),
        );
    await appendAudit(
      "content.created",
      null,
      id,
      { contentType: "document", segmentCount: stored.length, demo: true },
      tx,
    );
  }
}

/**
 * Makes sure Demo User and the sample items are there. Safe to call at any time: a lock keeps two
 * calls from making them twice.
 * Called by: api/samples.post.ts and demoEnroll(), before they address the samples.
 */
export async function ensureSamples(): Promise<void> {
  if (!sampleButton()) return;
  const user = await sampleUser(db);
  if (user) {
    const open = new Set((await openItems(db, user.id)).map((i) => i.title));
    if (SAMPLES.every((s) => open.has(s.title))) return;
  }
  const uploaded: string[] = [];
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(726_002)`);
      await makeMissing(tx, uploaded);
    });
  } catch (err) {
    // With no row, nothing would ever delete these.
    await Promise.allSettled(uploaded.map((key) => deleteObject(key)));
    throw err;
  }
}

/**
 * Addresses the samples `userId` doesn't have yet: on all the item's tiers, with its own lease time.
 * @returns the samples open now (`open`) and those just added (`added`); none when the button is
 *   off, or an administrator removed Demo User.
 */
export async function addressSamples(
  userId: string,
  tx: Tx,
): Promise<{ open: number; added: string[] }> {
  const owner = sampleButton() ? await sampleUser(tx) : undefined;
  if (owner?.status !== "active" || owner.id === userId)
    return { open: 0, added: [] };
  const items = await openItems(tx, owner.id);
  const added: string[] = [];
  for (const item of items) {
    // Already a recipient (a second click, even one alongside the first): left as it is.
    const [row] = await tx
      .insert(contentRecipients)
      .values({
        contentId: item.id,
        userId,
        allowedTiers: item.tiers,
        leaseTtlOverrideSeconds: item.ttl,
        addressedBy: owner.id,
      })
      .onConflictDoNothing()
      .returning({ contentId: contentRecipients.contentId });
    if (!row) continue;
    added.push(item.id);
    await appendAudit(
      "content.updated",
      null,
      item.id,
      { changed: ["recipients"], userId, demo: true },
      tx,
    );
  }
  return { open: items.length, added };
}
