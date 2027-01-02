/**
 * @module utils/enrollment
 * Fleet enrollment of new machines (POST /api/enroll; design:
 * site/history/fleet-enrollment-design.md). The request is signed by both
 * halves of the new device key, so the server knows the machine holds them.
 * With a verified TPM (utils/attestation.ts) or a valid company machine
 * certificate (utils/machine-cert.ts) it is enrolled at once; otherwise, and
 * always for a PC without a TPM 2.0, it waits in the approval queue (QUEUE_CAP,
 * 30-day lifetime) for api/admin/device-enrollments. Re-enrollment of a known
 * device starts a new verification period; admitting at once
 * retires any other active device with the same TPM or company identity.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import {
  and,
  count,
  eq,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { revokeDeviceLicenses } from "./revoke";
import { createError } from "h3";
import { db } from "../db/index.ts";
import {
  deviceEnrollments,
  devices,
  revocations,
  users,
} from "../db/schema.ts";
import { appendAudit } from "./audit.ts";
import {
  type Attestation,
  type AttestationMode,
  attestationMode,
  checkAttestation,
  type Evidence,
} from "./attestation.ts";
import { consumeNonce } from "./attestation-nonces.ts";
import { deviceSigningInput, purposeDigest } from "./device-auth.ts";
import {
  DEVICE_NAME_RE,
  isMlDsa87Spki,
  isP256Spki,
  keyFingerprint,
} from "./device-keys.ts";
import { publish } from "./events.ts";
import { checkMachineCert, companyCertsConfigured } from "./machine-cert.ts";
import { importMlDsa87PublicKeySpki, verifyMlDsa87 } from "./pqc.ts";

/** Maximum queued (unauthenticated) enrollment requests retained. */
export const QUEUE_CAP = 1000;
/** Days a queued enrollment request stays answerable before it expires. */
export const REQUEST_LIFETIME_DAYS = 30;
const MAX_CHAIN = 5;
const MAX_CERT_BYTES = 8192;

/** The enrollment request body: both device public keys, the name, a single-use nonce, and both signatures; optionally a company machine cert and TPM attestation evidence. */
export interface EnrollBody {
  mlDsaSpki: string;
  /** Absent on a PC without a TPM 2.0, which then says what it found in `noTpm`. */
  tpmSpki?: string;
  noTpm?: "none" | "1.2";
  attestation?: Attestation;
  /** Why the PC sent no attestation, in its own words. Only ever shown, never trusted. */
  attestationError?: string;
  name: string;
  nonce: string;
  signature: string;
  tpmSignature?: string;
  machine?: { chain: string[]; signature: string };
}

/** What POST /api/enroll answers: enrolled now, queued pending approval (with its read-out code), or rejected. */
export type EnrollReply =
  /** `attested`: this request's TPM evidence was recorded, so the agent can stop retrying. */
  | {
      status: "enrolled";
      deviceId: string;
      verified?: boolean;
      attested?: boolean;
    }
  | { status: "pending"; code: string; reason: string }
  | { status: "rejected" };

/**
 * What an operator reads out to the administrator: first 12 hex digits (48 bits), XXXX-XXXX-XXXX.
 * Called by: handleEnroll() here and api/admin/devices.get.ts.
 * @param fingerprint - the device key fingerprint (hex).
 */
export function shortCode(fingerprint: string): string {
  const head = fingerprint.slice(0, 12).toUpperCase();
  return `${head.slice(0, 4)}-${head.slice(4, 8)}-${head.slice(8)}`;
}

/**
 * The text both keys sign (after the nonce). The agent builds the same string.
 * Binds the two public keys, the name, and the company cert leaf (if any).
 * Called by: handleEnroll().
 * @param b - the enrollment fields being bound.
 * @param leafSha256Hex - hex SHA-256 of the machine-cert leaf, or "" without one.
 */
export function enrollPurpose(
  b: Pick<EnrollBody, "mlDsaSpki" | "tpmSpki" | "name">,
  leafSha256Hex: string,
): string {
  return `enroll\n${purposeDigest(`${b.mlDsaSpki}\n${b.tpmSpki ?? ""}\n${b.name}\n${leafSha256Hex}`)}`;
}

/**
 * An HTTP error to throw, 400 unless told otherwise.
 * Called by: the checks here.
 */
