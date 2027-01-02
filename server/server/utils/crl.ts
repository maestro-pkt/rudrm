/**
 * @module utils/crl
 * CRL checks and reload for client-cert revocation (utils/trust.ts and
 * utils/cert-standing.ts, for sign-in, enrollment, the recipient rule and the
 * certificate lists); utils/crl-parse.ts decodes the file. The file is
 * rechecked at most every CRL_RECHECK_MS (2 s by default) and reloaded when it
 * changes, so a newly issued CRL takes effect within seconds without a restart
 * (T-08); older CRL numbers are rejected and
 * a failed reload keeps the last good set, unless it has passed nextUpdate
 * (then it fails closed). With an issuer cert the CRL must verify and be in date.
 */
import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { decodeCrl, signedBy } from "./crl-parse.ts";

/** The set of revoked certificate serials (uppercase hex) for one hierarchy. */
export type RevokedSet = Set<string>;

/** One parsed CRL: revoked serials plus bookkeeping for freshness/rollback checks. */
type ParsedCrl = {
  serials: RevokedSet;
  crlNumber?: bigint;
  nextUpdate?: number;
};

/**
 * Reads the file once, so what was verified is what gets used.
 *
 * With `issuerCert` (the CA that issues the leaf certificates), the CRL must be
 * signed by it and not be past its nextUpdate, or this throws. A CRL arrives
 * as a file that a company CA's sync job may have fetched over plain HTTP, and
 * an unsigned swap for an empty one would un-revoke everyone. Not used for the
 * PQ hierarchy: the container's openssl can't read ML-DSA keys, and that CRL
 * is only ever written by make-pki.sh on this host.
 * Called by: currentRevokedSerials().
 * @param crlPath - the CRL file to read.
 * @param issuerCert - when set, the CA cert the CRL must be signed by; also requires a CRL number and an unpassed nextUpdate.
 * @returns the parsed CRL (serials, optional number/nextUpdate).
 * @throws when the file is unreadable/unparseable, unsigned/expired (with issuerCert), or lacks a CRL number (with issuerCert).
 */
function readCrl(crlPath: string, issuerCert?: string): ParsedCrl {
  const crl = decodeCrl(readFileSync(crlPath));
  const { serials, crlNumber, nextUpdate } = crl;
  if (issuerCert) {
    const signed =
      signedBy(crl, new X509Certificate(readFileSync(issuerCert))) ??
      opensslVerifies(crl.der, issuerCert);
    if (!signed) throw new Error(`${crlPath} is not signed by ${issuerCert}`);
    if (nextUpdate === undefined || nextUpdate < Date.now()) {
      throw new Error(
        `${crlPath} is past its nextUpdate (or has none); issue a new CRL`,
      );
    }
    if (crlNumber === undefined)
      throw new Error(
        `${crlPath} has no CRL number, so an old one can't be told from a new one`,
      );
  }
  return { serials, crlNumber, nextUpdate };
}

/**
 * For signature algorithms that `signedBy` doesn't know, such as RSA-PSS.
 * Called by: readCrl().
 * @param der - the CRL.
 * @param issuerCert - path of the CA certificate.
 */
function opensslVerifies(der: Buffer, issuerCert: string): boolean {
  // `openssl crl -verify` exits 0 even when the signature is wrong; only its text says.
  const v = spawnSync(
    "openssl",
    ["crl", "-inform", "DER", "-CAfile", issuerCert, "-verify", "-noout"],
    { input: der, encoding: "utf8" },
  );
  return v.status === 0 && /^verify OK$/m.test(`${v.stdout}\n${v.stderr}`);
}

/**
 * Whether `serialNumber` is in `revoked` (comparison is case-insensitive).
 * Called by: revocationOf() in utils/trust.ts, certStanding() in utils/cert-standing.ts and
 * issuedBy() in middleware/mtls.ts.
 * @param serialNumber - the certificate serial (hex).
 * @param revoked - the current revoked set.
 */
export function isRevoked(serialNumber: string, revoked: RevokedSet): boolean {
  return revoked.has(serialNumber.toUpperCase());
}

/** How long a loaded CRL is used without looking at the file again (CRL_RECHECK_MS). */
const CRL_RECHECK_MS = Number(process.env.CRL_RECHECK_MS ?? 2000);
/** The list in use for each CRL file, with the state of the file it was read from. */
const cache = new Map<
  string,
  {
    checkedAt: number;
    mtimeMs: number;
    size: number;
    serials: RevokedSet;
    crlNumber?: bigint;
    nextUpdate?: number;
  }
>();

/**
 * The revoked serials in `crlPath`, reloaded when the file's mtime or size
 * changes; the file is stat()ed at most once per CRL_RECHECK_MS, or on every
 * call with `recheck` (enrollment, which must see a revocation at once). If a reload
 * fails (e.g. the file is mid-write, the signature doesn't verify, or its CRL
 * number is lower than the one in use - an old CRL put back), the last good set
 * is kept and the reload is retried on the next check. With `issuerCert`, once
 * that set is past its nextUpdate it is no longer served and this throws.
 * Called by: revocationOf() in utils/trust.ts (verified, per issuer) and pqRevokedSerials() in
 * utils/cert-standing.ts (unverified).
 * @param crlPath - the CRL file to read.
 * @param issuerCert - when set, CRLs must verify against it and an expired cached set fails closed.
 * @param now - current time in ms (injectable for tests).
 * @param recheck - look at the file now, even within CRL_RECHECK_MS.
 * @returns the current revoked serial set.
 * @throws when there is no good cached set (or it has expired under issuerCert) and a reload fails.
 */
export function currentRevokedSerials(
  crlPath: string,
  issuerCert?: string,
  now = Date.now(),
  recheck = false,
): RevokedSet {
  const hit = cache.get(crlPath);
  if (hit && !recheck && now - hit.checkedAt < CRL_RECHECK_MS)
    return hit.serials;
  const expired = Boolean(
    issuerCert && hit?.nextUpdate !== undefined && now > hit.nextUpdate,
  );
  try {
    // Before the read: if the file is replaced in between, the older stamp makes the next check
    // reload it.
    const st = statSync(crlPath);
    if (hit && st.mtimeMs === hit.mtimeMs && st.size === hit.size) {
      if (expired)
        throw new Error(`${crlPath} is past its nextUpdate; issue a new CRL`);
      hit.checkedAt = now;
      return hit.serials;
    }
    const crl = readCrl(crlPath, issuerCert);
    if (
      hit?.crlNumber !== undefined &&
      crl.crlNumber !== undefined &&
      crl.crlNumber < hit.crlNumber
    ) {
      throw new Error(
        `CRL number ${crl.crlNumber} is older than ${hit.crlNumber} already in use`,
      );
    }
    cache.set(crlPath, {
      checkedAt: now,
      mtimeMs: st.mtimeMs,
      size: st.size,
      ...crl,
    });
    if (hit)
      console.log(`[crl] reloaded ${crlPath}: ${crl.serials.size} revoked`);
    return crl.serials;
  } catch (err) {
    if (!hit || expired) throw err; // no good copy (or it ran out): fail closed
    console.warn(
      `[crl] reload of ${crlPath} failed, keeping the previous list: ${(err as Error).message}`,
    );
    hit.checkedAt = now;
    return hit.serials;
  }
}
