// POST /api/admin/devices - {userId, name, certPem, tpmPublicKeySpki?}. Admin
// only. Enrols a device for a person: its certificate (pki/device-pki.sh,
// from the key `rudrm-agent enroll` made) and, for a TPM-backed device, the
// TPM public key that must co-sign from now on (utils/device-auth.ts).
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { certs, devices, users } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { requireAdmin } from "../../utils/auth";
import { checkDeviceCertificate, DEVICE_NAME_RE, isP256Spki } from "../../utils/device-certs";
import { assertUuid } from "../../utils/ids";

const FIELDS = ["userId", "name", "certPem", "tpmPublicKeySpki"];

export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const bad = (statusMessage: string, statusCode = 400) => createError({ statusCode, statusMessage });
  const body = (await readBody<Record<string, unknown>>(event)) ?? {};
  const unknown = Object.keys(body).filter((k) => !FIELDS.includes(k));
  if (unknown.length) throw bad(`unknown field(s): ${unknown.join(", ")}`);

  const userId = assertUuid(body.userId as string, "userId");
  const name = body.name;
  if (typeof name !== "string" || !DEVICE_NAME_RE.test(name)) throw bad("name must be the device name in the certificate (letters, digits, . _ -)");
  const tpmKey = body.tpmPublicKeySpki;
  if (tpmKey !== undefined && !isP256Spki(tpmKey)) throw bad("tpmPublicKeySpki must be a base64 SPKI ECDSA P-256 public key");

  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw bad("no such user", 404);
  if (user.status !== "active") throw bad(`${user.email} is disabled`, 409);

  const check = await checkDeviceCertificate(body.certPem as string, name);
  if (!check.ok) throw bad(check.reason, check.status);

  const deviceId = await db.transaction(async (tx) => {
    const [device] = await tx.insert(devices).values({ userId, name, tpmPublicKeySpkiDer: tpmKey ?? null }).returning();
    await tx.insert(certs).values({ ownerType: "device", ownerId: device.id, hierarchy: "pq", ...check.info });
    await appendAudit("device.enrolled", caller.userId, null, {
      deviceId: device.id,
      userId,
      name,
      keyStorage: tpmKey ? "tpm" : "software",
      fingerprint: check.info.fingerprintSha256,
      serial: check.info.serialNumber,
    }, tx);
    return device.id;
  });
  return { deviceId };
});