const bad = (message: string, statusCode = 400) =>
  createError({ statusCode, statusMessage: message });

/**
 * Shape-checks an enrollment body before any crypto/DB work.
 * Called by: handleEnroll().
 * @param b - the untrusted body.
 * @throws 400 (h3) naming the first bad field; asserts `b is EnrollBody` on success.
 */
function checkShapes(
  b: Partial<EnrollBody> | undefined,
): asserts b is EnrollBody {
  if (!b || typeof b !== "object") throw bad("a JSON body is required");
  if (!isMlDsa87Spki(b.mlDsaSpki))
    throw bad("mlDsaSpki must be an ML-DSA-87 public key (base64 SPKI)");
  if (b.tpmSpki === undefined) {
    if (b.noTpm !== "none" && b.noTpm !== "1.2")
      throw bad("without a TPM key, noTpm must be 'none' or '1.2'");
  } else if (!isP256Spki(b.tpmSpki))
    throw bad("TPM key must be an ECDSA P-256 public key (base64 SPKI)");
  if (typeof b.name !== "string" || !DEVICE_NAME_RE.test(b.name))
    throw bad("name must be 1-64 letters, digits, '.', '_' or '-'");
  if (typeof b.nonce !== "string" || typeof b.signature !== "string")
    throw bad("nonce and signature are required");
  if (b.machine !== undefined) {
    const m = b.machine;
    if (
      !m ||
      !Array.isArray(m.chain) ||
      m.chain.length < 1 ||
      m.chain.length > MAX_CHAIN ||
      typeof m.signature !== "string" ||
      m.chain.some((c) => typeof c !== "string" || c.length > MAX_CERT_BYTES)
    ) {
      throw bad("machine must hold 1-5 certificates and a signature");
    }
  }
}

/**
 * Verifies a TPM ECDSA P-256 signature over `data` (SHA-256, IEEE P1363).
 * Called by: handleEnroll().
 * @param spki - base64 SPKI of the claimed TPM key.
 * @param data - the bytes that were signed.
 * @param signature - untrusted; non-strings are refused without throwing.
 */
function tpmVerifies(spki: string, data: Buffer, signature: unknown): boolean {
  if (typeof signature !== "string") return false;
  const key = createPublicKey({
    key: Buffer.from(spki, "base64"),
    format: "der",
    type: "spki",
  });
  return verify(
    "sha256",
    data,
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64"),
  );
}

/**
 * Handles one enrollment request (async: nonce burn, key/machine-cert/TPM
 * attestation checks, then enroll-now, re-verify, or queue). The nonce is
 * spent first, so a wrong signature still burns it.
 * Called by: api/enroll/index.post.ts.
 * @param raw - the request body (shape-checked inside).
 * @returns enrolled / pending / rejected (see EnrollReply).
 * @throws 400 for malformed input, 401 for a bad signature or nonce, 409 when it can't be
 *   enrolled, 429 when the queue is full.
 */
