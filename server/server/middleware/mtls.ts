import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TLSSocket, PeerCertificate } from "node:tls";
/**
 * @module middleware/mtls
 * Client-certificate enforcement on every request (the app layer, because
 * server/server.mjs sets rejectUnauthorized=false at the TLS layer so failures
 * become a proper 401, not a dropped connection). Maps the cert's SHA-256
 * fingerprint to an enrolled user/device, checks hierarchy + CRL revocation
 * (utils/crl.ts, reread on change), and sets event.context.mtls for routes
 * (utils/auth.ts on top of it). Exemptions are exact: device-signed paths
 * (attestation/enrollment, authenticated in utils/device-auth.ts) and public
 * paths (/, /favicon.ico, /api/session, /_nuxt/*) carry no data or keys.
 */
import { defineEventHandler, createError } from "h3";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { certs, users } from "../db/schema";
import { currentRevokedSerials, isRevoked, type RevokedSet } from "../utils/crl";

const PKI_OUT = process.env.PKI_OUT ?? join(process.cwd(), "..", "pki", "out");

/** The identity mtls.ts established for a request: hierarchy + cert fingerprint, with userId (browser) or deviceId (agent). */
export type MtlsContext =
  | { hierarchy: "classical" | "pq"; fingerprint: string; ownerType: "user"; userId: string }
  | { hierarchy: "classical" | "pq"; fingerprint: string; ownerType: "device"; deviceId: string };

// Revocation is re-checked against the CRL file here rather than trusted
// from the TLS handshake alone (Node's chain validation never consults a
// CRL; it only checks the cert signs up the chain to one of `ca`). The CRL
// is reread whenever the file changes (utils/crl.ts, threat model T-08).
/**
 * The CRL-revoked serials per hierarchy (utils/recipients.ts uses them too).
 * @returns the classical + PQ revoked sets (reread on CRL change, utils/crl.ts).
 */
export function revokedSerials(): { classical: RevokedSet; pq: RevokedSet } {
  return {
    classical: currentRevokedSerials(join(PKI_OUT, "classical", "intermediate", "intermediate.crl"), join(PKI_OUT, "classical", "intermediate", "intermediate.crt")),
    pq: currentRevokedSerials(join(PKI_OUT, "pq", "intermediate", "intermediate.crl")),
  };
}

// Which hierarchy issued a client cert: the one whose intermediate certificate
// (PKI_OUT/<hierarchy>/intermediate/intermediate.crt) it names as issuer and
// key identifier. By certificate, not by CN, so the CAs can carry any name -
// another test PKI (site/install/example-separate-pki.md) or a company's own
// CA (example-enterprise-pki.md). The TLS layer has already checked the
// signature chain; this only says which of the two it was. Read at first use
// (npm run dev has no PKI) and kept; a rebuilt PKI needs a restart anyway.
let intermediates: { classical: X509Certificate; pq: X509Certificate } | undefined;

/**
 * Which hierarchy issued a client cert, by issuer + key identifier (not CN).
 * Intermediates are read once at first use; a rebuilt PKI needs a restart.
 * @param cert - the peer certificate from the TLS socket.
 */
function hierarchyFor(cert: PeerCertificate): "classical" | "pq" | undefined {
  intermediates ??= {
    classical: new X509Certificate(readFileSync(join(PKI_OUT, "classical", "intermediate", "intermediate.crt"))),
    pq: new X509Certificate(readFileSync(join(PKI_OUT, "pq", "intermediate", "intermediate.crt"))),
  };
  const leaf = new X509Certificate(cert.raw);
  if (leaf.checkIssued(intermediates.classical)) return "classical";
  if (leaf.checkIssued(intermediates.pq)) return "pq";
  return undefined;
}

// Device attestation is the one deliberate exception to "every request
// needs a TLS-layer client cert": a real Rust rudrm-agent uses rustls, which
// cannot present an ML-DSA client certificate (verified directly against
// this repo's own device cert - see CLAUDE.md "Tier E device attestation").
// These routes authenticate the device at the *application* layer instead
// (utils/device-auth.ts: a single-use nonce signed with the device's ML-DSA
// key, verified against its enrolled public key) and must never be relaxed
// further than that. Exact paths, not a prefix. The clip routes
// (/api/clip/{pending,redeem,lease}) are device-signed too, but since
// 2026-12-10 they also need the person's own (ECDSA) client cert, which
// rudrm-agent takes from the Windows certificate store: mTLS says who, the
// device signature says which machine.
const DEVICE_SIGNED_PATHS = new Set([
  "/api/attest",
  "/api/attest/nonce", "/api/attest/boot",
  // A new machine has no identity yet; utils/enrollment.ts checks its key signatures.
  "/api/enroll",
  "/api/enroll/nonce",
  "/api/enroll/challenge",
]);

