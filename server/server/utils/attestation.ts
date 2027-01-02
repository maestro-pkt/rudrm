/**
 * @module utils/attestation
 * TPM key attestation at enrollment: is this device's signing key held in a TPM
 * from a maker the operator trusts? The machine asks for a challenge
 * (MakeCredential to its endorsement key, bound to its attestation key), then
 * puts the recovered secret and a TPM2_Certify of its device key into the
 * enrollment request. Called by api/enroll/challenge.post.ts (createChallenge)
 * and utils/enrollment.ts (checkAttestation); EK chains are checked in
 * utils/ek-cert.ts and TPM structures parsed in utils/tpm.ts. DEVICE_ATTESTATION
 * selects off/report/require; an unrecognized value means require (fail closed).
 * A challenge is single-use and lives 60 s; it is not stored but sealed into its
 * own id (see sealKey), so there is nothing to cap.
 */
import {
  createHash,
  randomBytes,
  timingSafeEqual,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { createError } from "h3";
import { checkEkChain } from "./ek-cert.ts";
import { makeCredential, parseAk, verifyCertify } from "./tpm.ts";

/** How strictly enrollment requires TPM attestation: "off" ignores it, "report" records evidence, "require" refuses unverified devices. */
export type AttestationMode = "off" | "report" | "require";
/** What is known about a device's TPM: never checked, verified by attestation evidence, or exempted by an admin. */
export type Hardware = "unverified" | "verified" | "exempt";

/**
 * DEVICE_ATTESTATION. Unset, or a value nobody recognizes, means `require`.
 * Called by: hardwareAllowed() and createChallenge() here, authenticateDevice(), handleEnroll(),
 * api/admin/devices.get.ts and api/admin/device-enrollments/[id]/approve.post.ts.
 */
export function attestationMode(): AttestationMode {
  const value = (process.env.DEVICE_ATTESTATION ?? "").trim().toLowerCase();
  if (value === "off") return "off";
  return value === "report" ? "report" : "require";
}

/**
 * Whether a device's hardware status may be used under the current mode:
 * everything passes except an unverified device under "require".
 * Called by: authenticateDevice() in utils/device-auth.ts.
 * @param hardware - the device's recorded hardware status.
 */
export const hardwareAllowed = (hardware: Hardware) =>
  attestationMode() !== "require" || hardware !== "unverified";

/** The attestation evidence a machine returns with its enrollment request (all base64, except challengeId). */
export interface Attestation {
  challengeId: string;
  secret: string;
  keyPublic: string;
  certifyInfo: string;
  signature: string;
}

/** Evidence remembered from a challenge: the attestation key's public area and which maker the EK chain verified to. */
export interface Evidence {
  akPublic: string;
  ekHash: string;
  ekMaker: string;
}

const TTL_MS = 60_000;
const MAX_CHAIN = 10;
const MAX_FIELD = 8192;

// A challenge is not stored: its id is the expected secret and the evidence,
// sealed with a key only this process has. Unauthenticated callers therefore
// have nothing to fill up or to push each other out of. Single-process, like
// the nonces: an id from before a restart simply fails.
const sealKey = randomBytes(32);
/** Secrets already answered for, until their challenge would have expired anyway. */
const spent = new Map<string, number>();

/**
 * What a challenge id holds, sealed: the secret (base64) the TPM must recover, the evidence to
 * record if it does, and when it ends (ms).
 */
interface Challenge {
  secret: string;
  evidence: Evidence;
  expiresAt: number;
}

/**
 * Encrypts a challenge under this process's key; the result is the challenge id.
 * Called by: createChallenge().
 * @returns base64url of iv(12) || authTag(16) || ciphertext.
 */
function seal(challenge: Challenge): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey, iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify(challenge), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/**
 * The challenge behind `id`, once; nothing for a forged, expired or answered one.
 * Called by: checkAttestation().
 * @param id - the challenge id, untrusted.
 */
function redeem(id: string): Challenge | undefined {
  const raw = Buffer.from(id, "base64url");
  if (raw.length <= 28) return undefined;
  let challenge: Challenge;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      sealKey,
      raw.subarray(0, 12),
      { authTagLength: 16 },
    );
    decipher.setAuthTag(raw.subarray(12, 28));
    challenge = JSON.parse(
      Buffer.concat([
        decipher.update(raw.subarray(28)),
        decipher.final(),
      ]).toString("utf8"),
    );
  } catch {
    return undefined;
  }
  for (const [secret, expiresAt] of spent)
    if (expiresAt < Date.now()) spent.delete(secret);
  if (challenge.expiresAt < Date.now() || spent.has(challenge.secret))
    return undefined;
  spent.set(challenge.secret, challenge.expiresAt);
  return challenge;
}