export async function handleEnroll(
  raw: Partial<EnrollBody> | undefined,
): Promise<EnrollReply> {
  checkShapes(raw);
  const body = raw;
  const fingerprint = keyFingerprint(body.mlDsaSpki);

  // Spent first, so a wrong signature burns it too.
  if (!(await consumeNonce(body.nonce, fingerprint)))
    throw bad("invalid, expired, or reused nonce", 401);

  const chain = body.machine?.chain.map((c) => Buffer.from(c, "base64"));
  const leaf = chain?.[0];
  const leafHex = leaf ? createHash("sha256").update(leaf).digest("hex") : "";
  const signed = deviceSigningInput(body.nonce, enrollPurpose(body, leafHex));
  if (
    !verifyMlDsa87(
      importMlDsa87PublicKeySpki(body.mlDsaSpki),
      signed,
      Buffer.from(body.signature, "base64"),
    )
  ) {
    throw bad("signature does not verify", 401);
  }
  if (body.tpmSpki) {
    if (!body.tpmSignature) throw bad("TPM signature required", 401);
    if (!tpmVerifies(body.tpmSpki, signed, body.tpmSignature))
      throw bad("TPM signature does not verify", 401);
  }

  // A company machine certificate, if it checks out, enrolls the machine without anyone approving it.
  let identity: string | undefined;
  let certReason = (await companyCertsConfigured())
    ? "no machine certificate"
    : "";
  if (body.machine && chain) {
    const check = await checkMachineCert(
      chain,
      signed,
      Buffer.from(body.machine.signature, "base64"),
    );
    if (check.ok) identity = check.identity;
    else if (check.badSignature) throw bad(check.reason, 401);
    else certReason = check.reason;
  }

  // TPM key attestation. It was signed for with this request's keys, so it can
  // only describe the TPM key named in it.
  const mode = attestationMode();
  let evidence: Evidence | undefined;
  let attestationFailure: string | undefined;
  if (mode !== "off" && body.attestation && body.tpmSpki) {
    const checked = checkAttestation(body.attestation, signed, body.tpmSpki);
    if (checked.ok) evidence = checked.evidence;
    else {
      attestationFailure = checked.reason;
    }
  }
  const attested = evidence
    ? { hardware: "verified" as const, ...evidence }
    : {};

  const [known] = await db
    .select()
    .from(devices)
    .where(eq(devices.keyFingerprint, fingerprint))
    .limit(1);
  if (known) {
    if (known.status !== "active") return { status: "rejected" };
    if (attestationFailure) {
      await appendAudit("device.attestation_failed", null, null, {
        deviceId: known.id,
        name: known.name,
        reason: attestationFailure,
        ...(body.name === known.name ? {} : { claimedName: body.name }),
      });
    }
    // Showing its own identity's certificate again starts a new verification period.
    // `verified` says whether that happened, so the agent only starts its own 30-day clock when it did.
    const verified =
      !!identity &&
      known.method === "machine_cert" &&
      known.machineIdentity === identity;
    if (verified)
      await db
        .update(devices)
        .set({ verifiedAt: new Date() })
        .where(eq(devices.id, known.id));
    // Evidence about another TPM key says nothing about the one on record.
    const recorded = !!evidence && known.tpmPublicKeySpkiDer === body.tpmSpki;
    if (recorded)
      await db.update(devices).set(attested).where(eq(devices.id, known.id));
    return {
      status: "enrolled",
      deviceId: known.id,
      ...(known.method === "machine_cert" ? { verified } : {}),
      ...(recorded ? { attested: true } : {}),
    };
  }

  // Under `require` a company certificate alone doesn't admit, and a PC without a TPM is
  // always an administrator's decision: the machine waits.
  if (identity && body.tpmSpki && (mode !== "require" || evidence)) {
    return admitAtOnce(
      body,
      fingerprint,
      { method: "machine_cert", identity },
      attested,
      attestationFailure,
    );
  }
  // A verified TPM is enough by itself, unless an administrator has turned this PC away.
  const refused =
    !!evidence && (await turnedAway(evidence.ekHash, fingerprint));
  if (evidence && !refused)
    return admitAtOnce(
      body,
      fingerprint,
      { method: "tpm", ekHash: evidence.ekHash },
      attested,
    );
  const tpmReason = refused
    ? "an administrator turned this PC away before"
    : whyNoTpm(body, mode, attestationFailure);
  const reason = [tpmReason, certReason].filter(Boolean).join("; ");

  const cutoff = sql`now() - make_interval(days => ${REQUEST_LIFETIME_DAYS})`;
  // A rejected TPM is remembered: forgotten, it would be admitted at once the next time.
  await db
    .delete(deviceEnrollments)
    .where(
      and(
        lt(deviceEnrollments.createdAt, cutoff),
        or(
          eq(deviceEnrollments.status, "pending"),
          and(
            eq(deviceEnrollments.status, "rejected"),
            isNull(deviceEnrollments.ekHash),
          ),
        ),
      ),
    );

  let queuedNew = false;
  const reply = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(deviceEnrollments)
      .where(eq(deviceEnrollments.keyFingerprint, fingerprint))
      .limit(1);
    if (existing) {
      // The same key asked before: its row is kept, and only what this request adds is
      // updated.
      if (existing.status === "pending") {
        // Administrators see why it waits now, not why it first did.
        await tx
          .update(deviceEnrollments)
          .set({
            reason,
            ...(existing.tpmSpkiDer === (body.tpmSpki ?? null) ? attested : {}),
            ...(attestationFailure ? { attestationFailed: true } : {}),
          })
          .where(eq(deviceEnrollments.id, existing.id));
        // Logged once per request, so this unauthenticated route can't grow the log.
        if (attestationFailure && !existing.attestationFailed) {
          await appendAudit(
            "device.attestation_failed",
            null,
            null,
            { name: body.name, reason: attestationFailure },
            tx,
          );
        }
      }
      return existing.status === "rejected"
        ? ({ status: "rejected" } as const)
        : // This request's reason, not the first one's: the PC shows it to whoever is fixing the setup.
          ({
            status: "pending",
            code: shortCode(fingerprint),
            reason,
          } as const);
    }
    const [queued] = await tx
      .select({ n: count() })
      .from(deviceEnrollments)
      .where(eq(deviceEnrollments.status, "pending"));
    if ((queued?.n ?? 0) >= QUEUE_CAP)
      throw bad("the enrollment queue is full; ask an administrator", 429);
    const [row] = await tx
      .insert(deviceEnrollments)
      .values({
        name: body.name,
        mldsaSpkiDer: body.mlDsaSpki,
        tpmSpkiDer: body.tpmSpki,
        keyFingerprint: fingerprint,
        reason,
        attestationFailed: !!attestationFailure,
        ...attested,
      })
      .onConflictDoNothing()
      .returning({ id: deviceEnrollments.id });
    if (row) {
      queuedNew = true;
      await appendAudit(
        "device.enroll_requested",
        null,
        null,
        {
          enrollmentId: row.id,
          name: body.name,
          code: shortCode(fingerprint),
          reason,
        },
        tx,
      );
      // Only with a new row, so this unauthenticated route can't grow the log past the queue cap.
      if (attestationFailure)
        await appendAudit(
          "device.attestation_failed",
          null,
          null,
          { name: body.name, reason: attestationFailure },
          tx,
        );
    }
    return { status: "pending", code: shortCode(fingerprint), reason } as const;
  });
  // After the commit, so a console that recounts sees the row.
  if (queuedNew) await announceDeviceQueue();
  return reply;
}

