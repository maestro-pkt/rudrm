/**
 * @module utils/license-signer
 * The ML-DSA-87 key that signs licenses, clip grants and attestation tokens.
 * LICENSE_SIGNER picks where it lives (default: the same as KMS_PROVIDER):
 *
 *   file   pki/out/pq/license/license-signing.{key,crt} from make-pki.sh, in
 *          this process's memory. Dev only.
 *   kmip   a non-exportable ML-DSA-87 key in the KMIP server
 *          (KMIP_LICENSE_KEY_ID), with its certificate, issued by our PQ
 *          intermediate, at LICENSE_SIGNING_CERT. The private key never
 *          reaches this process.
 *   openbao  a non-exportable mldsa-87 key in OpenBao Transit (OPENBAO_LICENSE_KEY),
 *          certified the same way (OPENBAO_LICENSE_CERT).
 *
 * LICENSE_SIGNING_CERT, when set, overrides the backend's certificate path.
 *
 * Verification always happens here, against the certificate's public key, so
 * it stays fast and works the same with either signer. Every signature the
 * KMS returns is checked against the certificate before it's used: a key that
 * doesn't match its certificate fails the first request loudly, not a
 * client later. Loaded once at first use; restart after re-issuing.
 */
import { createPrivateKey, X509Certificate, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { kmipSign } from "./kmip.ts";
import { checkKeyName, openbaoSign } from "./openbao.ts";
import { timed } from "./metrics.ts";
import { signMlDsa87, verifyMlDsa87 } from "./pqc.ts";
import { kmsProvider, parseProvider, type KmsProvider } from "./kms.ts";

const PKI_OUT = process.env.PKI_OUT ?? join(process.cwd(), "..", "pki", "out");

/**
 * Where the license-signing key lives: LICENSE_SIGNER if set, else KMS_PROVIDER.
 * Called by: load().
 */
export function licenseSignerProvider(): KmsProvider {
  return process.env.LICENSE_SIGNER
    ? parseProvider(process.env.LICENSE_SIGNER, "LICENSE_SIGNER")
    : kmsProvider();
}

/** The loaded signer: certificate PEM, verify key, and the (async) signing function. */
interface Signer {
  certPem: string;
  publicKey: KeyObject;
  sign: (data: Buffer) => Promise<Buffer>;
}

/** The loaded signer; undefined until first use. */
let signer: Signer | undefined;

/**
 * Loads the signer for the configured provider: file key+crt, or a KMS key named by env with its
 * certificate. Throws if a needed path/env is missing.
 * Called by: get().
 */
function load(): Signer {
  const provider = licenseSignerProvider();
  if (provider !== "file") {
    const certPath =
      process.env.LICENSE_SIGNING_CERT ||
      (provider === "kmip"
        ? process.env.KMIP_LICENSE_CERT
        : process.env.OPENBAO_LICENSE_CERT);
    if (!certPath)
      throw new Error(
        `the ${provider} license signer needs LICENSE_SIGNING_CERT (or ${provider === "kmip" ? "KMIP" : "OPENBAO"}_LICENSE_CERT)`,
      );
    const certPem = readFileSync(certPath, "utf8");
    // Each branch reads its key name once, now, so a bad setting fails at load and not at the
    // first signature.
    const sign =
      provider === "kmip"
        ? (
            (keyId) => (data: Buffer) =>
              timed("mldsa_sign", () => kmipSign(keyId, data))
          )(process.env.KMIP_LICENSE_KEY_ID || "rudrm-license-87")
        : (
            (key) => (data: Buffer) =>
              timed("mldsa_sign", () => openbaoSign(key, data))
          )(
            checkKeyName(
              process.env.OPENBAO_LICENSE_KEY || "rudrm-license-87",
              "OPENBAO_LICENSE_KEY",
            ),
          );
    return { certPem, publicKey: new X509Certificate(certPem).publicKey, sign };
  }
  const certPem = readFileSync(
    join(PKI_OUT, "pq", "license", "license-signing.crt"),
    "utf8",
  );
  const privateKey = createPrivateKey(
    readFileSync(join(PKI_OUT, "pq", "license", "license-signing.key")),
  );
  return {
    certPem,
    publicKey: new X509Certificate(certPem).publicKey,
    sign: async (data) => signMlDsa87(privateKey, data),
  };
}

/**
 * The cached signer, loaded on first use (restart to pick up a re-issued cert/key).
 * Called by: licenseSigningCertPem(), licenseVerifyKey() and signWithLicenseKey().
 */
function get(): Signer {
  if (!signer) {
    const loaded = load();
    if (loaded.publicKey.asymmetricKeyType !== "ml-dsa-87") {
      throw new Error(
        "the license-signing certificate must hold an ML-DSA-87 key; re-issue it (site/maintain/upgrade.md)",
      );
    }
    signer = loaded;
  }
  return signer;
}

/**
 * The signing certificate (PEM), for GET /api/license/signer. Loaded once; restart after re-issuing it.
 * Called by: api/license/signer.get.ts.
 */
export function licenseSigningCertPem(): string {
  return get().certPem;
}

/**
 * The public key of the signing certificate, for token verification.
 * Called by: verifyCompact() and verifyLicenseToken() in utils/license-token.ts.
 * @returns the key object from the loaded certificate.
 */
export function licenseVerifyKey(): KeyObject {
  return get().publicKey;
}

/**
 * Signs `data` with the license key (async) and verifies the result against
 * the certificate before returning it - a KMS key that doesn't match its
 * cert fails here, loudly, not at a client later.
 * Called by: signCompact() in utils/license-token.ts.
 * @param data - bytes to sign.
 * @returns the raw ML-DSA-87 signature.
 * @throws when the produced signature doesn't verify.
 */
export async function signWithLicenseKey(data: Buffer): Promise<Buffer> {
  const s = get();
  const sig = await s.sign(data);
  if (!verifyMlDsa87(s.publicKey, data, sig)) {
    throw new Error(
      "the license-signing key doesn't match its certificate (LICENSE_SIGNING_CERT)",
    );
  }
  return sig;
}
