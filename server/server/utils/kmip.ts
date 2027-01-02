/**
 * @module utils/kmip
 * A small KMIP 2.1 client over the JSON TTLV HTTP binding (POST /kmip/2_1),
 * as served by Eviden KMS (formerly Cosmian KMS). Only the three operations
 * RUDRM needs: Encrypt/Decrypt (AES-GCM under the KEK) and Sign (ML-DSA-87
 * license signing). Keys never leave the KMS; RUDRM sends data and gets
 * ciphertext or a signature back.
 *
 * Authentication is mTLS: the server presents KMIP_CLIENT_CERT/KEY (from a CA
 * made for this link alone, deploy/kms/make-kms-certs.sh; the KMS takes its CN
 * as the username, and only that user owns the keys). KMIP_CA is the CA that
 * signed the KMS's TLS certificate. Used by utils/kms.ts and utils/license-signer.ts.
 *
 * The JSON shapes were captured from `ckms --print-json` against Eviden KMS
 * 5.30.0 and checked live; see site/install/key-backends.md.
 */
import { Agent, request } from "node:https";
import { readFileSync } from "node:fs";

/** KMIP endpoint + mTLS material, loaded once from the environment. */
export interface KmipConfig {
  url: string;
  cert: Buffer;
  key: Buffer;
  ca: Buffer;
}

let cfg: KmipConfig | undefined;
let agent: Agent | undefined;

/**
 * Whether KMIP is configured at all (KMIP_URL set); deeper checks happen in config().
 * Called by: unwrapKmip() in utils/kms.ts.
 */
export function kmipConfigured(): boolean {
  return Boolean(process.env.KMIP_URL);
}

/**
 * Loads and caches the KMIP config + keep-alive mTLS agent.
 * Called by: post().
 * @returns the cached config.
 * @throws when KMIP_URL/KMIP_CLIENT_CERT/KMIP_CLIENT_KEY/KMIP_CA is missing, the URL is not https, or a file is unreadable.
 */
function config(): KmipConfig {
  if (cfg) return cfg;
  const url = process.env.KMIP_URL;
  const certPath = process.env.KMIP_CLIENT_CERT;
  const keyPath = process.env.KMIP_CLIENT_KEY;
  const caPath = process.env.KMIP_CA;
  if (!url || !certPath || !keyPath || !caPath) {
    throw new Error(
      "KMIP needs KMIP_URL, KMIP_CLIENT_CERT, KMIP_CLIENT_KEY and KMIP_CA",
    );
  }
  if (!url.startsWith("https://")) throw new Error("KMIP_URL must be https://");
  cfg = {
    url: url.replace(/\/+$/, ""),
    cert: readFileSync(certPath),
    key: readFileSync(keyPath),
    ca: readFileSync(caPath),
  };
  agent = new Agent({
    keepAlive: true,
    maxSockets: 16,
    cert: cfg.cert,
    key: cfg.key,
    ca: cfg.ca,
  });
  return cfg;
}

/** One KMIP JSON-TTLV node: a tag with an optional type and value. */
type Ttlv = { tag: string; type?: string; value: unknown };

/**
 * A TextString node.
 * Called by: the operations below.
 */
const text = (tag: string, value: string): Ttlv => ({
  tag,
  type: "TextString",
  value,
});
/**
 * A ByteString node: hex in the JSON binding.
 * Called by: the operations below.
 */
const bytes = (tag: string, value: Buffer): Ttlv => ({
  tag,
  type: "ByteString",
  value: value.toString("hex").toUpperCase(),
});
// The CryptographicParameters of every Encrypt and Decrypt here: AES-GCM.
const aesGcm: Ttlv = {
  tag: "CryptographicParameters",
  value: [
    { tag: "BlockCipherMode", type: "Enumeration", value: "GCM" },
    { tag: "CryptographicAlgorithm", type: "Enumeration", value: "AES" },
  ],
};

