// A new machine asks to be enrolled (POST /api/enrol; design:
// site/history/fleet-enrolment-design.md). The request is
// signed by both halves of the new device key, so the server knows the machine
// holds them. With a valid company machine certificate it is enrolled at
// once; otherwise it waits in the approval queue.
import { createHash, createPublicKey, verify } from "node:crypto";
import { and, count, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { revokeDeviceLicenses } from "./revoke";
import { createError } from "h3";
import { db } from "../db/index.ts";
import { deviceEnrolments, devices, revocations } from "../db/schema.ts";
import { appendAudit } from "./audit.ts";
import { type Attestation, attestationMode, checkAttestation, type Evidence } from "./attestation.ts";
import { consumeNonce } from "./attestation-nonces.ts";
import { deviceSigningInput, purposeDigest } from "./device-auth.ts";
import { DEVICE_NAME_RE, isMlDsa65Spki, isP256Spki, keyFingerprint } from "./device-keys.ts";
import { checkMachineCert } from "./machine-cert.ts";
import { importMlDsa65PublicKeySpki, verifyMlDsa65 } from "./pqc.ts";

export const QUEUE_CAP = 1000;
export const REQUEST_LIFETIME_DAYS = 30;
const MAX_CHAIN = 5;
const MAX_CERT_BYTES = 8192;

export interface EnrolBody {
  mlDsaSpki: string;
  tpmSpki: string;
  attestation?: Attestation;
  name: string;
  nonce: string;
  signature: string;
  tpmSignature: string;
  machine?: { chain: string[]; signature: string };
}

export type EnrolReply =
  /** `attested`: this request's TPM evidence was recorded, so the agent can stop retrying. */
  | { status: "enrolled"; deviceId: string; verified?: boolean; attested?: boolean }
  | { status: "pending"; code: string; reason: string }
  | { status: "rejected" };

/** What an operator reads out to the administrator: first 12 hex digits (48 bits), XXXX-XXXX-XXXX. */
export function shortCode(fingerprint: string): string {
  const head = fingerprint.slice(0, 12).toUpperCase();
  return `${head.slice(0, 4)}-${head.slice(4, 8)}-${head.slice(8)}`;
}

/** The text both keys sign (after the nonce). The agent builds the same string. */
export function enrolPurpose(b: Pick<EnrolBody, "mlDsaSpki" | "tpmSpki" | "name">, leafSha256Hex: string): string {
  return `enrol\n${purposeDigest(`${b.mlDsaSpki}\n${b.tpmSpki}\n${b.name}\n${leafSha256Hex}`)}`;
}

const bad = (message: string, statusCode = 400) => createError({ statusCode, statusMessage: message });

function checkShapes(b: Partial<EnrolBody> | undefined): asserts b is EnrolBody {
  if (!b || typeof b !== "object") throw bad("a JSON body is required");
  if (!isMlDsa65Spki(b.mlDsaSpki)) throw bad("mlDsaSpki must be an ML-DSA-65 public key (base64 SPKI)");
  if (!isP256Spki(b.tpmSpki)) throw bad("TPM key must be an ECDSA P-256 public key (base64 SPKI)");
  if (typeof b.name !== "string" || !DEVICE_NAME_RE.test(b.name)) throw bad("name must be 1-64 letters, digits, '.', '_' or '-'");
  if (typeof b.nonce !== "string" || typeof b.signature !== "string") throw bad("nonce and signature are required");
  if (b.machine !== undefined) {
    const m = b.machine;
    if (!m || !Array.isArray(m.chain) || m.chain.length < 1 || m.chain.length > MAX_CHAIN || typeof m.signature !== "string"
      || m.chain.some((c) => typeof c !== "string" || c.length > MAX_CERT_BYTES)) {
      throw bad("machine must hold 1-5 certificates and a signature");
    }
  }
}

function tpmVerifies(spki: string, data: Buffer, signature: unknown): boolean {
  if (typeof signature !== "string") return false;
  const key = createPublicKey({ key: Buffer.from(spki, "base64"), format: "der", type: "spki" });
  return verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64"));
}

export async function handleEnrol(raw: Partial<EnrolBody> | undefined): Promise<EnrolReply> {
  checkShapes(raw);
  const body = raw;
  const fingerprint = keyFingerprint(body.mlDsaSpki);

  // Spent first, so a wrong signature burns it too.
  if (!consumeNonce(body.nonce, fingerprint)) throw bad("invalid, expired, or reused nonce", 401);

  const chain = body.machine?.chain.map((c) => Buffer.from(c, "base64"));
  const leaf = chain?.[0];
  const leafHex = leaf ? createHash("sha256").update(leaf).digest("hex") : "";
  const signed = deviceSigningInput(body.nonce, enrolPurpose(body, leafHex));
  if (!verifyMlDsa65(importMlDsa65PublicKeySpki(body.mlDsaSpki), signed, Buffer.from(body.signature, "base64"))) {
    throw bad("signature does not verify", 401);
  }
  if (!body.tpmSignature) throw bad("TPM signature required", 401);
  if (!tpmVerifies(body.tpmSpki, signed, body.tpmSignature)) throw bad("TPM signature does not verify", 401);

  // A company machine certificate, if it checks out, enrols the machine without anyone approving it.
  let identity: string | undefined;
  let reason = "no machine certificate";
  if (body.machine && chain) {
    const check = await checkMachineCert(chain, signed, Buffer.from(body.machine.signature, "base64"));
    if (check.ok) identity = check.identity;
    else if (check.badSignature) throw bad(check.reason, 401);
    else reason = check.reason;
  }

  // TPM key attestation. It was signed for with this request's keys, so it can
  // only describe the TPM key named in it.
  const mode = attestationMode();
  let evidence: Evidence | undefined;
  let attestationFailure: string | undefined;
  if (mode !== "off" && body.attestation) {
    const checked = checkAttestation(body.attestation, signed, body.tpmSpki);
    if (checked.ok) evidence = checked.evidence;
    else {
      attestationFailure = checked.reason;
    }
  }
  const attested = evidence ? { hardware: "verified" as const, ...evidence } : {};

  const [known] = await db.select().from(devices).where(eq(devices.keyFingerprint, fingerprint)).limit(1);
  if (known) {
    if (known.status !== "active") return { status: "rejected" };
    if (attestationFailure) await appendAudit("device.attestation_failed", null, null, { name: body.name, reason: attestationFailure });
    // Showing its own identity's certificate again starts a new verification period.
    // `verified` says whether that happened, so the agent only starts its own 30-day clock when it did.
    const verified = !!identity && known.method === "machine_cert" && known.machineIdentity === identity;
    if (verified) await db.update(devices).set({ verifiedAt: new Date() }).where(eq(devices.id, known.id));
    // Evidence about another TPM key says nothing about the one on record.
    const recorded = !!evidence && known.tpmPublicKeySpkiDer === body.tpmSpki;
    if (recorded) await db.update(devices).set(attested).where(eq(devices.id, known.id));
    return {
      status: "enrolled", deviceId: known.id,
      ...(known.method === "machine_cert" ? { verified } : {}), ...(recorded ? { attested: true } : {}),
    };
  }

  // Under `require` a company certificate alone doesn't admit: the machine waits.
  if (identity && (mode !== "require" || evidence)) return enrolByMachineCert(body, fingerprint, identity, attested, attestationFailure);
  if (mode === "require" && !evidence) {
    reason = `no verified TPM${attestationFailure ? ` (${attestationFailure})` : ""}`;
  } else if (attestationFailure) {
    reason = `${reason}; ${attestationFailure}`;
  }

  const cutoff = sql`now() - make_interval(days => ${REQUEST_LIFETIME_DAYS})`;
  await db.delete(deviceEnrolments).where(and(inArray(deviceEnrolments.status, ["pending", "rejected"]), lt(deviceEnrolments.createdAt, cutoff)));

  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(deviceEnrolments).where(eq(deviceEnrolments.keyFingerprint, fingerprint)).limit(1);
    if (existing) {
      if (evidence && existing.status === "pending" && existing.tpmSpkiDer === body.tpmSpki) {
        await tx.update(deviceEnrolments).set(attested).where(eq(deviceEnrolments.id, existing.id));
      }
      return existing.status === "rejected"
        ? ({ status: "rejected" } as const)
        : ({ status: "pending", code: shortCode(fingerprint), reason: existing.reason ?? reason } as const);
    }
    const [queued] = await tx.select({ n: count() }).from(deviceEnrolments).where(eq(deviceEnrolments.status, "pending"));
    if ((queued?.n ?? 0) >= QUEUE_CAP) throw bad("the enrolment queue is full; ask an administrator", 429);
    const [row] = await tx.insert(deviceEnrolments).values({
      name: body.name, mldsaSpkiDer: body.mlDsaSpki, tpmSpkiDer: body.tpmSpki, keyFingerprint: fingerprint, reason, ...attested,
    }).onConflictDoNothing().returning({ id: deviceEnrolments.id });
    if (row) {
      await appendAudit("device.enrol_requested", null, null, { enrolmentId: row.id, name: body.name, code: shortCode(fingerprint), reason }, tx);
      // Only with a new row, so this unauthenticated route can't grow the log past the queue cap.
      if (attestationFailure) await appendAudit("device.attestation_failed", null, null, { name: body.name, reason: attestationFailure }, tx);
    }
    return { status: "pending", code: shortCode(fingerprint), reason } as const;
  });
}

