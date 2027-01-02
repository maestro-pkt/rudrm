/**
 * @module utils/cert-standing
 * Where an enrolled certificate stands with its CA, from the certs row alone
 * (the admin list and the recipient rule; sign-in checks the live certificate).
 */
import { join } from "node:path";
import { currentRevokedSerials, isRevoked } from "./crl.ts";
import { issuers, revocationOf } from "./trust.ts";

const PKI_OUT = process.env.PKI_OUT ?? join(process.cwd(), "..", "pki", "out");

/**
 * The PQ hierarchy's one CRL (unverified: see utils/crl.ts).
 * Called by: certStanding() here and issuedBy() in middleware/mtls.ts.
 */
export function pqRevokedSerials() {
  return currentRevokedSerials(
    join(PKI_OUT, "pq", "intermediate", "intermediate.crl"),
  );
}

/**
 * "untrusted": the row's issuer is no longer in the trust directory, or isn't
 * a users issuer. "unavailable": its CRL can't be used.
 * Called by: certState() here and hasUsableCert() in utils/recipients.ts.
 * @param row - hierarchy, issuer and serial of an enrolled certificate.
 */
export function certStanding(row: {
  hierarchy: "classical" | "pq";
  issuer: string;
  serialNumber: string;
}): "good" | "revoked" | "untrusted" | "unavailable" {
  if (row.hierarchy === "pq")
    return isRevoked(row.serialNumber, pqRevokedSerials()) ? "revoked" : "good";
  const issuer = issuers().find(
    (i) => i.id === row.issuer && i.role === "users",
  );
  return issuer ? revocationOf(issuer, row.serialNumber) : "untrusted";
}

/**
 * What a certificate list shows: revoked (here or by its CA), untrusted, unavailable, expired or valid.
 * Called by: api/admin/users/index.get.ts, api/admin/rekey.get.ts and api/me/certs.get.ts.
 * @param row - the certs row.
 */
export function certState(
  row: Parameters<typeof certStanding>[0] & {
    revokedAt: Date | null;
    notAfter: Date;
  },
) {
  const standing = row.revokedAt ? "revoked" : certStanding(row);
  if (standing !== "good") return standing;
  return new Date() > row.notAfter ? "expired" : "valid";
}
