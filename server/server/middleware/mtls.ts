import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TLSSocket, PeerCertificate } from "node:tls";
/**
 * @module middleware/mtls
 * Client-certificate enforcement on every request (the app layer, because
 * server/server.mjs sets rejectUnauthorized=false at the TLS layer so failures
 * become a proper 401, not a dropped connection). Maps the cert's SHA-256
 * fingerprint to an enrolled user/device, checks the issuer and its CRL
 * (utils/trust.ts and utils/crl.ts, reread on change), and sets event.context.mtls for routes
 * (utils/auth.ts on top of it). Exemptions are exact: device-signed paths
 * (attestation/enrollment, authenticated in utils/device-auth.ts) and public
 * paths (/, /favicon.ico, /api/session, /_nuxt/*) carry no data or keys.
 * Routes and utils import the MtlsContext type from here.
 */
import {
  defineEventHandler,
  createError,
  getRequestHeader,
  setResponseHeader,
  type H3Event,
} from "h3";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { certs, users } from "../db/schema";
import { isRevoked } from "../utils/crl";
import { demoEnroll } from "../utils/demo-enroll";
import { tokenAccess, type ViaService } from "../utils/oauth";
import { acceptInvitation } from "../utils/invitations";
import { issuerOf, revocationOf } from "../utils/trust";
import { pqRevokedSerials } from "../utils/cert-standing";

/** The PKI folder: PKI_OUT in the containers, the checkout's pki/out in development. */
const PKI_OUT = process.env.PKI_OUT ?? join(process.cwd(), "..", "pki", "out");

/** The identity mtls.ts established for a request: hierarchy + cert fingerprint, with userId (browser) or deviceId (agent). */
export type MtlsContext =
  | {
      hierarchy: "classical" | "pq";
      fingerprint: string;
      ownerType: "user";
      userId: string;
      viaService?: ViaService;
    }
  | {
      hierarchy: "classical" | "pq";
      fingerprint: string;
      ownerType: "service";
      serviceId: string;
    }
  | {
      hierarchy: "classical" | "pq";
      fingerprint: string;
      ownerType: "device";
      deviceId: string;
    };

// The PQ intermediate is read once, at first use (npm run dev has no PKI); a
// rebuilt PKI needs a restart. The browser-facing issuers come from the trust
// directory and can change at any time (utils/trust.ts).
let pqIntermediate: X509Certificate | undefined;

/** Why the client cert can't be accepted on its issuer's say, or what it is. */
type Issued =
  | { ok: true; hierarchy: "classical" | "pq" }
  | { ok: false; reason: string };

/**
 * Which issuer signed a client cert (by certificate, not by CN, so CAs can
 * carry any name), that it is one for people or the PQ one, and that the cert
 * isn't on that issuer's CRL. The TLS layer's chain check doesn't say either:
 * any CA under the same root passes it, and it never consults a CRL.
 * Called by: checkClientCert().
 * @param peer - the peer certificate from the TLS socket.
 * @returns the hierarchy, or the reason for refusal.
 */
function issuedBy(peer: PeerCertificate): Issued {
  const cert = new X509Certificate(peer.raw);
  const issuer = issuerOf(cert);
  if (issuer) {
    if (issuer.role !== "users")
      return { ok: false, reason: "client certificate is not from a user CA" };
    const state = revocationOf(issuer, cert.serialNumber);
    if (state === "revoked")
      return { ok: false, reason: "client certificate revoked" };
    if (state === "unavailable")
      return {
        ok: false,
        reason: "the issuer's revocation list is missing or out of date",
      };
    return { ok: true, hierarchy: "classical" };
  }
  pqIntermediate ??= new X509Certificate(
    readFileSync(join(PKI_OUT, "pq", "intermediate", "intermediate.crt")),
  );
  if (!cert.checkIssued(pqIntermediate))
    return { ok: false, reason: "client certificate issuer not recognized" };
  if (isRevoked(cert.serialNumber, pqRevokedSerials()))
    return { ok: false, reason: "client certificate revoked" };
  return { ok: true, hierarchy: "pq" };
}

// Device attestation is the one deliberate exception to "every request
// needs a TLS-layer client cert": a real Rust rudrm-agent uses rustls, which
// cannot present an ML-DSA client certificate (verified directly against
// this repo's own device cert - see CLAUDE.md "Tier E device attestation").
// These routes authenticate the device at the *application* layer instead
// (utils/device-auth.ts: a single-use nonce signed with the device's ML-DSA
// key, verified against its enrolled public key) and must never be relaxed
// further than that. Exact paths, not a prefix. The clip routes
// (/api/clip/{pending,redeem,read,lease}) are device-signed too, but since
// 2026-12-10 they also need the person's own (ECDSA) client cert, which
// rudrm-agent takes from the Windows certificate store: mTLS says who, the
// device signature says which machine.
const DEVICE_SIGNED_PATHS = new Set([
  "/api/attest",
  "/api/attest/nonce",
  "/api/attest/boot",
  // A new machine has no identity yet; utils/enrollment.ts checks its key signatures.
  "/api/enroll",
  "/api/enroll/nonce",
  "/api/enroll/challenge",
]);

/**
 * Whether `url` (query stripped, trailing slashes trimmed) is an exact device-signed path.
 * Called by: the middleware below.
 */
