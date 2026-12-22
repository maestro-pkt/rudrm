// TPM key attestation at enrolment (site/history/tpm-attestation-design.md):
// is this device's signing key held in a TPM from a maker the operator trusts?
// The machine asks for a challenge (MakeCredential to its endorsement key, bound
// to its attestation key), then puts the recovered secret and a TPM2_Certify of
// its device key into the enrolment request.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createError } from "h3";
import { checkEkChain } from "./ek-cert.ts";
import { makeCredential, parseAk, verifyCertify } from "./tpm.ts";

export type AttestationMode = "off" | "report" | "require";
export type Hardware = "unverified" | "verified" | "exempt";

/** DEVICE_ATTESTATION. A value nobody recognises means `require`, not "off". */
export function attestationMode(): AttestationMode {
  const value = (process.env.DEVICE_ATTESTATION ?? "").trim().toLowerCase();
  if (value === "" || value === "off") return "off";
  return value === "report" ? "report" : "require";
}

export const hardwareAllowed = (hardware: Hardware) => attestationMode() !== "require" || hardware !== "unverified";

export interface Attestation {
  challengeId: string;
  secret: string;
  keyPublic: string;
  certifyInfo: string;
  signature: string;
}

export interface Evidence {
  akPublic: string;
  ekHash: string;
  ekMaker: string;
}

const TTL_MS = 60_000;
/** Unauthenticated callers fill this map, so it is capped; each entry costs them an EK chain. */
const MAX_CHALLENGES = 2_000;
/** And one endorsement key can't take the map over: it gets this many, oldest dropped first. */
const MAX_PER_EK = 4;
const MAX_CHAIN = 5;
const MAX_FIELD = 8192;
const challenges = new Map<string, { secret: Buffer; evidence: Evidence; expiresAt: number }>();

const isBase64 = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_FIELD;

export async function createChallenge(body: { ekChain?: unknown; akPublic?: unknown } | undefined) {
  if (attestationMode() === "off") return { reason: "TPM attestation is off" };
  const { ekChain, akPublic } = body ?? {};
  if (!Array.isArray(ekChain) || ekChain.length < 1 || ekChain.length > MAX_CHAIN || !ekChain.every(isBase64) || !isBase64(akPublic)) {
    throw createError({ statusCode: 400, statusMessage: "ekChain and akPublic are required" });
  }
  // A refusal is an answer, not an error: the machine may still enrol unverified.
  const ek = await checkEkChain(ekChain.map((c) => Buffer.from(c, "base64")));
  if (!ek.ok) return { reason: ek.reason };
  let name: Buffer;
  try {
    name = parseAk(Buffer.from(akPublic, "base64")).name;
  } catch (e) {
    return { reason: `attestation key: ${(e as Error).message}` };
  }

  for (const [id, c] of challenges) if (c.expiresAt < Date.now()) challenges.delete(id);
  const sameEk = [...challenges].filter(([, c]) => c.evidence.ekHash === ek.ekHash);
  for (const [id] of sameEk.slice(0, Math.max(0, sameEk.length - MAX_PER_EK + 1))) challenges.delete(id);
  if (challenges.size >= MAX_CHALLENGES) {
    throw createError({ statusCode: 429, statusMessage: "too many outstanding attestation challenges" });
  }
  const secret = randomBytes(32);
  const challengeId = randomBytes(16).toString("base64url");
  challenges.set(challengeId, {
    secret, evidence: { akPublic, ekHash: ek.ekHash, ekMaker: ek.maker }, expiresAt: Date.now() + TTL_MS,
  });
  const { credential, encryptedSecret } = makeCredential(ek.publicKey, name, secret);
  return { challengeId, credential: credential.toString("base64"), encryptedSecret: encryptedSecret.toString("base64") };
}

/**
 * `signed` is the enrolment request's signing input: the TPM's certification
 * carries its hash, so it can't be moved to another request.
 */
export function checkAttestation(
  attestation: Attestation, signed: Buffer, tpmSpki: string,
): { ok: true; evidence: Evidence } | { ok: false; reason: string } {
  const fail = (reason: string) => ({ ok: false as const, reason: `TPM attestation: ${reason}` });
  const { challengeId, secret, keyPublic, certifyInfo, signature } = attestation ?? {};
  if (![challengeId, secret, keyPublic, certifyInfo, signature].every(isBase64)) return fail("incomplete");
  const challenge = challenges.get(challengeId);
  challenges.delete(challengeId); // single use, right answer or not
  if (!challenge || challenge.expiresAt < Date.now()) return fail("invalid, expired or reused challenge");
  const answer = Buffer.from(secret, "base64");
  if (answer.length !== challenge.secret.length || !timingSafeEqual(answer, challenge.secret)) {
    return fail("the TPM did not recover the secret");
  }
  try {
    const key = verifyCertify({
      akPublic: Buffer.from(challenge.evidence.akPublic, "base64"),
      keyPublic: Buffer.from(keyPublic, "base64"),
      attest: Buffer.from(certifyInfo, "base64"),
      signature: Buffer.from(signature, "base64"),
      extraData: createHash("sha256").update(signed).digest(),
    });
    if (key.export({ type: "spki", format: "der" }).toString("base64") !== tpmSpki) {
      return fail("the certified key is not the device's TPM key");
    }
  } catch (e) {
    return fail((e as Error).message);
  }
  return { ok: true, evidence: challenge.evidence };
}
