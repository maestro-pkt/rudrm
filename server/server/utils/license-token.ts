import { verifyMlDsa87 } from "./pqc";
import { licenseVerifyKey, signWithLicenseKey } from "./license-signer";

/**
 * @module utils/license-token
 * JWS-style compact tokens signed with ML-DSA-87 (plan.md §2): licenses,
 * clip grants and attestation tokens. Format:
 * base64url(header).base64url(payload).base64url(signature), signed over the
 * ASCII bytes of the first two parts. Licenses are bound to the requesting
 * cert (cnf.x5t#S256) and clip licenses also to the redeeming device
 * (cnf["dev#S256"]); signing/verification keys live in utils/license-signer.ts.
 * Used by api/license.post.ts, api/clip.post.ts, utils/clip-issue.ts and utils/tier-e.ts.
 */

/** A signed license's claims: who may do what, bound to one cert (and, for clips, one device), with its validity window. */
export interface LicensePayload {
  licenseId: string;
  contentId: string;
  userId: string;
  tier: "E" | "D";
  rights: {
    canView: boolean;
    canClipWord: boolean;
    canClipPpt: boolean;
    canClipOutlook: boolean;
    canShare: boolean;
    canShareWhole: boolean;
  };
  // Channel binding (plan.md §2): SHA-256 of the client cert this license
  // is bound to. A lease request presenting any other cert is rejected.
  // Clip licenses also name the device that redeemed them ("dev#S256", the
  // SHA-256 of the device's public key); only that machine can lease for them.
  cnf: { "x5t#S256": string; "dev#S256"?: string };
  notBefore: string;
  notAfter: string;
  issuedAt: string;
  expiresAt: string;
}

// ClipGrant (plan.md §6 "Clip to Word / PowerPoint"): user, cert binding,
// target app, range, expiry <= the content's notAfter, single-use nonce.
/** A single-use clip grant's claims: user + cert binding, target app, segment/character range, nonce, expiry. */
export interface ClipGrantPayload {
  grantId: string;
  contentId: string;
  userId: string;
  tier: "E" | "D";
  targetApp: "word" | "ppt";
  // startOffset/endOffset (a snippet): UTF-16 code units into the first and
  // last segment's text, end exclusive. Absent: whole segments.
  range:
    | { kind: "whole" }
    | {
        kind: "range";
        startIndex: number;
        endIndex: number;
        startOffset?: number;
        endOffset?: number;
      };
  cnf: { "x5t#S256": string };
  nonce: string;
  issuedAt: string;
  expiresAt: string;
}

/**
 * Signs a compact token of the given `typ` (async: the signer may be in a KMS).
 * Called by: signLicense(), signClipGrant() and signAttestation().
 * @param typ - the header typ distinguishing license / clip-grant / attestation.
 * @param payload - the JSON claims.
 * @returns header.payload.signature, base64url parts.
 */
async function signCompact(typ: string, payload: unknown): Promise<string> {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: "ML-DSA-87", typ }),
  ).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
  const signature = (await signWithLicenseKey(signingInput)).toString(
    "base64url",
  );
  return `${headerB64}.${payloadB64}.${signature}`;
}

/**
 * Signs a license token (typ DRM-LICENSE). Async.
 * Called by: api/license.post.ts, and issueClip() in utils/clip-issue.ts.
 * @param payload - the claims.
 */
export function signLicense(payload: LicensePayload): Promise<string> {
  return signCompact("DRM-LICENSE", payload);
}

/**
 * Signs a single-use clip grant (typ DRM-CLIP-GRANT). Async.
 * Called by: api/clip.post.ts.
 * @param payload - the claims.
 */
export function signClipGrant(payload: ClipGrantPayload): Promise<string> {
  return signCompact("DRM-CLIP-GRANT", payload);
}

/** Device attestation (threat model T-01): a short-lived, signed statement
 * that `deviceId` proved possession of its key. */
export interface AttestationPayload {
  jti: string;
  deviceId: string;
  // SHA-256 of the device's public key
  cnf: { "x5t#S256": string };
  // Whether the device also signed with a TPM-held key (utils/device-auth.ts).
  keyStorage: "tpm" | "software";
  iat: string;
  exp: string;
}

/**
 * Signs an attestation token (typ DRM-ATTESTATION). Async.
 * Called by: issueAttestationToken() in utils/tier-e.ts.
 * @param payload - the claims.
 */
export function signAttestation(payload: AttestationPayload): Promise<string> {
  return signCompact("DRM-ATTESTATION", payload);
}

/**
 * Verifies the signature and the header's typ; returns the payload.
 * Called by: requireDeviceAttestation() in utils/tier-e.ts.
 * @param token - the compact token string.
 * @param typ - the expected header typ.
 * @returns the claims, unchecked beyond the signature: the caller checks the expiry.
 * @throws on a malformed token, wrong alg/typ, or a bad signature.
 */
export function verifyCompact<T>(token: string, typ: string): T {
  const parts = String(token).split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(
    Buffer.from(headerB64, "base64url").toString("utf8"),
  );
  if (header.alg !== "ML-DSA-87" || header.typ !== typ)
    throw new Error("wrong token type");
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
  if (
    !verifyMlDsa87(
      licenseVerifyKey(),
      signingInput,
      Buffer.from(sigB64, "base64url"),
    )
  ) {
    throw new Error("token signature invalid");
  }
  return JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as T;
}

/**
 * Verifies a license token's ML-DSA-87 signature (alg only; no typ check - see verifyCompact).
 * Called only by unit tests: the server looks a license up in its table instead.
 * @param token - the compact token string.
 * @returns the claims.
 * @throws on a malformed token, unsupported alg, or a bad signature.
 */
export function verifyLicenseToken(token: string): LicensePayload {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed license token");
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(
    Buffer.from(headerB64, "base64url").toString("utf8"),
  );
  if (header.alg !== "ML-DSA-87")
    throw new Error(`unsupported license alg: ${header.alg}`);

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
  const signature = Buffer.from(sigB64, "base64url");
  if (!verifyMlDsa87(licenseVerifyKey(), signingInput, signature)) {
    throw new Error("license signature invalid");
  }

  return JSON.parse(
    Buffer.from(payloadB64, "base64url").toString("utf8"),
  ) as LicensePayload;
}
