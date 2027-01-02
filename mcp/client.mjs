/**
 * @module mcp/client
 * The RUDRM integration API over mutual TLS with the person's own certificate, limited to the
 * creator routes below: nothing here can get a license, a lease, a segment or a clip, so nothing
 * that uses it can read protected content.
 */
import { readFileSync } from "node:fs";
import { request } from "node:https";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** Every request this program may make. */
const ALLOWED = [
  ["POST", /^\/api\/recipients\/check$/],
  ["POST", /^\/api\/content$/],
  ["GET", /^\/api\/content\?limit=\d+&offset=\d+$/],
  ["GET", new RegExp(`^/api/content/${UUID}$`, "i")],
  ["PATCH", new RegExp(`^/api/content/${UUID}$`, "i")],
  ["GET", new RegExp(`^/api/content/${UUID}/readers$`, "i")],
  ["PUT", new RegExp(`^/api/content/${UUID}/body$`, "i")],
  ["POST", /^\/api\/invitations$/],
  ["GET", /^\/api\/groups$/],
  ["POST", /^\/api\/groups$/],
  ["PATCH", new RegExp(`^/api/groups/${UUID}$`, "i")],
  ["DELETE", new RegExp(`^/api/groups/${UUID}$`, "i")],
];

/**
 * The connection settings from the environment: RUDRM_URL, the person's certificate as RUDRM_P12
 * or as RUDRM_CERT (PEM, certificate and key), its RUDRM_P12_PASSWORD or RUDRM_KEY_PASSWORD, and
 * RUDRM_CA for a server certificate the computer doesn't already trust.
 * @param env - process.env.
 * @throws when RUDRM_URL or a certificate is missing, or a file can't be read.
 */
export function settings(env = process.env) {
  if (!env.RUDRM_URL?.startsWith("https://"))
    throw new Error("set RUDRM_URL to the server's https address");
  const tls = {};
  if (env.RUDRM_P12) {
    tls.pfx = readFileSync(env.RUDRM_P12);
    tls.passphrase = env.RUDRM_P12_PASSWORD;
  } else if (env.RUDRM_CERT) {
    tls.cert = tls.key = readFileSync(env.RUDRM_CERT);
    tls.passphrase = env.RUDRM_KEY_PASSWORD;
  } else
    throw new Error("set RUDRM_P12 or RUDRM_CERT to your certificate and key");
  if (env.RUDRM_CA) tls.ca = readFileSync(env.RUDRM_CA);
  return { url: env.RUDRM_URL, tls };
}

/**
 * One API call.
 * @param config - settings().
 * @param method - HTTP method.
 * @param path - with its query.
 * @param body - sent as JSON.
 * @returns the parsed reply.
 * @throws for a request not on the list above, a failed connection, or an error status (with the
 *   server's reason).
 */
export function api(config, method, path, body) {
  if (!ALLOWED.some(([m, re]) => m === method && re.test(path))) {
    return Promise.reject(
      new Error(`${method} ${path} is not something this program does`),
    );
  }
  const text = body === undefined ? undefined : JSON.stringify(body);
  const headers =
    text === undefined
      ? {}
      : {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(text),
        };
  return new Promise((resolve, reject) => {
    const req = request(
      new URL(path, config.url),
      { ...config.tls, method, headers },
      (res) => {
        let reply = "";
        res
          .setEncoding("utf8")
          .on("data", (chunk) => (reply += chunk))
          .on("end", () => {
            let data;
            try {
              data = JSON.parse(reply);
            } catch {
              return reject(
                new Error(
                  `${res.statusCode}: the server didn't answer with JSON`,
                ),
              );
            }
            if (res.statusCode >= 400)
              reject(
                new Error(
                  `${res.statusCode}: ${data.statusMessage ?? "refused"}`,
                ),
              );
            else resolve(data);
          });
      },
    );
    req.setTimeout(120_000, () =>
      req.destroy(new Error("the server took too long")),
    );
    req.on("error", reject).end(text);
  });
}
