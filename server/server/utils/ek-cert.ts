/**
 * @module utils/ek-cert
 * TPM endorsement key certificates (site/history/tpm-attestation-design.md):
 * the TPM maker's statement that a key lives in a real TPM. The operator puts
 * the makers' root and intermediate certificates (*.crt, *.pem) in
 * DEVICE_EK_CA_DIR; nothing the device sends is trusted as an issuer. No
 * revocation check: TPM makers mostly publish none. `openssl verify` does the
 * chain, as in machine-cert.ts. Called by utils/attestation.ts (createChallenge).
 */
import { execFile } from "node:child_process";
import { createHash, X509Certificate, type KeyObject } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { readAll, toPem } from "./machine-cert.ts";

const run = promisify(execFile);
/** tcg-kp-EKCertificate (TCG EK Credential Profile). Node's `keyUsage` lists extended usages. */
const EK_PURPOSE = "2.23.133.8.1";

/**
 * The outcome of checkEkChain(): the EK public key plus identifiers for the TPM (ekHash) and its
 * maker, or the reason for refusing it.
 */
export type EkCertResult =
  | { ok: true; publicKey: KeyObject; ekHash: string; maker: string }
  | { ok: false; reason: string };

/**
 * A refusal with its reason.
 * Called by: checkEkChain().
 */
const fail = (reason: string): EkCertResult => ({
  ok: false,
  reason: `TPM certificate: ${reason}`,
});

/**
 * `chainDer[0]` is the EK certificate; the rest are intermediates the device offers.
 * Verifies (async) that the chain terminates at a configured maker CA, that the
 * leaf carries the EK-certificate purpose, and reads out its public key.
 * Called by: createChallenge() in utils/attestation.ts.
 * @param chainDer - DER certificates, leaf first (client-supplied).
 * @returns `{ ok: true, publicKey, ekHash, maker }`, or a refusal reason (never throws for a bad chain).
 */
export async function checkEkChain(chainDer: Buffer[]): Promise<EkCertResult> {
  const dir = process.env.DEVICE_EK_CA_DIR;
  let cas = "";
  if (dir) {
    try {
      cas = await readAll(dir, [".crt", ".pem"]);
    } catch {
      /* an unreadable folder is the same as an empty one */
    }
  }
  if (!cas.trim())
    return fail("no TPM maker certificates are configured on the server");

  const [first] = chainDer;
  if (!first) return fail("could not be read");
  // Canonical DER only: Node also takes PEM and ignores trailing bytes, and
  // openssl below must be judging exactly the certificate the key is read from.
  /** Parses one certificate, refusing any but canonical DER. */
  const parsed = (der: Buffer) => {
    const cert = new X509Certificate(der);
    if (!cert.raw.equals(der)) throw new Error("not canonical DER");
    return cert;
  };
  let leaf: X509Certificate;
  try {
    leaf = parsed(first);
    chainDer.slice(1).forEach(parsed);
  } catch {
    return fail("could not be read");
  }
  if (leaf.ca)
    return fail("is a CA certificate, not an endorsement key certificate");
  // A maker's CAs sign other things too. One without the purpose stays unverified.
  if (!leaf.keyUsage?.includes(EK_PURPOSE))
    return fail("is not an endorsement key certificate (no TCG EK purpose)");
  const publicKey = leaf.publicKey;
  if (
    publicKey.asymmetricKeyType !== "rsa" ||
    publicKey.asymmetricKeyDetails?.modulusLength !== 2048
  ) {
    return fail("only an RSA-2048 endorsement key is supported");
  }

  const work = await mkdtemp(join(tmpdir(), "rudrm-ek-"));
  try {
    const offered = chainDer.slice(1);
    await Promise.all([
      writeFile(join(work, "leaf.pem"), toPem(first)),
      // openssl refuses an empty -untrusted file, so without intermediates the leaf stands
      // in; it can't vouch for itself.
      writeFile(
        join(work, "untrusted.pem"),
        (offered.length ? offered : [first]).map(toPem).join(""),
      ),
      writeFile(join(work, "cas.pem"), cas),
    ]);
    try {
      await run(
        "openssl",
        [
          // Without these two, openssl would also trust the system's own CAs.
          "verify",
          "-no-CApath",
          "-no-CAstore",
          "-CAfile",
          join(work, "cas.pem"),
          "-untrusted",
          join(work, "untrusted.pem"),
          join(work, "leaf.pem"),
        ],
        { timeout: 10_000 },
      );
    } catch (e) {
      const text = `${(e as { stderr?: string }).stderr ?? ""}${(e as { stdout?: string }).stdout ?? ""}`;
      const msg = /error \d+ at \d+ depth lookup: (.+)/.exec(text)?.[1]?.trim();
      return fail(
        `was not issued by a trusted TPM maker (${msg ?? "could not be verified"})`,
      );
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }

  return {
    ok: true,
    publicKey,
    // Identifies this TPM across re-enrollments without storing its certificate.
    ekHash: createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" }))
      .digest("hex"),
    maker:
      /(?:^|\n)CN=(.+)/.exec(leaf.issuer)?.[1] ??
      leaf.issuer.replace(/\n/g, ", "),
  };
}
