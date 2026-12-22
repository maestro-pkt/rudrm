/**
 * @module utils/kms
 * Envelope key wrapping (plan.md §2): every segment's DEK is wrapped by a KEK
 * before it is stored in segments.wrapped_dek. wrapKey/unwrapKey are the
 * interface boundary; the backend is chosen by KMS_PROVIDER:
 *
 *   file (default)  a 32-byte KEK in KMS_KEK_PATH, generated on first use.
 *                   Dev only: the KEK sits on the server's disk.
 *   kmip            a non-exportable AES-256 key in a KMIP server (Eviden KMS
 *                   in the `kms` compose profile; any KMIP 2.1 server with the
 *                   JSON binding), id KMIP_KEK_ID. The server sends the DEK and
 *                   gets it back wrapped; the KEK never reaches this process.
 *   openbao         a non-exportable aes256-gcm96 key in OpenBao's Transit engine
 *                   (`openbao` compose profile), name OPENBAO_KEK_KEY. Same idea,
 *                   over OpenBao's REST API (utils/openbao.ts).
 *
 * Wire formats in segments.wrapped_dek:
 *   file:  base64(iv(12) || tag(16) || ciphertext)           (no prefix, as before)
 *   kmip:  "kmip:" + keyId + ":" + base64(iv || tag || ciphertext)
 *   openbao: "openbao:" + keyName + ":" + OpenBao's "vault:v<n>:<base64>" (it carries the key version)
 * Unwrapping goes by the stored format, not by KMS_PROVIDER, so content
 * wrapped before a switch still opens while the old backend is reachable,
 * and a KEK rotation in the KMS keeps old ids working. `npm run kms:rewrap`
 * moves every DEK to the current provider.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { timed } from "./metrics.ts";
import { kmipConfigured, kmipDecrypt, kmipEncrypt } from "./kmip.ts";
import { checkKeyName, openbaoConfigured, openbaoDecrypt, openbaoEncrypt } from "./openbao.ts";

// Envelope key wrapping (plan.md §2): every segment's DEK is wrapped by a KEK
// before it is stored in segments.wrapped_dek. wrapKey/unwrapKey are the
// interface boundary; the backend is chosen by KMS_PROVIDER:
//
//   file (default)  a 32-byte KEK in KMS_KEK_PATH, generated on first use.
//                   Dev only: the KEK sits on the server's disk.
//   kmip            a non-exportable AES-256 key in a KMIP server (Eviden KMS
//                   in the `kms` compose profile; any KMIP 2.1 server with the
//                   JSON binding), id KMIP_KEK_ID. The server sends the DEK and
//                   gets it back wrapped; the KEK never reaches this process.
//   openbao         a non-exportable aes256-gcm96 key in OpenBao's Transit engine
//                   (`openbao` compose profile), name OPENBAO_KEK_KEY. Same idea,
//                   over OpenBao's REST API (utils/openbao.ts).
//
// Wire formats in segments.wrapped_dek:
//   file:  base64(iv(12) || tag(16) || ciphertext)           (no prefix, as before)
//   kmip:  "kmip:" + keyId + ":" + base64(iv || tag || ciphertext)
//   openbao: "openbao:" + keyName + ":" + OpenBao's "vault:v<n>:<base64>" (it carries the key version)
// Unwrapping goes by the stored format, not by KMS_PROVIDER, so content
// wrapped before a switch still opens while the old backend is reachable,
// and a KEK rotation in the KMS keeps old ids working. `npm run kms:rewrap`
// moves every DEK to the current provider.

/** The KMS backends this module can dispatch to. */
export const KMS_PROVIDERS = ["file", "kmip", "openbao"] as const;
/** One KMS backend name. */
export type KmsProvider = (typeof KMS_PROVIDERS)[number];

/**
 * Validates a provider name from the environment (case-insensitive, trimmed).
 * @param value - the raw env value.
 * @param envName - which env var it came from (for the error message).
 * @throws when the value is not one of KMS_PROVIDERS.
 */
export function parseProvider(value: string, envName: string): KmsProvider {
  const p = value.trim().toLowerCase();
  if (!(KMS_PROVIDERS as readonly string[]).includes(p)) {
    throw new Error(`${envName} must be one of ${KMS_PROVIDERS.join(", ")}, not "${p}"`);
  }
  return p as KmsProvider;
}

/** The configured KMS provider (KMS_PROVIDER, default "file"). */
export function kmsProvider(): KmsProvider {
  return parseProvider(process.env.KMS_PROVIDER || "file", "KMS_PROVIDER");
}

const KEK_PATH = process.env.KMS_KEK_PATH ?? join(process.cwd(), ".kms", "kek.bin");

let cachedKek: Buffer | undefined;
/**
 * Loads (or, only for the file provider, creates) the file KEK: cached after
 * first read; a fresh one is written with mode 0600. Only the file provider
 * may create one - under kmip a missing file KEK is an error, never invented.
 * @param create - whether a missing KEK file may be generated.
 */
