import { createPublicKey, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { certs } from "../db/schema.ts";
import { isRevoked, loadRevokedSerials } from "./crl.ts";
import type { CertCheckResult } from "./user-certs.ts";

// Enrolling a device certificate that pki/device-pki.sh issued from the
// ML-DSA key the machine made itself (rudrm-agent enroll). Like user
// certificates, the server holds no CA key and only checks what an admin
// uploads: our PQ CA, this device name, in date, not revoked, ML-DSA-65.

const PKI_OUT = process.env.PKI_OUT ?? join(process.cwd(), "..", "pki", "out");
const CLIENT_AUTH = "1.3.6.1.5.5.7.3.2";

export const DEVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export async function checkDeviceCertificate(pem: string, name: string): Promise<CertCheckResult> {
  const bad = (reason: string): CertCheckResult => ({ ok: false, status: 400, reason });
  if (typeof pem !== "string" || !pem.trim()) return bad("certPem is required");
  if (/PRIVATE KEY/.test(pem)) return bad("that file holds a private key; upload only the certificate");
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (blocks.length !== 1) return bad("upload exactly one PEM certificate (the .crt from device-pki)");

  let cert: X509Certificate;
  try {
    cert = new X509Certificate(blocks[0]);
  } catch {
    return bad("that isn't a readable X.509 certificate");
  }

  const dir = join(PKI_OUT, "pq", "intermediate");
  const issuer = new X509Certificate(readFileSync(join(dir, "intermediate.crt")));
  if (!cert.checkIssued(issuer) || !cert.verify(issuer.publicKey)) return bad("not issued by the RUDRM PQ intermediate");
  if (cert.ca) return bad("that's a CA certificate, not a device's");
  if (!(cert.keyUsage ?? []).includes(CLIENT_AUTH)) return bad("not a client-authentication certificate");
  if (cert.publicKey.asymmetricKeyType !== "ml-dsa-65") return bad("the device key must be ML-DSA-65");

  const now = Date.now();
  const notBefore = new Date(cert.validFrom);
  const notAfter = new Date(cert.validTo);
  if (now < notBefore.getTime()) return bad("the certificate isn't valid yet");
  if (now > notAfter.getTime()) return bad("the certificate has expired");

  const cn = cert.subject.split("\n").find((l) => l.startsWith("CN="))?.slice(3);
  if (cn !== name) return bad(`the certificate is for ${cn ?? "no one"}, not ${name}`);
  if (isRevoked(cert.serialNumber, loadRevokedSerials(join(dir, "intermediate.crl")))) {
    return bad("the certificate is on the CA's revocation list");
  }

  const fingerprintSha256 = cert.fingerprint256.replace(/:/g, "").toUpperCase();
  const [existing] = await db.select({ id: certs.id }).from(certs).where(eq(certs.fingerprintSha256, fingerprintSha256)).limit(1);
  if (existing) return { ok: false, status: 409, reason: "that certificate is already enrolled" };
  const [sameSerial] = await db.select({ id: certs.id }).from(certs)
    .where(and(eq(certs.hierarchy, "pq"), eq(certs.serialNumber, cert.serialNumber))).limit(1);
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

/** The TPM half of a device key: base64 DER SubjectPublicKeyInfo, ECDSA P-256. */
export function isP256Spki(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(value, "base64"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
  } catch {
    return false;
  }
}
