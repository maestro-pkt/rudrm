import { Agent, request } from "node:https";
import { readFileSync } from "node:fs";

// A small client for OpenBao's Transit engine (https://openbao.org, MPL-2.0; the Linux
// Foundation's fork of HashiCorp Vault). The same three calls RUDRM makes of a KMIP server:
// encrypt and decrypt with a non-exportable aes256-gcm96 key, and sign with a non-exportable
// mldsa-65 key (pure ML-DSA-65, empty context: it verifies with node:crypto as-is; checked
// against OpenBao 2.7.3). Keys never leave OpenBao.
//
// Authentication is OpenBao's TLS certificate method: the server logs in with
// OPENBAO_CLIENT_CERT/KEY (CN rudrm-server, from our classical CA) to the cert role
// OPENBAO_CERT_ROLE, and gets a short-lived token whose policy allows exactly those three
// calls on those two keys (deploy/openbao/openbao-init.sh). The token is renewed by logging
// in again shortly before it expires, or once after a 403.

interface Config {
  addr: string;
  mount: string;
  role: string;
  agent: Agent;
}

let cfg: Config | undefined;
let token: { value: string; expiresAt: number } | undefined;
let loggingIn: Promise<string> | undefined;

export function openbaoConfigured(): boolean {
  return Boolean(process.env.OPENBAO_ADDR);
}

function config(): Config {
  if (cfg) return cfg;
  const addr = process.env.OPENBAO_ADDR;
  const cert = process.env.OPENBAO_CLIENT_CERT;
  const key = process.env.OPENBAO_CLIENT_KEY;
  const ca = process.env.OPENBAO_CA;
  if (!addr || !cert || !key || !ca) {
    throw new Error("OpenBao needs OPENBAO_ADDR, OPENBAO_CLIENT_CERT, OPENBAO_CLIENT_KEY and OPENBAO_CA");
  }
  if (!addr.startsWith("https://")) throw new Error("OPENBAO_ADDR must be https://");
  const mount = process.env.OPENBAO_TRANSIT_MOUNT || "transit";
  if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(mount)) throw new Error("bad OPENBAO_TRANSIT_MOUNT");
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

/** Key names go into URL paths and the stored DEK format, so keep them plain. */
export function checkKeyName(name: string, envName: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`${envName} may hold only letters, digits, '.', '_' and '-'`);
  return name;
}

interface Reply {
  status: number;
  body: any;
  text: string;
}

function call(method: string, path: string, body: unknown, authToken?: string): Promise<Reply> {
  const c = config();
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const headers: Record<string, string | number> = {};
  if (payload) {
    headers["content-type"] = "application/json";
    headers["content-length"] = payload.length;
  }
  if (authToken) headers["x-vault-token"] = authToken;
  return new Promise((resolve, reject) => {
    const req = request(`${c.addr}/v1/${path}`, { method, agent: c.agent, headers, timeout: 10_000 }, (res) => {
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
    });
    req.on("timeout", () => req.destroy(new Error(`OpenBao ${path}: timed out`)));
    req.on("error", reject);
    req.end(payload);
  });
}

function login(): Promise<string> {
  if (!loggingIn) {
    loggingIn = (async () => {
      const r = await call("POST", "auth/cert/login", { name: config().role });
      const auth = r.body?.auth;
      if (r.status !== 200 || !auth?.client_token) {
        throw new Error(`OpenBao login failed (${r.status}): ${(r.body?.errors ?? []).join("; ").slice(0, 200)}`);
      }
      // Renew a minute early; never trust a TTL under two minutes to be worth caching.
      const ttl = Math.max(Number(auth.lease_duration) || 0, 120);
      token = { value: auth.client_token, expiresAt: Date.now() + (ttl - 60) * 1000 };
      return token.value;
    })().finally(() => {
      loggingIn = undefined;
    });
  }
  return loggingIn;
}

async function transit(op: string, keyName: string, body: Record<string, unknown>): Promise<any> {
  const c = config();
  const path = `${c.mount}/${op}/${keyName}`;
  let tok = token && token.expiresAt > Date.now() ? token.value : await login();
  let r = await call("POST", path, body, tok);
  if (r.status === 403) {
    token = undefined;
    tok = await login();
    r = await call("POST", path, body, tok);
  }
  if (r.status !== 200 || !r.body?.data) {
    // OpenBao's errors name paths and keys, never key material or the input.
    throw new Error(`OpenBao ${op} failed (${r.status}): ${(r.body?.errors ?? []).join("; ").slice(0, 200)}`);
  }
  return r.body.data;
}

/** Returns OpenBao's ciphertext string ("vault:v<n>:<base64>"); the key version is inside it. */
export async function openbaoEncrypt(keyName: string, data: Buffer): Promise<string> {
  const d = await transit("encrypt", keyName, { plaintext: data.toString("base64") });
  if (typeof d.ciphertext !== "string") throw new Error("OpenBao encrypt: no ciphertext");
  return d.ciphertext;
}

export async function openbaoDecrypt(keyName: string, ciphertext: string): Promise<Buffer> {
  const d = await transit("decrypt", keyName, { ciphertext });
  if (typeof d.plaintext !== "string") throw new Error("OpenBao decrypt: no plaintext");
  return Buffer.from(d.plaintext, "base64");
}

/** Signs `data` with a Transit signing key; returns the raw signature bytes. */
export async function openbaoSign(keyName: string, data: Buffer): Promise<Buffer> {
  const d = await transit("sign", keyName, { input: data.toString("base64") });
  const m = typeof d.signature === "string" ? /^vault:v\d+:([A-Za-z0-9+/=]+)$/.exec(d.signature) : null;
  if (!m) throw new Error("OpenBao sign: unexpected signature format");
  return Buffer.from(m[1], "base64");
}