function fileKek(create: boolean): Buffer {
  if (cachedKek) return cachedKek;
  if (existsSync(KEK_PATH)) {
    cachedKek = readFileSync(KEK_PATH);
  } else {
    // Only the file provider may create a KEK. Under kmip, a missing file KEK
    // means legacy content can't be opened here; say so instead of inventing a key.
    if (!create) throw new Error("this DEK is wrapped under the file KEK, which this server doesn't have (KMS_KEK_PATH)");
    cachedKek = randomBytes(32);
    mkdirSync(dirname(KEK_PATH), { recursive: true });
    writeFileSync(KEK_PATH, cachedKek, { mode: 0o600 });
  }
  return cachedKek;
}

/**
 * The KMIP KEK id (KMIP_KEK_ID, default "rudrm-kek"), restricted to id-safe characters.
 * @throws when the env value holds other characters.
 */
function kmipKekId(): string {
  const id = process.env.KMIP_KEK_ID || "rudrm-kek";
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error("KMIP_KEK_ID may hold only letters, digits, '.', '_' and '-'");
  return id;
}

/** Wraps a DEK under the file KEK: base64(iv || tag || ciphertext), fresh IV per call. */
function wrapFile(dek: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", fileKek(true), iv);
  const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

/** Unwraps a file-wrapped DEK; refuses to invent a KEK unless the file provider is current. */
function unwrapFile(wrapped: string): Buffer {
  const buf = Buffer.from(wrapped, "base64");
  const decipher = createDecipheriv("aes-256-gcm", fileKek(kmsProvider() === "file"), buf.subarray(0, 12), { authTagLength: 16 });
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
}

/** Wraps a DEK with the KMIP KEK (async): "kmip:<keyId>:<base64(iv||tag||ct)>". */
async function wrapKmip(dek: Buffer): Promise<string> {
  const keyId = kmipKekId();
  const { iv, tag, ciphertext } = await kmipEncrypt(keyId, dek);
  if (iv.length !== 12 || tag.length !== 16) throw new Error("KMIP Encrypt returned an unexpected IV or tag size");
  return `kmip:${keyId}:${Buffer.concat([iv, tag, ciphertext]).toString("base64")}`;
}

/** Unwraps a KMIP-wrapped DEK (async), dispatching on the stored key id, not the current provider. */
async function unwrapKmip(wrapped: string): Promise<Buffer> {
  const m = /^kmip:([A-Za-z0-9._-]+):([A-Za-z0-9+/=]+)$/.exec(wrapped);
  if (!m) throw new Error("malformed kmip-wrapped DEK");
  if (!kmipConfigured()) throw new Error("this DEK is wrapped by a KMIP server, and KMIP_URL isn't set");
  const buf = Buffer.from(m[2], "base64");
  return kmipDecrypt(m[1], buf.subarray(0, 12), buf.subarray(12, 28), buf.subarray(28));
}

/** Wraps a DEK with the OpenBao Transit key (async): "openbao:<key>:vault:v<n>:...". */
async function wrapOpenbao(dek: Buffer): Promise<string> {
  const key = checkKeyName(process.env.OPENBAO_KEK_KEY || "rudrm-kek", "OPENBAO_KEK_KEY");
  return `openbao:${key}:${await openbaoEncrypt(key, dek)}`;
}

/** Unwraps an OpenBao-wrapped DEK (async), dispatching on the stored key name/version. */
async function unwrapOpenbao(wrapped: string): Promise<Buffer> {
  const m = /^openbao:([A-Za-z0-9._-]+):(vault:v\d+:[A-Za-z0-9+/=]+)$/.exec(wrapped);
  if (!m) throw new Error("malformed openbao-wrapped DEK");
  if (!openbaoConfigured()) throw new Error("this DEK is wrapped by OpenBao, and OPENBAO_ADDR isn't set");
  return openbaoDecrypt(m[1], m[2]);
}

/**
 * Which backend wrapped this stored DEK (by prefix; unprefixed means file).
 * @param wrapped - the stored segments.wrapped_dek value.
 */
export function wrappedWith(wrapped: string): KmsProvider {
  if (wrapped.startsWith("kmip:")) return "kmip";
  if (wrapped.startsWith("openbao:")) return "openbao";
  return "file";
}

/** Wraps a DEK with the currently configured provider (async). */
async function wrapKeyUntimed(dek: Buffer): Promise<string> {
  const p = kmsProvider();
  return p === "kmip" ? wrapKmip(dek) : p === "openbao" ? wrapOpenbao(dek) : wrapFile(dek);
}

/** Unwraps a DEK by its stored format, whatever the current provider is (async). */
async function unwrapKeyUntimed(wrapped: string): Promise<Buffer> {
  const p = wrappedWith(wrapped);
  return p === "kmip" ? unwrapKmip(wrapped) : p === "openbao" ? unwrapOpenbao(wrapped) : unwrapFile(wrapped);
}

// Timed under rudrm_op_duration_seconds (utils/metrics.ts).
/** Wraps a DEK under the configured KEK provider (async, timed). */
export const wrapKey = (dek: Buffer): Promise<string> => timed("kms_wrap", () => wrapKeyUntimed(dek));
/** Unwraps a DEK by its stored format (async, timed). */
export const unwrapKey = (wrapped: string): Promise<Buffer> => timed("kms_unwrap", () => unwrapKeyUntimed(wrapped));