function isDeviceSignedPath(url: string): boolean {
  return DEVICE_SIGNED_PATHS.has((url.split("?")[0] ?? "").replace(/\/+$/, ""));
}

// Public paths: the landing page and the build assets it loads. Everything
// under /_nuxt/ is the same compiled client code for every visitor - no
// content, keys or user data - so it needs no cert. The landing page itself
// only shows what /api/session reports. Every other path, page or API,
// still requires an enrolled, unrevoked client cert.
const PUBLIC_PATHS = new Set([
  "/",
  "/favicon.ico",
  "/api/session",
  "/.well-known/oauth-authorization-server",
]);
const PUBLIC_PREFIXES = ["/_nuxt/"];

/**
 * Whether `path` needs no certificate at all (landing page, its assets, /api/session).
 * Called by: the middleware below.
 */
function isPublicPath(path: string): boolean {
  return (
    PUBLIC_PATHS.has(path) || PUBLIC_PREFIXES.some((p) => path.startsWith(p))
  );
}

/** checkClientCert's outcome: the mapped identity, or why the cert failed (for a 401 / the session page). */
export type CertCheck =
  | { ok: true; context: MtlsContext }
  | { ok: false; reason: string };

/**
 * Every client-cert check, as a result instead of a thrown 401. (async DB lookup)
 * Checks: a peer cert was presented and chains (TLS layer, rejectUnauthorized
 * off in server.mjs so this can answer), a users or PQ issuer, serial not on
 * that issuer's CRL, and fingerprint enrolled for an active owner.
 * It may enroll the person first, if they were invited (utils/invitations.ts) or for a public demo
 * (utils/demo-enroll.ts).
 * Called by: the middleware below.
 * @param socket - the request's TLS socket.
 * @returns the identity, or the reason for refusal.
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
    return {
      ok: false,
      reason: `client certificate not trusted: ${socket.authorizationError ?? "unknown error"}`,
    };
  }

  const issued = issuedBy(cert);
  if (!issued.ok) return issued;
  const { hierarchy } = issued;

  const fingerprint = cert.fingerprint256.replace(/:/g, "").toUpperCase();
  /** The certs row for this certificate, if any. Called by: the two lookups below. */
  const enrolled = () =>
    db
      .select()
      .from(certs)
      .where(eq(certs.fingerprintSha256, fingerprint))
      .limit(1);
  let [certRow] = await enrolled();
  if (!certRow && hierarchy === "classical") {
    await demoEnroll(new X509Certificate(cert.raw));
    await acceptInvitation(new X509Certificate(cert.raw));
    [certRow] = await enrolled();
  }
  if (!certRow || certRow.revokedAt)
    return { ok: false, reason: "client certificate not enrolled" };

  if (certRow.ownerType === "service") {
    return {
      ok: true,
      context: {
        hierarchy,
        fingerprint,
        ownerType: "service",
        serviceId: certRow.ownerId,
      },
    };
  }
  if (certRow.ownerType === "user") {
    const [userRow] = await db
      .select()
      .from(users)
      .where(eq(users.id, certRow.ownerId))
      .limit(1);
    if (!userRow || userRow.status !== "active")
      return { ok: false, reason: "user not active" };
    return {
      ok: true,
      context: {
        hierarchy,
        fingerprint,
        ownerType: "user",
        userId: userRow.id,
      },
    };
  }
  return {
    ok: true,
    context: {
      hierarchy,
      fingerprint,
      ownerType: "device",
      deviceId: certRow.ownerId,
    },
  };
}

/** A service's own endpoints, where its certificate is enough (they check the service themselves). */
const SERVICE_PATHS = new Set(["/oauth/token", "/oauth/revoke"]);

/**
 * A service certificate opens its own endpoints, and API routes only with a person's access token
 * (utils/oauth.ts): the request then runs as that person, narrowed by `viaService`. Anything else
 * is refused, so a route that forgets to check the owner type is still closed.
 * Called by: the middleware below.
 */
async function admitService(
  event: H3Event,
  path: string,
  context: Extract<MtlsContext, { ownerType: "service" }>,
) {
  const route = path.replace(/\/+$/, "") || "/";
  if (SERVICE_PATHS.has(route)) {
    event.context.mtls = context;
    return;
  }
  if (isPublicPath(path)) {
    event.context.mtlsFailure =
      "this is a service certificate, not a user certificate";
    return;
  }
  const access = await tokenAccess(
    context,
    event.method,
    route,
    getRequestHeader(event, "authorization"),
  );
  if (!access.ok) {
    setResponseHeader(
      event,
      "WWW-Authenticate",
      `Bearer error="${access.error}"`,
    );
    event.context.mtlsRejection = access.reason;
    throw createError({
      statusCode: access.status,
      statusMessage: access.reason,
    });
  }
  const { hierarchy, fingerprint } = context;
  event.context.mtls = {
    hierarchy,
    fingerprint,
    ownerType: "user",
    userId: access.userId,
    viaService: access.viaService,
  };
}

/**
 * Middleware: authenticates the client cert (401 on failure), except device-signed/public paths and
 * Nuxt's internal error render (see module note).
 * Called by: Nitro, for each request.
 */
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
  if (
    path.startsWith("/__nuxt_error") &&
    typeof socket.getPeerCertificate !== "function"
  ) {
    return;
  }

  const check = await checkClientCert(socket);
  if (check.ok && check.context.ownerType === "service") {
    await admitService(event, path, check.context);
    return;
  }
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