/**
 * POSTs one KMIP request (async HTTPS over mTLS) and resolves with the response TTLV.
 * Called by: kmipEncrypt(), kmipDecrypt() and kmipSign().
 * @param body - the request TTLV (tag = operation).
 * @throws on transport error, a non-200 status, or a KMS-reported error ("Reason: message" text).
 */
function post(body: Ttlv): Promise<Ttlv> {
  const c = config();
  const payload = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = request(
      `${c.url}/kmip/2_1`,
      {
        method: "POST",
        agent,
        headers: {
          "content-type": "application/json",
          "content-length": payload.length,
        },
        timeout: 10_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d: Buffer) => chunks.push(d));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode !== 200) {
            // The KMS answers errors as "Reason: message" text; it names key ids, never key material.
            reject(
              new Error(
                `KMIP ${body.tag} failed (${res.statusCode}): ${raw.slice(0, 200)}`,
              ),
            );
            return;
          }
          try {
            resolve(JSON.parse(raw) as Ttlv);
          } catch {
            reject(new Error(`KMIP ${body.tag}: response is not JSON`));
          }
        });
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error(`KMIP ${body.tag}: timed out`)),
    );
    req.on("error", reject);
    req.end(payload);
  });
}

/**
 * Finds the child TTLV with `tag` in a response and returns its value as bytes.
 * Called by: kmipEncrypt(), kmipDecrypt() and kmipSign().
 * @param resp - the KMIP response.
 * @param tag - the field tag to extract (hex ByteString).
 * @throws when the response has no such field.
 */
function field(resp: Ttlv, tag: string): Buffer {
  const items = Array.isArray(resp.value) ? (resp.value as Ttlv[]) : [];
  const hit = items.find((i) => i.tag === tag);
  if (!hit || typeof hit.value !== "string")
    throw new Error(`KMIP ${resp.tag}: no ${tag} in response`);
  return Buffer.from(hit.value, "hex");
}

/**
 * AES-GCM under a KMS key; the KMS picks the 96-bit IV (it must, in FIPS mode). (async)
 * Called by: wrapKmip() in utils/kms.ts.
 * @param keyId - the KMS key identifier.
 * @param data - plaintext to encrypt.
 * @returns the IV and tag the KMS made, and the ciphertext.
 */
export async function kmipEncrypt(
  keyId: string,
  data: Buffer,
): Promise<{ iv: Buffer; tag: Buffer; ciphertext: Buffer }> {
  const resp = await post({
    tag: "Encrypt",
    value: [text("UniqueIdentifier", keyId), aesGcm, bytes("Data", data)],
  });
  return {
    iv: field(resp, "IVCounterNonce"),
    tag: field(resp, "AuthenticatedEncryptionTag"),
    ciphertext: field(resp, "Data"),
  };
}

/**
 * Decrypts AES-GCM data under a KMS key (async).
 * Called by: unwrapKmip() in utils/kms.ts.
 * @param keyId - the KMS key identifier.
 * @param iv - the nonce the KMS chose at encryption.
 * @param tag - the authentication tag.
 * @param ciphertext - the ciphertext.
 * @returns the plaintext.
 */
export async function kmipDecrypt(
  keyId: string,
  iv: Buffer,
  tag: Buffer,
  ciphertext: Buffer,
): Promise<Buffer> {
  const resp = await post({
    tag: "Decrypt",
    value: [
      text("UniqueIdentifier", keyId),
      aesGcm,
      bytes("Data", ciphertext),
      bytes("IVCounterNonce", iv),
      bytes("AuthenticatedEncryptionTag", tag),
    ],
  });
  return field(resp, "Data");
}

/**
 * Sign raw data with a KMS private key (ML-DSA-87 for the license signer: pure, empty context). (async)
 * Called by: the signer that load() makes in utils/license-signer.ts.
 * @param keyId - the KMS signing key identifier.
 * @param data - bytes to sign.
 * @returns the raw signature.
 */
export async function kmipSign(keyId: string, data: Buffer): Promise<Buffer> {
  const resp = await post({
    tag: "Sign",
    value: [text("UniqueIdentifier", keyId), bytes("Data", data)],
  });
  return field(resp, "SignatureData");
}
