/**
 * @module utils/demo-enroll
 * For a public demo only (DEMO_ENROLL_DOMAIN; off when unset): a person whose
 * certificate names an address in that domain is added, and the certificate
 * enrolled, the first time they sign in. No administrator takes part, so the
 * domain must be one the PKI's demo mode makes addresses in, and nothing of
 * value may be on the server. Called by middleware/mtls.ts for a certificate
 * that isn't enrolled, after the issuer and CRL checks.
 *
 * DEMO_SAMPLE_OWNER (optional) names a person whose items are the demo's sample
 * files: each newcomer is made a recipient of all of them (deploy/demo/).
 */
import type { X509Certificate } from "node:crypto";
import { and, eq, gt, isNull, lte } from "drizzle-orm";
import { db } from "../db/index.ts";
import { certs, content, contentRecipients, users } from "../db/schema.ts";
import { appendAudit } from "./audit.ts";
import { checkUserCertificate, EMAIL_RE } from "./user-certs.ts";
import { insertUserWithNumber } from "./user-number.ts";

/**
 * The certificate's CN, lowercased, if it is an address in the demo domain.
 * Called by: demoEnroll().
 */
function demoEmail(cert: X509Certificate): string | undefined {
  const domain = process.env.DEMO_ENROLL_DOMAIN?.trim().toLowerCase();
  if (!domain) return undefined;
  const cn = cert.subject.split("\n").find((l) => l.startsWith("CN="))?.slice(3).toLowerCase();
  return cn && EMAIL_RE.test(cn) && cn.endsWith(`@${domain}`) ? cn : undefined;
}

/**
 * Addresses every open item of DEMO_SAMPLE_OWNER's to a newcomer: on all the
 * item's tiers, with its own lease time. Unset or unknown, nothing happens.
 * Called by: demoEnroll(), in its transaction.
 */
async function addressSamples(userId: string, tx: Parameters<Parameters<typeof db.transaction>[0]>[0]): Promise<void> {
  const email = process.env.DEMO_SAMPLE_OWNER?.trim().toLowerCase();
  if (!email) return;
  const [owner] = await tx.select({ id: users.id }).from(users).where(and(eq(users.email, email), eq(users.status, "active"))).limit(1);
  if (!owner) return;
  const now = new Date();
  const items = await tx
    .select({ id: content.id, tiers: content.allowedTiers, ttl: content.leaseTtlDefaultSeconds })
    .from(content)
    .where(and(eq(content.createdBy, owner.id), eq(content.status, "active"), isNull(content.deletedAt), lte(content.notBefore, now), gt(content.notAfter, now)));
  for (const item of items) {
    await tx.insert(contentRecipients).values({
      contentId: item.id,
      userId,
      allowedTiers: item.tiers,
      leaseTtlOverrideSeconds: item.ttl,
      addressedBy: owner.id,
    });
    await appendAudit("content.updated", null, item.id, { changed: ["recipients"], userId, demo: true }, tx);
  }
}

/**
 * Whether the insert lost to another request that added the same person or certificate.
 * Called by: demoEnroll().
 */
function isDuplicate(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  // 23505: Postgres unique_violation. Drizzle wraps the driver error in `cause`.
  return (e.cause ?? e).code === "23505";
}

/**
 * Adds the person named by `cert` and enrolls it, if demo mode allows. A person
 * who already exists is left alone, whatever their status. A browser opens with
 * several requests at once, so the caller looks the certificate up again
 * afterwards rather than rely on which request did the work.
 * Called by: checkClientCert() in middleware/mtls.ts.
 * @param cert - a certificate already found to be from a user CA and not revoked.
 */
export async function demoEnroll(cert: X509Certificate): Promise<void> {
  const email = demoEmail(cert);
  if (!email) return;
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (existing) return;
  const check = await checkUserCertificate(cert.toString(), email);
  if (!check.ok) return;

  try {
    await db.transaction(async (tx) => {
      const user = await insertUserWithNumber(
        { email, displayName: email.slice(0, email.indexOf("@")), canCreate: true, canReceive: true, isAdmin: false },
        tx,
      );
      await tx.insert(certs).values({ ownerType: "user", ownerId: user.id, hierarchy: "classical", ...check.info });
      await appendAudit("user.created", null, null, { userId: user.id, email, userNumber: user.userNumber, demo: true }, tx);
      await appendAudit("user.cert_enrolled", null, null, {
        userId: user.id,
        fingerprint: check.info.fingerprintSha256,
        serial: check.info.serialNumber,
        notAfter: check.info.notAfter.toISOString(),
      }, tx);
      await addressSamples(user.id, tx);
    });
  } catch (err) {
    if (!isDuplicate(err)) throw err;
  }
}
