// A new machine asks to be enrolled (POST /api/enrol; design:
// docs/superpowers/specs/2026-12-14-fleet-enrolment-design.md). The request is
// signed by both halves of the new device key, so the server knows the machine
// holds them. With a valid company machine certificate it is enrolled at
// once; otherwise it waits in the approval queue.
import { verify, createPublicKey } from "node:crypto";
import { and, count, eq, inArray, lt, sql } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import { deviceEnrolments, devices } from "../db/schema.ts";
import { appendAudit } from "./audit.ts";
import { consumeNonce } from "./attestation-nonces.ts";
import { deviceSigningInput, purposeDigest } from "./device-auth.ts";
import { DEVICE_NAME_RE, isMlDsa65Spki, isP256Spki, keyFingerprint } from "./device-keys.ts";
import { importMlDsa65PublicKeySpki, verifyMlDsa65 } from "./pqc.ts";

export const QUEUE_CAP = 1000;
export const REQUEST_LIFETIME_DAYS = 30;
const MAX_CHAIN = 5;
const MAX_CERT_BYTES = 8192;

export interface EnrolBody {
  mlDsaSpki: string;
  tpmSpki: string;
  name: string;
  nonce: string;
  signature: string;
  tpmSignature: string;
  machine?: { chain: string[]; signature: string };
}

export type EnrolReply =
  | { status: "enrolled"; deviceId: string }
  | { status: "pending"; code: string; reason: string }
  | { status: "rejected" };

/** What an operator reads out to the administrator: first 8 hex digits, XXXX-XXXX. */
export function shortCode(fingerprint: string): string {
  const head = fingerprint.slice(0, 8).toUpperCase();
  return `${head.slice(0, 4)}-${head.slice(4)}`;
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

  // The machine certificate proof is checked in a later step; until then a request
  // that carries one is queued like any other.
  const leafHex = "";
  const signed = deviceSigningInput(body.nonce, enrolPurpose(body, leafHex));
  if (!verifyMlDsa65(importMlDsa65PublicKeySpki(body.mlDsaSpki), signed, Buffer.from(body.signature, "base64"))) {
    throw bad("signature does not verify", 401);
  }
  if (!body.tpmSignature) throw bad("TPM signature required", 401);
  if (!tpmVerifies(body.tpmSpki, signed, body.tpmSignature)) throw bad("TPM signature does not verify", 401);

  const [known] = await db.select().from(devices).where(eq(devices.keyFingerprint, fingerprint)).limit(1);
  if (known) return known.status === "active" ? { status: "enrolled", deviceId: known.id } : { status: "rejected" };

  const cutoff = sql`now() - make_interval(days => ${REQUEST_LIFETIME_DAYS})`;
  await db.delete(deviceEnrolments).where(and(inArray(deviceEnrolments.status, ["pending", "rejected"]), lt(deviceEnrolments.createdAt, cutoff)));

  const reason = "no machine certificate";
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(deviceEnrolments).where(eq(deviceEnrolments.keyFingerprint, fingerprint)).limit(1);
    if (existing) {
      return existing.status === "rejected"
        ? ({ status: "rejected" } as const)
        : ({ status: "pending", code: shortCode(fingerprint), reason: existing.reason ?? reason } as const);
    }
    const [{ n }] = await tx.select({ n: count() }).from(deviceEnrolments).where(eq(deviceEnrolments.status, "pending"));
    if (n >= QUEUE_CAP) throw bad("the enrolment queue is full; ask an administrator", 429);
    const [row] = await tx.insert(deviceEnrolments).values({
      name: body.name, mldsaSpkiDer: body.mlDsaSpki, tpmSpkiDer: body.tpmSpki, keyFingerprint: fingerprint, reason,
    }).onConflictDoNothing().returning({ id: deviceEnrolments.id });
    if (row) await appendAudit("device.enrol_requested", null, null, { enrolmentId: row.id, name: body.name, code: shortCode(fingerprint), reason }, tx);
    return { status: "pending", code: shortCode(fingerprint), reason } as const;
  });
}
