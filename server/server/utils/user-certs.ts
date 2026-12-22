/**
 * @module utils/user-certs
 * Enrolling a user certificate that pki/user-pki.sh issued (docs/user-
 * management.md). The server holds no CA key: it only checks that what an
 * admin uploads really is a client certificate from the RUDRM user CA, for
 * this person, and still good. A private key in the upload is refused, never
 * stored. Called by api/admin/users/[id]/certs.post.ts; the CA/CRL are
 * re-read per enrollment so a fresh revocation/issuance is seen at once.
 * Enrolling a user certificate that pki/user-pki.sh issued (docs/user-
 */
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { certs } from "../db/schema.ts";
import { currentRevokedSerials, isRevoked } from "./crl.ts";

// Enrolling a user certificate that pki/user-pki.sh issued (docs/user-
// management.md). The server holds no CA key: it only checks that what an
// admin uploads really is a client certificate from the RUDRM user CA, for
// this person, and still good. A private key in the upload is refused, never
// stored.

const PKI_OUT = process.env.PKI_OUT ?? join(process.cwd(), "..", "pki", "out");
const CLIENT_AUTH = "1.3.6.1.5.5.7.3.2";

/** The email shape a person record must match (also enforced in api/admin/users). */
export const EMAIL_RE = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$/;

/** The facts an accepted certificate enrolls: fingerprint, serial, subject, validity window, public key. */
export type CertInfo = {
  fingerprintSha256: string;
  serialNumber: string;
  subject: string;
  notBefore: Date;
  notAfter: Date;
  publicKeySpkiDer: string;
};

/** Certificate check outcome: the enrollment facts, or the HTTP status + reason to answer with. */
export type CertCheckResult = { ok: true; info: CertInfo } | { ok: false; status: 400 | 409; reason: string };

/** The CN of a DN string (Node renders multi-line "CN=..."), if present. */
function commonName(subject: string): string | undefined {
  return subject.split("\n").find((l) => l.startsWith("CN="))?.slice(3);
}

/**
 * Checks an uploaded user certificate (async: reads the issuer cert + CRL,
 * checks the certs table for duplicates): exactly one PEM cert, no private
 * key, issued by our CA for this email, clientAuth, in date, not revoked.
 * @param pem - the uploaded PEM text.
 * @param email - the person it must be for (its CN).
 * @returns the enrollment info, or { status, reason } (400 shape, 409 duplicate).
 */
export async function checkUserCertificate(pem: string, email: string): Promise<CertCheckResult> {
  const bad = (reason: string): CertCheckResult => ({ ok: false, status: 400, reason });
  if (typeof pem !== "string" || !pem.trim()) return bad("certificate is required");
  if (/PRIVATE KEY/.test(pem)) return bad("that file holds a private key; upload only the .crt (the key stays with the person)");
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (blocks.length !== 1) return bad("upload exactly one PEM certificate (the .crt from user-pki)");

  let cert: X509Certificate;
  try {
    cert = new X509Certificate(blocks[0]);
  } catch {
    return bad("that isn't a readable X.509 certificate");
  }

  // Reread on every enrollment: pki/user-pki.sh may have just changed them.
  const dir = join(PKI_OUT, "classical", "intermediate");
  const issuer = new X509Certificate(readFileSync(join(dir, "intermediate.crt")));
  if (!cert.checkIssued(issuer) || !cert.verify(issuer.publicKey)) {
    return bad("not issued by the RUDRM user CA");
  }
  if (cert.ca) return bad("that's a CA certificate, not a person's");
  if (!(cert.keyUsage ?? []).includes(CLIENT_AUTH)) return bad("not a client-authentication certificate");

  const now = Date.now();
  const notBefore = new Date(cert.validFrom);
  const notAfter = new Date(cert.validTo);
  if (now < notBefore.getTime()) return bad("the certificate isn't valid yet");
  if (now > notAfter.getTime()) return bad("the certificate has expired");

  const cn = commonName(cert.subject);
  if (!cn || cn.toLowerCase() !== email.toLowerCase()) {
    return bad(`the certificate is for ${cn ?? "no one"}, not ${email}`);
  }
  if (isRevoked(cert.serialNumber, currentRevokedSerials(join(dir, "intermediate.crl"), join(dir, "intermediate.crt"), now, true))) {
    return bad("the certificate is on the CA's revocation list");
  }

  const fingerprintSha256 = cert.fingerprint256.replace(/:/g, "").toUpperCase();
  const [existing] = await db.select({ id: certs.id }).from(certs).where(eq(certs.fingerprintSha256, fingerprintSha256)).limit(1);
  if (existing) return { ok: false, status: 409, reason: "that certificate is already enrolled" };
  // Serials are unique per CA; a clash means a row left over from an earlier
  // PKI build (make-pki.sh restarts serials at 1000).
  const [sameSerial] = await db.select({ id: certs.id }).from(certs)
    .where(and(eq(certs.hierarchy, "classical"), eq(certs.serialNumber, cert.serialNumber))).limit(1);
  if (sameSerial) return { ok: false, status: 409, reason: `serial ${cert.serialNumber} is already enrolled for another certificate (left from an earlier PKI build?)` };

  return {
    ok: true,
    info: {
      fingerprintSha256,
      serialNumber: cert.serialNumber,
      subject: cert.subject.replace(/\n/g, ", "),
      notBefore,
      notAfter,
      publicKeySpkiDer: cert.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    },
  };
}
