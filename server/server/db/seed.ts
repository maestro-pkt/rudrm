/**
 * @module db/seed
 * Seeds the sample PKI identities (plan.md §9) into the DB so mtls.ts has
 * something to map certs to. Idempotent - re-run after rebuilding the PKI.
 * Run with: npm run db:seed (needs DATABASE_URL reachable and pki/out built).
 * SEED_ADMIN_CERT names a person's certificate (PEM, readable by the server) to make the first
 * administrator: their email is the certificate's CN. Then no sample identities are seeded, even
 * if the PKI has them. A PKI built with PKI_SAMPLES=0 has none, so it needs SEED_ADMIN_CERT.
 *
 * Called by: setup.ps1, migrateAndSeed() in tests/lib/test-stack.mjs, and people by hand. Exits 1 on
 * any error.
 */
import { existsSync, readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { join } from "node:path";
import { and, eq, ne } from "drizzle-orm";
import { db } from "./index.ts";
import { certs, devices, users } from "./schema.ts";
import { insertUserWithNumber } from "../utils/user-number.ts";
import { keyFingerprint } from "../utils/device-keys.ts";
import { issuerOf } from "../utils/trust.ts";

/** The PKI folder: PKI_OUT in the containers, the checkout's pki/out otherwise. */
const PKI_OUT = process.env.PKI_OUT ?? join(process.cwd(), "..", "pki", "out");

/**
 * Reads a certificate file into the facts a certs row needs (fingerprint, serial, subject, validity, SPKI).
 * Called by: seedAdmin() and main().
 * @param path - the .crt file to read.
 * @returns the columns certs needs besides owner, hierarchy and issuer.
 */
function certInfo(path: string) {
  const cert = new X509Certificate(readFileSync(path));
  return {
    fingerprintSha256: cert.fingerprint256.replace(/:/g, "").toUpperCase(),
    serialNumber: cert.serialNumber,
    subject: cert.subject.replace(/\n/g, ", "),
    notBefore: new Date(cert.validFrom),
    notAfter: new Date(cert.validTo),
    publicKeySpkiDer: cert.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
  };
}

/**
 * The trust directory's id for the CA that signed a person's certificate.
 * Called by: seedAdmin() and main().
 * @param path - the .crt file.
 * @returns the generation id in generations.json.
 * @throws when no users issuer signed it.
 */
function userIssuer(path: string): string {
  const issuer = issuerOf(new X509Certificate(readFileSync(path)));
  if (issuer?.role !== "users")
    throw new Error(
      `${path} was not issued by a user CA of the trust directory`,
    );
  return issuer.id;
}

/**
 * Inserts/updates one certs row by fingerprint (async), first dropping stale
 * rows with the same issuer+serial from an earlier PKI build.
 * Called by: seedAdmin() and main().
 * @param ownerType - "user" or "device".
 * @param ownerId - the users/devices row id.
 * @param hierarchy - "classical" or "pq".
 * @param issuer - the CA's id (userIssuer, or "pq").
 * @param info - certInfo() output for the certificate file.
 */
async function upsertCert(
  ownerType: "user" | "device",
  ownerId: string,
  hierarchy: "classical" | "pq",
  issuer: string,
  info: ReturnType<typeof certInfo>,
) {
  // make-pki.sh numbers every build's certificates from 1001, so after a rebuild (or a
  // second PKI folder) the previous build's row holds this hierarchy and serial under a
  // different fingerprint. That certificate's CA is gone, so it can never sign in again:
  // drop it, or the insert below fails on certs_issuer_serial_idx.
  const stale = await db
    .delete(certs)
    .where(
      and(
        eq(certs.hierarchy, hierarchy),
        eq(certs.issuer, issuer),
        eq(certs.serialNumber, info.serialNumber),
        ne(certs.fingerprintSha256, info.fingerprintSha256),
      ),
    )
    .returning({ subject: certs.subject });
  for (const s of stale)
    console.log(
      `replaced earlier PKI build's certificate ${hierarchy} serial ${info.serialNumber} (${s.subject})`,
    );
  await db
    .insert(certs)
    .values({ ownerType, ownerId, hierarchy, issuer, ...info })
    .onConflictDoUpdate({
      target: certs.fingerprintSha256,
      set: { ownerType, ownerId, hierarchy, issuer, ...info },
    });
}

/**
 * Makes the SEED_ADMIN_CERT person the first administrator (async): creates
 * the user from the cert CN if absent, sets isAdmin, enrolls the cert.
 * Called by: main(), when SEED_ADMIN_CERT is set.
 * @param certPath - PEM certificate readable by the server; CN must be an email.
 * @throws when the CN isn't an email address.
 */
async function seedAdmin(certPath: string) {
  const pem = new X509Certificate(readFileSync(certPath));
  const email = /CN=([^\n,]+)/.exec(pem.subject)?.[1]?.trim();
  if (!email || !email.includes("@")) {
    throw new Error(
      `SEED_ADMIN_CERT: the subject CN must be the person's email, got "${pem.subject}"`,
    );
  }
  const [found] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  const row = found
    ? (
        await db
          .update(users)
          .set({ isAdmin: true })
          .where(eq(users.id, found.id))
          .returning()
      )[0]
    : await insertUserWithNumber({ email, displayName: email, isAdmin: true });
  const info = certInfo(certPath);
  await upsertCert("user", row.id, "classical", userIssuer(certPath), info);
  console.log(
    `seeded administrator ${email} (cert ${info.fingerprintSha256.slice(0, 16)}...)`,
  );
}

/**
 * Seeds the sample identities (alice/bob/carol/mallory, device-01) or, when SEED_ADMIN_CERT is set,
 * only that administrator. Async.
 * Called by: this script, at the bottom.
 */
async function main() {
  // A real deployment: never enroll the sample people beside its administrator (their .p12
  // password is public, and alice would become an administrator again on every seed).
  if (process.env.SEED_ADMIN_CERT) {
    await seedAdmin(process.env.SEED_ADMIN_CERT);
    return;
  }
  if (!existsSync(join(PKI_OUT, "web", "users", "alice.crt"))) {
    console.log(
      `no sample identities in ${PKI_OUT} (built with PKI_SAMPLES=0), so no samples seeded`,
    );
    return;
  }
  // PKI_USER_DOMAIN is what make-pki.sh was given (default rudrm.test).
  const domain = process.env.PKI_USER_DOMAIN ?? "rudrm.test";
  const classicalUsers = [
    {
      key: "alice",
      email: `alice@${domain}`,
      displayName: "Alice (creator, admin)",
      isAdmin: true,
    },
    {
      key: "bob",
      email: `bob@${domain}`,
      displayName: "Bob (recipient)",
      isAdmin: false,
    },
    {
      key: "carol",
      email: `carol@${domain}`,
      displayName: "Carol (unauthorized)",
      isAdmin: false,
    },
    {
      key: "mallory",
      email: `mallory@${domain}`,
      displayName: "Mallory (revoked)",
      isAdmin: false,
    },
  ];

  for (const u of classicalUsers) {
    // The sample identities' roles are reset on every seed; status and
    // canReceive changes made in the admin pages are kept, and so is the
    // user number a person already has.
    const [found] = await db
      .select()
      .from(users)
      .where(eq(users.email, u.email))
      .limit(1);
    const userRow = found
      ? (
          await db
            .update(users)
            .set({ displayName: u.displayName, isAdmin: u.isAdmin })
            .where(eq(users.id, found.id))
            .returning()
        )[0]
      : await insertUserWithNumber({
          email: u.email,
          displayName: u.displayName,
          isAdmin: u.isAdmin,
        });

    const path = join(PKI_OUT, "web", "users", `${u.key}.crt`);
    const info = certInfo(path);
    await upsertCert("user", userRow.id, "classical", userIssuer(path), info);
    console.log(
      `seeded user ${u.email} (cert ${info.fingerprintSha256.slice(0, 16)}...)`,
    );
  }

  // device-01 stands in for an enrolled Tier E machine (rudrm-agent). The name is
  // how an earlier seed is found again.
  const [existingDevice] = await db
    .select()
    .from(devices)
    .where(eq(devices.name, "alice-laptop (Tier E, device-01)"))
    .limit(1);

  const deviceRow =
    existingDevice ??
    (
      await db
        .insert(devices)
        .values({ name: "alice-laptop (Tier E, device-01)" })
        .returning()
    )[0];

  const deviceInfo = certInfo(join(PKI_OUT, "pq", "devices", "device-01.crt"));
  // The certs row is only for mTLS (/api/whoami); the keys on the device row are
  // what attestation checks.
  await upsertCert("device", deviceRow.id, "pq", "pq", deviceInfo);
  await db
    .update(devices)
    .set({
      mldsaSpkiDer: deviceInfo.publicKeySpkiDer,
      keyFingerprint: keyFingerprint(deviceInfo.publicKeySpkiDer),
      status: "active",
    })
    .where(eq(devices.id, deviceRow.id));
  console.log(
    `seeded device ${deviceRow.name} (cert ${deviceInfo.fingerprintSha256.slice(0, 16)}...)`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
