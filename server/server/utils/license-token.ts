import { verifyMlDsa65 } from "./pqc";
import { licenseVerifyKey, signWithLicenseKey } from "./license-signer";

// JWS-style compact license (plan.md §2: "ML-DSA-65 signatures (JWS-style
// compact form with alg: ML-DSA-65)"). Format: base64url(header) +
// "." + base64url(payload) + "." + base64url(signature), where the
// signing input is the UTF-8 bytes of the first two parts joined by ".".
export interface LicensePayload {
  licenseId: string;
  contentId: string;
  userId: string;
  tier: "E" | "D";
  rights: {
    canView: boolean;
    canClipWord: boolean;
    canClipPpt: boolean;
    canShare: boolean;
    canShareWhole: boolean;
  };
  // Channel binding (plan.md §2): SHA-256 of the client cert this license
  // is bound to. A lease request presenting any other cert is rejected.
  // Clip licenses also name the device that redeemed them ("dev#S256", the
  // device cert's SHA-256); only that machine can lease for them.
  cnf: { "x5t#S256": string; "dev#S256"?: string };
  notBefore: string;
  notAfter: string;
  issuedAt: string;
  expiresAt: string;
}

// ClipGrant (plan.md §6 "Clip to Word / PowerPoint"): user, cert binding,
// target app, range, expiry <= the content's notAfter, single-use nonce.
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
    | { kind: "range"; startIndex: number; endIndex: number; startOffset?: number; endOffset?: number };
  cnf: { "x5t#S256": string };
  nonce: string;
  issuedAt: string;
  expiresAt: string;
}

async function signCompact(typ: string, payload: unknown): Promise<string> {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "ML-DSA-65", typ })).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
  const signature = (await signWithLicenseKey(signingInput)).toString("base64url");
  return `${headerB64}.${payloadB64}.${signature}`;
}

export function signLicense(payload: LicensePayload): Promise<string> {
  return signCompact("DRM-LICENSE", payload);
}

export function signClipGrant(payload: ClipGrantPayload): Promise<string> {
  return signCompact("DRM-CLIP-GRANT", payload);
}

/** Device attestation (threat model T-01): a short-lived, signed statement
 * that `deviceId`, owned by `userId`, proved possession of its key. */
export interface AttestationPayload {
  jti: string;
  deviceId: string;
  userId: string;
  // the device cert's fingerprint
  cnf: { "x5t#S256": string };
  // Whether the device also signed with a TPM-held key (utils/device-auth.ts).
  keyStorage: "tpm" | "software";
  iat: string;
  exp: string;
}

export function signAttestation(payload: AttestationPayload): Promise<string> {
  return signCompact("DRM-ATTESTATION", payload);
}

/** Verifies the signature and the header's typ; returns the payload. */
export function verifyCompact<T>(token: string, typ: string): T {
  const parts = String(token).split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
  if (header.alg !== "ML-DSA-65" || header.typ !== typ) throw new Error("wrong token type");
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
  if (!verifyMlDsa65(licenseVerifyKey(), signingInput, Buffer.from(sigB64, "base64url"))) {
    throw new Error("token signature invalid");
  }
  return JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as T;
}

export function verifyLicenseToken(token: string): LicensePayload {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed license token");
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
  if (header.alg !== "ML-DSA-65") throw new Error(`unsupported license alg: ${header.alg}`);

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
  const signature = Buffer.from(sigB64, "base64url");
  if (!verifyMlDsa65(licenseVerifyKey(), signingInput, signature)) {
    throw new Error("license signature invalid");
  }

  return JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as LicensePayload;
}