/** Whether `url` (query stripped, trailing slashes trimmed) is an exact device-signed path. */
function isDeviceSignedPath(url: string): boolean {
  return DEVICE_SIGNED_PATHS.has((url.split("?")[0] ?? "").replace(/\/+$/, ""));
}

// Public paths: the landing page and the build assets it loads. Everything
// under /_nuxt/ is the same compiled client code for every visitor - no
// content, keys or user data - so it needs no cert. The landing page itself
// only shows what /api/session reports. Every other path, page or API,
// still requires an enrolled, unrevoked client cert.
const PUBLIC_PATHS = new Set(["/", "/favicon.ico", "/api/session"]);
const PUBLIC_PREFIXES = ["/_nuxt/"];

/** Whether `path` needs no certificate at all (landing page, its assets, /api/session). */
function isPublicPath(path: string): boolean {
  return PUBLIC_PATHS.has(path) || PUBLIC_PREFIXES.some((p) => path.startsWith(p));
}

/** checkClientCert's outcome: the mapped identity, or why the cert failed (for a 401 / the session page). */
export type CertCheck = { ok: true; context: MtlsContext } | { ok: false; reason: string };

/**
 * Every client-cert check, as a result instead of a thrown 401. (async DB lookup)
 * Checks: a peer cert was presented and chains (TLS layer, rejectUnauthorized
 * off in server.mjs so this can answer), hierarchy, fingerprint enrolled for an
 * active owner, and serial not on the CRL.
 * @param socket - the request's TLS socket.
 */
export async function checkClientCert(socket: TLSSocket): Promise<CertCheck> {
  const cert = socket.getPeerCertificate?.(true);
  if (!cert || Object.keys(cert).length === 0) {
    return { ok: false, reason: "client certificate required" };
  }

  // requestCert is on but rejectUnauthorized is deliberately off at the TLS
  // layer (see ../../server.mjs) precisely so this check runs and returns a
  // normal 401 instead of the connection just dying before any HTTP response.
  if (!socket.authorized) {
    return { ok: false, reason: `client certificate not trusted: ${socket.authorizationError ?? "unknown error"}` };
  }

  const hierarchy = hierarchyFor(cert);
  if (!hierarchy) return { ok: false, reason: "client certificate issuer not recognized" };

  if (isRevoked(cert.serialNumber, revokedSerials()[hierarchy])) {
    return { ok: false, reason: "client certificate revoked" };
  }

  const fingerprint = cert.fingerprint256.replace(/:/g, "").toUpperCase();
  const [certRow] = await db.select().from(certs).where(eq(certs.fingerprintSha256, fingerprint)).limit(1);
  if (!certRow || certRow.revokedAt) return { ok: false, reason: "client certificate not enrolled" };

  if (certRow.ownerType === "user") {
    const [userRow] = await db.select().from(users).where(eq(users.id, certRow.ownerId)).limit(1);
    if (!userRow || userRow.status !== "active") return { ok: false, reason: "user not active" };
    return { ok: true, context: { hierarchy, fingerprint, ownerType: "user", userId: userRow.id } };
  }
  return { ok: true, context: { hierarchy, fingerprint, ownerType: "device", deviceId: certRow.ownerId } };
}

/** Middleware: authenticates the client cert (401 on failure), except device-signed/public paths and Nuxt's internal error render (see module note). */
export default defineEventHandler(async (event) => {
  const path = (event.node.req.url ?? "").split("?")[0] ?? "";
  if (isDeviceSignedPath(path)) {
    return;
  }

  const socket = event.node.req.socket as TLSSocket;

  // Nuxt renders error pages through an internal request to /__nuxt_error
  // (no network, no TLS socket). Rejecting it turned every error - e.g. a
  // 404, or this middleware's own 401 - into a bare 500. A request from the
  // network always has a TLS socket, so it can't take this branch.
  if (path.startsWith("/__nuxt_error") && typeof socket.getPeerCertificate !== "function") {
    return;
  }

  const check = await checkClientCert(socket);
  if (check.ok) {
    event.context.mtls = check.context;
    return;
  }
  if (isPublicPath(path)) {
    event.context.mtlsFailure = check.reason; // for /api/session to report
    return;
  }
  event.context.mtlsRejection = check.reason; // counted by plugins/metrics.ts
  throw createError({ statusCode: 401, statusMessage: check.reason });
});
