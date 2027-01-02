/**
 * @module utils/openbao
 * A small client for OpenBao's Transit engine (https://openbao.org, MPL-2.0; the Linux
 * Foundation's fork of HashiCorp Vault). The same three calls RUDRM makes of a KMIP server:
 * encrypt and decrypt with a non-exportable aes256-gcm96 key, and sign with a non-exportable
 * mldsa-87 key (pure ML-DSA-87, empty context: it verifies with node:crypto as-is; checked
 * against OpenBao 2.7.3). Keys never leave OpenBao.
 *
 * Authentication is OpenBao's TLS certificate method: the server logs in with
 * OPENBAO_CLIENT_CERT/KEY (CN rudrm-server, from a CA made for this link alone,
 * deploy/kms/make-kms-certs.sh) to the cert role OPENBAO_CERT_ROLE, and gets a short-lived token
 * whose policy allows exactly those three calls on those two keys, and reading and changing its
 * own database password (deploy/openbao/openbao-init.sh). The token is renewed by logging in
 * again shortly before it expires, or once after a 403. Used by utils/kms.ts,
 * utils/license-signer.ts and server/db/index.ts.
 */
import { Agent, request } from "node:https";
import { readFileSync } from "node:fs";

/** OpenBao endpoint/mount/role + the keep-alive mTLS agent, loaded once from the environment. */
interface Config {
  addr: string;
  mount: string;
  role: string;
  agent: Agent;
}

let cfg: Config | undefined;
// The token in use, and the login under way, if any: callers that need one at once share it.
let token: { value: string; expiresAt: number } | undefined;
let loggingIn: Promise<string> | undefined;

/**
 * Whether OpenBao is configured at all (OPENBAO_ADDR set); deeper checks happen in config().
 * Called by: unwrapOpenbao() in utils/kms.ts and server/db/index.ts.
 */
export function openbaoConfigured(): boolean {
  return Boolean(process.env.OPENBAO_ADDR);
}

/**
 * Loads and caches the OpenBao config + keep-alive mTLS agent.
 * Called by: call(), login() and transit().
 * @returns the cached config.
 * @throws when OPENBAO_ADDR/OPENBAO_CLIENT_CERT/OPENBAO_CLIENT_KEY/OPENBAO_CA is missing, the address is not https, or a file is unreadable.
 */
function config(): Config {
  if (cfg) return cfg;
  const addr = process.env.OPENBAO_ADDR;
  const cert = process.env.OPENBAO_CLIENT_CERT;
  const key = process.env.OPENBAO_CLIENT_KEY;
  const ca = process.env.OPENBAO_CA;
  if (!addr || !cert || !key || !ca) {
    throw new Error(
      "OpenBao needs OPENBAO_ADDR, OPENBAO_CLIENT_CERT, OPENBAO_CLIENT_KEY and OPENBAO_CA",
    );
  }
  if (!addr.startsWith("https://"))
    throw new Error("OPENBAO_ADDR must be https://");
  const mount = process.env.OPENBAO_TRANSIT_MOUNT || "transit";
  if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(mount))
    throw new Error("bad OPENBAO_TRANSIT_MOUNT");
  cfg = {
    addr: addr.replace(/\/+$/, ""),
    mount,
    role: process.env.OPENBAO_CERT_ROLE || "rudrm-server",
    agent: new Agent({
      keepAlive: true,
      maxSockets: 16,
      cert: readFileSync(cert),
      key: readFileSync(key),
      ca: readFileSync(ca),
    }),
  };
  return cfg;
}

/**
 * Key names go into URL paths and the stored DEK format, so keep them plain.
 * Called by: wrapOpenbao() in utils/kms.ts and load() in utils/license-signer.ts.
 * @param name - the candidate key name.
 * @param envName - which env var it came from (for the error message).
 * @returns the name, unchanged.
 * @throws when the name holds characters outside [A-Za-z0-9._-].
 */
export function checkKeyName(name: string, envName: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(name))
    throw new Error(
      `${envName} may hold only letters, digits, '.', '_' and '-'`,
    );
  return name;
}

/** One OpenBao API reply: HTTP status plus the parsed JSON body (if any). */
interface Reply {
  status: number;
  body: any;
  text: string;
}

/**
 * One HTTPS call to OpenBao (async): JSON in/out, optional bearer token.
 * Called by: login() and authed().
 * @param method - HTTP method.
 * @param path - path under /v1/.
 * @param body - JSON body, or undefined for a body-less call.
 * @param authToken - the Transit token, when the call needs one.
 * @returns the reply, whatever its status; a body that is not JSON reads as empty.
 * @throws on a transport error or timeout.
 */
function call(
  method: string,
  path: string,
  body: unknown,
  authToken?: string,
): Promise<Reply> {
  const c = config();
  const payload =
    body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const headers: Record<string, string | number> = {};
  if (payload) {
    headers["content-type"] = "application/json";
    headers["content-length"] = payload.length;
  }
  if (authToken) headers["x-vault-token"] = authToken;
  return new Promise((resolve, reject) => {
    const req = request(
      `${c.addr}/v1/${path}`,
      { method, agent: c.agent, headers, timeout: 10_000 },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d: Buffer) => chunks.push(d));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: any;
          try {
            parsed = text ? JSON.parse(text) : {};
          } catch {
            parsed = {};
          }
          resolve({ status: res.statusCode ?? 0, body: parsed, text });
        });
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error(`OpenBao ${path}: timed out`)),
    );
    req.on("error", reject);
    req.end(payload);
  });
}