/** Admits the machine, and retires any other active device that had the same company identity (a re-image). */
async function enrolByMachineCert(
  body: EnrolBody, fingerprint: string, identity: string, attested: Partial<Evidence> & { hardware?: "verified" },
  attestationFailure: string | undefined,
): Promise<EnrolReply> {
  const retired: string[] = [];
  const reply = await db.transaction(async (tx) => {
    // One enrolment per identity at a time, so two re-images can't both retire the other's device.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"device-identity:" + identity}))`);
    const old = await tx.select({ id: devices.id }).from(devices)
      // Not this key's own device: a retry that lost the race must not retire what the other attempt made.
      .where(and(eq(devices.machineIdentity, identity), eq(devices.status, "active"), ne(devices.keyFingerprint, fingerprint)));
    for (const { id } of old) {
      retired.push(id);
      await tx.update(devices).set({ status: "revoked" }).where(eq(devices.id, id));
      await tx.insert(revocations).values({ targetType: "device", targetId: id, reason: "re-enrolled with a new key" });
      await appendAudit("device.retired", null, null, { deviceId: id, identity }, tx);
    }
    const [row] = await tx.insert(devices).values({
      name: body.name, mldsaSpkiDer: body.mlDsaSpki, keyFingerprint: fingerprint, tpmPublicKeySpkiDer: body.tpmSpki,
      method: "machine_cert", machineIdentity: identity, verifiedAt: new Date(), ...attested,
    }).onConflictDoNothing().returning({ id: devices.id });
    if (!row) {
      const [again] = await tx.select({ id: devices.id }).from(devices).where(eq(devices.keyFingerprint, fingerprint)).limit(1);
      if (!again) throw bad("this device could not be enrolled; try again", 409);
      return { status: "enrolled", deviceId: again.id } as const;
    }
    await tx.update(deviceEnrolments).set({ status: "approved", deviceId: row.id, decidedAt: new Date() })
      .where(and(eq(deviceEnrolments.keyFingerprint, fingerprint), eq(deviceEnrolments.status, "pending")));
    await appendAudit("device.enrolled", null, null, { deviceId: row.id, name: body.name, method: "machine_cert", identity }, tx);
    if (attestationFailure) await appendAudit("device.attestation_failed", null, null, { name: body.name, reason: attestationFailure }, tx);
    return { status: "enrolled", deviceId: row.id, ...(attested.hardware ? { attested: true } : {}) } as const;
  });
  // What the retired devices held stops now, with a push to any open viewer, like the console's Retire.
  for (const id of retired) await revokeDeviceLicenses(id, null, "device re-enrolled with a new key");
  return reply;
}
