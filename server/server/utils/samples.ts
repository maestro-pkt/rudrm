/**
 * @module utils/samples
 * The sample items: everything open of DEMO_SAMPLE_OWNER's (posted by deploy/demo/seed-samples.mjs),
 * sent to a person as if that owner had addressed them. Used by utils/demo-enroll.ts for a demo's
 * newcomer, and by api/samples.post.ts for the "Add sample content" button.
 */
import { and, eq, gt, isNull, lte } from "drizzle-orm";
import { db } from "../db/index.ts";
import { content, contentRecipients, users } from "../db/schema.ts";
import { appendAudit } from "./audit.ts";

const sampleOwner = () => process.env.DEMO_SAMPLE_OWNER?.trim().toLowerCase();

/** Whether "Shared with me" offers the button: SAMPLE_CONTENT_BUTTON=1, and an owner to take from. */
export const sampleButton = () =>
  process.env.SAMPLE_CONTENT_BUTTON?.trim() === "1" && !!sampleOwner();

/**
 * Addresses the samples `userId` doesn't have yet: on all the item's tiers, with its own lease time.
 * @returns the samples open now (`open`) and those just added (`added`); none without an owner.
 */
export async function addressSamples(
  userId: string,
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
): Promise<{ open: number; added: string[] }> {
  const email = sampleOwner();
  if (!email) return { open: 0, added: [] };
  const [owner] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, email), eq(users.status, "active")))
    .limit(1);
  if (!owner || owner.id === userId) return { open: 0, added: [] };
  const now = new Date();
  const items = await tx
    .select({
      id: content.id,
      tiers: content.allowedTiers,
      ttl: content.leaseTtlDefaultSeconds,
    })
    .from(content)
    .where(
      and(
        eq(content.createdBy, owner.id),
        eq(content.status, "active"),
        isNull(content.deletedAt),
        lte(content.notBefore, now),
        gt(content.notAfter, now),
      ),
    );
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
