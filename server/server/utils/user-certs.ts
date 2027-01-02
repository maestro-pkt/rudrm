/**
 * @module utils/user-certs
 * Enrolling a person's certificate from the PKI. The server holds no CA key:
 * it only checks that what is uploaded really is a client certificate from a
 * user CA of the trust directory, for this person, and still good. A private
 * key in the upload is refused, never stored. Used by
 * api/admin/users/[id]/certs.post.ts, api/me/certs.post.ts and
 * utils/demo-enroll.ts; the CA and CRL
 * are reread per enrollment so a fresh revocation or issuer is seen at once.
 */
import { X509Certificate } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { certs } from "../db/schema.ts";
import { issuerOf, issuers, revocationOf } from "./trust.ts";

// id-kp-clientAuth. Node's `keyUsage` lists the extended usages.
const CLIENT_AUTH = "1.3.6.1.5.5.7.3.2";

/**
 * The email shape a person record must match (also used by api/admin/users/index.post.ts and
 * utils/demo-enroll.ts).
 */
export const EMAIL_RE =
  /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$/;

/**
 * The facts an accepted certificate enrolls: issuer, fingerprint, serial, subject, validity window,
 * public key.
 */
export type CertInfo = {
  issuer: string;
  fingerprintSha256: string;
  serialNumber: string;
  subject: string;
  notBefore: Date;
  notAfter: Date;
  publicKeySpkiDer: string;
};

/** Certificate check outcome: the enrollment facts, or the HTTP status + reason to answer with. */
export type CertCheckResult =
  | { ok: true; info: CertInfo }
  | { ok: false; status: 400 | 409; reason: string };

/**
 * The CN of a DN string (Node renders multi-line "CN=..."), if present.
 * Called by: checkUserCertificate().
 */
function commonName(subject: string): string | undefined {
  return subject
    .split("\n")
    .find((l) => l.startsWith("CN="))
    ?.slice(3);
}

/**
 * Checks an uploaded user certificate (async: reads the issuer cert + CRL,
 * checks the certs table for duplicates): exactly one PEM cert, no private
 * key, issued by our CA for this email, clientAuth, in date, not revoked.
 * Called by: api/admin/users/[id]/certs.post.ts, api/me/certs.post.ts and demoEnroll().
 * @param pem - the uploaded PEM text.
 * @param email - the person it must be for (its CN).
 * @returns the enrollment info, or { status, reason } (400 shape, 409 duplicate).
 */
export async function checkUserCertificate(
  pem: string,
  email: string,
): Promise<CertCheckResult> {
  return checkClientCertificate(pem, (cn) =>
    !cn || cn.toLowerCase() !== email.toLowerCase()
      ? `the certificate is for ${cn ?? "no one"}, not ${email}`
      : undefined,
  );
}

/**
 * The same checks with the caller's own rule for the name in it.
 * Called by: checkUserCertificate() and api/admin/services/[id]/certs.post.ts.
 * @param pem - the uploaded PEM text.
 * @param wrongName - why a certificate with this CN won't do, or undefined.
 */
export async function checkClientCertificate(
  pem: string,
  wrongName: (cn: string | undefined) => string | undefined,
): Promise<CertCheckResult> {
  /** A refusal with status 400. */
  const bad = (reason: string): CertCheckResult => ({
    ok: false,
    status: 400,
    reason,
  });
  if (typeof pem !== "string" || !pem.trim())
    return bad("certificate is required");
  if (/PRIVATE KEY/.test(pem))
    return bad(
      "that file holds a private key; upload only the .crt (the key stays with the person)",
    );
  const blocks =
    pem.match(
      /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
    ) ?? [];
  if (blocks.length !== 1)
    return bad("upload exactly one PEM certificate (the .crt)");

  let cert: X509Certificate;
  try {
    cert = new X509Certificate(blocks[0]);
  } catch {
    return bad("that isn't a readable X.509 certificate");
  }

  // Rechecked on every enrollment: the CA may have just changed its files.
  const issuer = issuerOf(cert, issuers(undefined, true));
  if (issuer?.role !== "users") return bad("not issued by the RUDRM user CA");
  if (cert.ca) return bad("that's a CA certificate, not a person's");
  if (!(cert.keyUsage ?? []).includes(CLIENT_AUTH))
    return bad("not a client-authentication certificate");

  const now = Date.now();
  const notBefore = new Date(cert.validFrom);
  const notAfter = new Date(cert.validTo);
  if (now < notBefore.getTime()) return bad("the certificate isn't valid yet");
  if (now > notAfter.getTime()) return bad("the certificate has expired");

  const wrong = wrongName(commonName(cert.subject));
  if (wrong) return bad(wrong);
  const revocation = revocationOf(issuer, cert.serialNumber, true);
  if (revocation === "revoked")
    return bad("the certificate is on the CA's revocation list");
  if (revocation === "unavailable")
    return bad("that CA's revocation list is missing or out of date");

  const fingerprintSha256 = cert.fingerprint256.replace(/:/g, "").toUpperCase();
  const [existing] = await db
    .select({ id: certs.id })
    .from(certs)
    .where(eq(certs.fingerprintSha256, fingerprintSha256))
    .limit(1);
  if (existing)
    return {
      ok: false,
      status: 409,
      reason: "that certificate is already enrolled",
    };
  // Serials are unique per CA; a clash means a row left over from an earlier
  // PKI build (make-pki.sh restarts serials at 1000).
  const [sameSerial] = await db
    .select({ id: certs.id })
    .from(certs)
    .where(
      and(
        eq(certs.hierarchy, "classical"),
        eq(certs.issuer, issuer.id),
        eq(certs.serialNumber, cert.serialNumber),
      ),
    )
    .limit(1);
  if (sameSerial)
    return {
      ok: false,
      status: 409,
      reason: `serial ${cert.serialNumber} is already enrolled for another certificate (left from an earlier PKI build?)`,
    };

  return {
    ok: true,
    info: {
      issuer: issuer.id,
      fingerprintSha256,
      serialNumber: cert.serialNumber,
      subject: cert.subject.replace(/\n/g, ", "),
      notBefore,
      notAfter,
      publicKeySpkiDer: cert.publicKey
        .export({ type: "spki", format: "der" })
        .toString("base64"),
    },
  };
}
