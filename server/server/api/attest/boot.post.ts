// POST /api/attest/boot - the device service's report of how the machine booted
// (site/history/tpm-attestation-design.md): the TCG log plus a quote of the PCRs
// it must replay to. No user certificate; the device proves itself (mtls.ts).
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../../db/index.ts";
import { devices } from "../../db/schema.ts";
import { appendAudit } from "../../utils/audit.ts";
import { evaluateBootLog } from "../../utils/boot-log.ts";
import {
  authenticateDevice,
  checkQuote,
  type DeviceSignedFields,
} from "../../utils/device-auth.ts";

/** Longest accepted `log` in base64 characters (about 1.1 MB decoded), checked before decoding. */
const MAX_LOG_BASE64 = 1_500_000;

/**
 * @module api/attest/boot.post
 * POST /api/attest/boot — the device service's boot report: TCG log (base64,
 * <=1 MiB decoded) plus a PCR quote, both device-signed (purpose binds the
 * log hash; utils/device-auth.ts checkQuote). No user cert. Verifies the log
 * replays to the quoted PCRs (utils/boot-log.ts), stores verdict/digest,
 * audits only on a verdict change.
 *
 * Auth & errors: an exact-path mTLS exemption (middleware/mtls.ts) — the
 * device proves itself via authenticateDevice's ML-DSA + TPM signatures
 * (bootReport mode). 400 for a missing/oversized log, a bad quote, or an
 * unreadable log; auth failures come from authenticateDevice. Side effects:
 * devices.bootPcrDigest/bootProblems/bootReportedAt update in one tx, and
 * a "device.boot_rejected" audit row only on a verdict change.
 *
 * Called by: report_boot() in agent/src/enroll_client.rs, from the device service's boot_loop().
 * @returns `{ recorded: true, reasons }`; no reasons means the boot passed.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<DeviceSignedFields & { log?: unknown }>(event);
  if (typeof body?.log !== "string" || body.log.length > MAX_LOG_BASE64) {
    throw createError({
      statusCode: 400,
      statusMessage: "log: base64 of at most 1 MiB is required",
    });
  }
  const log = Buffer.from(body.log, "base64");
  // agent/src/enroll_client.rs's boot_purpose() builds the identical string - change both together.
  const purpose = `boot\n${createHash("sha256").update(log).digest("hex")}`;
  const { device } = await authenticateDevice(body, purpose, {
    bootReport: true,
  });
  const quote = checkQuote(device, body, purpose);

  let reasons: string[];
  try {
    reasons = evaluateBootLog(log, quote);
  } catch (error) {
    throw createError({
      statusCode: 400,
      statusMessage:
        error instanceof Error ? error.message : "unreadable boot log",
    });
  }
  const bootProblems = reasons.join("; ") || null;
  await db.transaction(async (tx) => {
    await tx
      .update(devices)
      .set({
        bootPcrDigest: quote.pcrDigest.toString("hex"),
        bootProblems,
        bootReportedAt: new Date(),
      })
      .where(eq(devices.id, device.id));
    // Once per change of verdict, not once per report.
    if (bootProblems && bootProblems !== device.bootProblems) {
      await appendAudit(
        "device.boot_rejected",
        null,
        null,
        { deviceId: device.id, name: device.name, reason: bootProblems },
        tx,
      );
    }
  });
  return { recorded: true, reasons };
});