/**
 * Tell every admin's open console that the approval queue changed, for its badges.
 * Called by: handleEnroll(), admitAtOnce() and api/admin/device-enrollments/:id/{approve,reject}.
 */
export async function announceDeviceQueue(): Promise<void> {
  const admins = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.isAdmin, true), eq(users.status, "active")));
  for (const { id } of admins) publish(id, { type: "device-queue" });
}

/**
 * Why the TPM didn't get this PC in, for the administrator and the PC's own screen.
 * Called by: handleEnroll().
 * @param body - the request.
 * @param mode - the attestation mode in force.
 * @param failure - why its evidence was refused, if it sent any.
 */
function whyNoTpm(
  body: EnrollBody,
  mode: AttestationMode,
  failure: string | undefined,
): string {
  if (!body.tpmSpki)
    return body.noTpm === "1.2"
      ? "this PC has only a TPM 1.2, not a TPM 2.0"
      : "this PC has no TPM 2.0, or it is turned off";
  if (mode === "off")
    return "this server does not check TPMs (DEVICE_ATTESTATION is off)";
  if (failure) return failure;
  // The PC's own text: one short line of it.
  const said =
    typeof body.attestationError === "string"
      ? body.attestationError
          .replace(/[\p{C}\s]+/gu, " ")
          .trim()
          .slice(0, 300)
      : "";
  return `the TPM could not be verified${said ? ` (the PC says: ${said})` : ""}`;
}

/**
 * Whether an administrator rejected this TPM or key, or retired its device, and
 * has not let the TPM back in since. New keys on the same TPM don't get around it.
 * Called by: handleEnroll().
 * @param ekHash - the verified TPM.
 * @param fingerprint - this request's device key.
 */
async function turnedAway(
  ekHash: string,
  fingerprint: string,
): Promise<boolean> {
  const [rejected] = await db
    .select({ id: deviceEnrollments.id })
    .from(deviceEnrollments)
    .where(
      and(
        eq(deviceEnrollments.status, "rejected"),
        or(
          eq(deviceEnrollments.ekHash, ekHash),
          eq(deviceEnrollments.keyFingerprint, fingerprint),
        ),
      ),
    )
    .limit(1);
  const [retired] = await db
    .select({ id: devices.id })
    .from(devices)
    .innerJoin(
      revocations,
      and(
        eq(revocations.targetId, devices.id),
        eq(revocations.targetType, "device"),
        isNotNull(revocations.revokedBy),
      ),
    )
    .where(eq(devices.ekHash, ekHash))
    .limit(1);
  if (!rejected && !retired) return false;
  const [active] = await db
    .select({ id: devices.id })
    .from(devices)
    .where(and(eq(devices.ekHash, ekHash), eq(devices.status, "active")))
    .limit(1);
  return !active;
}