/**
 * A non-empty string of bounded length. Doesn't check the alphabet: Buffer.from skips other
 * characters, and what it yields is verified later.
 * Called by: createChallenge() and checkAttestation().
 */
const isBase64 = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= MAX_FIELD;

/**
 * API step 1 (async): verifies the EK chain, mints a secret, and returns the
 * MakeCredential credential + encrypted secret only that TPM can open.
 * Called by: api/enroll/challenge.post.ts.
 * @param body - JSON body with `ekChain` (base64 certs, leaf first) and `akPublic` (base64 TPMT_PUBLIC).
 * @returns the challenge to answer, or `{ reason }` when attestation is off or the EK chain/AK is refused (a refusal is an answer, not an error).
 * @throws 400 for a malformed body.
 */
export async function createChallenge(
  body: { ekChain?: unknown; akPublic?: unknown } | undefined,
) {
  if (attestationMode() === "off") return { reason: "TPM attestation is off" };
  const { ekChain, akPublic } = body ?? {};
  if (
    !Array.isArray(ekChain) ||
    ekChain.length < 1 ||
    ekChain.length > MAX_CHAIN ||
    !ekChain.every(isBase64) ||
    !isBase64(akPublic)
  ) {
    throw createError({
      statusCode: 400,
      statusMessage: "ekChain and akPublic are required",
    });
  }
  // A refusal is an answer, not an error: the machine may still enroll unverified.
  const ek = await checkEkChain(ekChain.map((c) => Buffer.from(c, "base64")));
  if (!ek.ok) return { reason: ek.reason };
  let name: Buffer;
  try {
    name = parseAk(Buffer.from(akPublic, "base64")).name;
  } catch (e) {
    return { reason: `attestation key: ${(e as Error).message}` };
  }

  const secret = randomBytes(32);
  const challengeId = seal({
    secret: secret.toString("base64"),
    evidence: { akPublic, ekHash: ek.ekHash, ekMaker: ek.maker },
    expiresAt: Date.now() + TTL_MS,
  });
  const { credential, encryptedSecret } = makeCredential(
    ek.publicKey,
    name,
    secret,
  );
  return {
    challengeId,
    credential: credential.toString("base64"),
    encryptedSecret: encryptedSecret.toString("base64"),
  };
}

/**
 * Checks the evidence sent with an enrollment request. `signed` is that request's signing input:
 * the TPM's certification carries its hash, so it can't be moved to another request.
 * Called by: handleEnroll() in utils/enrollment.ts.
 * @param attestation - the evidence submitted with the enrollment request.
 * @param signed - the enrollment request's signing input, bound into the Certify as extraData.
 * @param tpmSpki - base64 SPKI of the device TPM key the Certify must name.
 * @returns the stored evidence on success, or a reason; never throws for bad evidence.
 */
export function checkAttestation(
  attestation: Attestation,
  signed: Buffer,
  tpmSpki: string,
): { ok: true; evidence: Evidence } | { ok: false; reason: string } {
  const fail = (reason: string) => ({
    ok: false as const,
    reason: `TPM attestation: ${reason}`,
  });
  const { challengeId, secret, keyPublic, certifyInfo, signature } =
    attestation ?? {};
  if (![challengeId, secret, keyPublic, certifyInfo, signature].every(isBase64))
    return fail("incomplete");
  const challenge = redeem(challengeId); // single use, right answer or not
  if (!challenge) return fail("invalid, expired or reused challenge");
  const answer = Buffer.from(secret, "base64");
  const expected = Buffer.from(challenge.secret, "base64");
  if (answer.length !== expected.length || !timingSafeEqual(answer, expected)) {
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
    if (
      key.export({ type: "spki", format: "der" }).toString("base64") !== tpmSpki
    ) {
      return fail("the certified key is not the device's TPM key");
    }
  } catch (e) {
    return fail((e as Error).message);
  }
  return { ok: true, evidence: challenge.evidence };
}