/**
 * Certificate-auth login (async): gets a new token and keeps it for the next calls. Concurrent
 * logins share one flight.
 * Called by: authed(), when there is no valid token.
 */
function login(): Promise<string> {
  if (!loggingIn) {
    loggingIn = (async () => {
      const r = await call("POST", "auth/cert/login", { name: config().role });
      const auth = r.body?.auth;
      if (r.status !== 200 || !auth?.client_token) {
        throw new Error(
          `OpenBao login failed (${r.status}): ${(r.body?.errors ?? []).join("; ").slice(0, 200)}`,
        );
      }
      // Renew a minute early. A TTL under two minutes counts as two: if the token ends sooner,
      // authed() logs in again after the 403.
      const ttl = Math.max(Number(auth.lease_duration) || 0, 120);
      token = {
        value: auth.client_token,
        expiresAt: Date.now() + (ttl - 60) * 1000,
      };
      return token.value;
    })().finally(() => {
      loggingIn = undefined;
    });
  }
  return loggingIn;
}

/**
 * One authenticated call (async), re-logging in once after a 403.
 * Called by: transit() and the database password calls.
 * @param method - HTTP method.
 * @param path - path under /v1/.
 * @param body - JSON body, if any.
 * @returns the reply, whatever its status.
 */
async function authed(
  method: string,
  path: string,
  body?: unknown,
): Promise<Reply> {
  const r = await call(
    method,
    path,
    body,
    token && token.expiresAt > Date.now() ? token.value : await login(),
  );
  if (r.status !== 403) return r;
  token = undefined;
  return call(method, path, body, await login());
}

/**
 * What OpenBao said went wrong. Its errors name paths and keys, never key material or the input.
 * Called by: the calls below.
 * @param what - the operation, for the message.
 * @param r - the reply.
 */
const failure = (what: string, r: Reply) =>
  new Error(
    `OpenBao ${what} failed (${r.status}): ${(r.body?.errors ?? []).join("; ").slice(0, 200)}`,
  );

/**
 * The current password of the server's Postgres account, which OpenBao changes daily (async).
 * Called by: server/db/index.ts, for each new connection.
 */
export async function openbaoDatabasePassword(): Promise<string> {
  const r = await authed("GET", "database/static-creds/rudrm-app");
  if (r.status !== 200 || typeof r.body?.data?.password !== "string")
    throw failure("database password", r);
  return r.body.data.password;
}

/**
 * Makes OpenBao set a new password on that account now (async).
 * Called by: checkPassword() in server/db/index.ts, when Postgres refuses the current one.
 */
export async function openbaoRotateDatabasePassword(): Promise<void> {
  const r = await authed("POST", "database/rotate-role/rudrm-app", {});
  if (r.status !== 200 && r.status !== 204)
    throw failure("database password change", r);
}

/**
 * One Transit call (async).
 * Called by: openbaoEncrypt(), openbaoDecrypt() and openbaoSign().
 * @param op - "encrypt" | "decrypt" | "sign".
 * @param keyName - the Transit key name.
 * @param body - the Transit request fields.
 * @returns the response `data` object.
 * @throws on a non-success OpenBao reply (its errors name paths/keys, never key material).
 */
async function transit(
  op: string,
  keyName: string,
  body: Record<string, unknown>,
): Promise<any> {
  const r = await authed("POST", `${config().mount}/${op}/${keyName}`, body);
  if (r.status !== 200 || !r.body?.data) throw failure(op, r);
  return r.body.data;
}

/**
 * Returns OpenBao's ciphertext string ("vault:v<n>:<base64>"); the key version is inside it. (async)
 * Called by: wrapOpenbao() in utils/kms.ts.
 * @param keyName - the Transit encryption key.
 * @param data - plaintext to encrypt.
 */
export async function openbaoEncrypt(
  keyName: string,
  data: Buffer,
): Promise<string> {
  const d = await transit("encrypt", keyName, {
    plaintext: data.toString("base64"),
  });
  if (typeof d.ciphertext !== "string")
    throw new Error("OpenBao encrypt: no ciphertext");
  return d.ciphertext;
}

/**
 * Decrypts an OpenBao Transit ciphertext (async). The key version inside the string selects the key
 * material.
 * Called by: unwrapOpenbao() in utils/kms.ts.
 */
export async function openbaoDecrypt(
  keyName: string,
  ciphertext: string,
): Promise<Buffer> {
  const d = await transit("decrypt", keyName, { ciphertext });
  if (typeof d.plaintext !== "string")
    throw new Error("OpenBao decrypt: no plaintext");
  return Buffer.from(d.plaintext, "base64");
}

/**
 * Signs `data` with a Transit signing key; returns the raw signature bytes. (async)
 * Called by: the signer that load() makes in utils/license-signer.ts.
 */
export async function openbaoSign(
  keyName: string,
  data: Buffer,
): Promise<Buffer> {
  const d = await transit("sign", keyName, { input: data.toString("base64") });
  const m =
    typeof d.signature === "string"
      ? /^vault:v\d+:([A-Za-z0-9+/=]+)$/.exec(d.signature)
      : null;
  if (!m) throw new Error("OpenBao sign: unexpected signature format");
  return Buffer.from(m[1], "base64");
}