/**
 * Enrolls a machine nobody has to approve, by verified TPM or company certificate.
 * One active device per TPM or company identity: a re-imaged PC replaces its old one.
 * Called by: handleEnroll().
 * @param body - the checked request.
 * @param fingerprint - the device key it enrolls.
 * @param by - what admits it.
 * @param attested - columns to store for verified TPM evidence; empty without it.
 * @param attestationFailure - why evidence was refused, to be audited with the enrollment.
 * @throws 409 when the row conflicts with something other than this same key.
 */
async function admitAtOnce(
  body: EnrollBody,
  fingerprint: string,
  by:
    | { method: "machine_cert"; identity: string }
    | { method: "tpm"; ekHash: string },
  attested: Partial<Evidence> & { hardware?: "verified" },
  attestationFailure?: string,
): Promise<EnrollReply> {
  const identity = by.method === "machine_cert" ? by.identity : undefined;
  const same =
    by.method === "machine_cert"
      ? eq(devices.machineIdentity, by.identity)
      : eq(devices.ekHash, by.ekHash);
  const retired: string[] = [];
  const reply = await db.transaction(async (tx) => {
    // One enrollment per identity at a time, so two re-images can't both retire the other's device.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${"device-identity:" + (by.method === "tpm" ? by.ekHash : by.identity)}))`,
    );
    const old = await tx
      .select({ id: devices.id })
      .from(devices)
      // Not this key's own device: a retry that lost the race must not retire what the other attempt made.
      .where(
        and(
          same,
          eq(devices.status, "active"),
          ne(devices.keyFingerprint, fingerprint),
        ),
      );
    for (const { id } of old) {
      retired.push(id);
      await tx
        .update(devices)
        .set({ status: "revoked" })
        .where(eq(devices.id, id));
      await tx.insert(revocations).values({
        targetType: "device",
        targetId: id,
        reason: "re-enrolled with a new key",
      });
      await appendAudit(
        "device.retired",
        null,
        null,
        { deviceId: id, identity },
        tx,
      );
    }
    const [row] = await tx
      .insert(devices)
      .values({
        name: body.name,
        mldsaSpkiDer: body.mlDsaSpki,
        keyFingerprint: fingerprint,
        tpmPublicKeySpkiDer: body.tpmSpki,
        method: by.method,
        ...(identity
          ? { machineIdentity: identity, verifiedAt: new Date() }
          : {}),
        ...attested,
      })
      .onConflictDoNothing()
      .returning({ id: devices.id });
    if (!row) {
      const [again] = await tx
        .select({ id: devices.id })
        .from(devices)
        .where(eq(devices.keyFingerprint, fingerprint))
        .limit(1);
      if (!again)
        throw bad("this device could not be enrolled; try again", 409);
      return { status: "enrolled", deviceId: again.id } as const;
    }
    await tx
      .update(deviceEnrollments)
      .set({ status: "approved", deviceId: row.id, decidedAt: new Date() })
      .where(
        and(
          eq(deviceEnrollments.keyFingerprint, fingerprint),
          eq(deviceEnrollments.status, "pending"),
        ),
      );
    await appendAudit(
      "device.enrolled",
      null,
      null,
      {
        deviceId: row.id,
        name: body.name,
        method: by.method,
        ...(identity ? { identity } : { ekMaker: attested.ekMaker }),
      },
      tx,
    );
    if (attestationFailure)
      await appendAudit(
        "device.attestation_failed",
        null,
        null,
        { name: body.name, reason: attestationFailure },
        tx,
      );
    return {
      status: "enrolled",
      deviceId: row.id,
      ...(attested.hardware ? { attested: true } : {}),
    } as const;
  });
  // What the retired devices held stops now, with a push to any open viewer, like the console's Retire.
  for (const id of retired)
    await revokeDeviceLicenses(id, null, "device re-enrolled with a new key");
  await announceDeviceQueue(); // it may have been waiting until now
  return reply;
}
