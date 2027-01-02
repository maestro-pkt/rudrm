// A small outside service that runs the whole OAuth flow: it asks you for permission, gets tokens
// and creates a held item. Node 24.7 or later, no packages. See site/reference/oauth.md.
//
//   RUDRM=https://drm.example.com CLIENT_ID=<uuid> \
//   CERT=service.crt KEY=service.key CA=ca-bundle.pem \
//   TLS_CERT=localhost.crt TLS_KEY=localhost.key node oauth-service.mjs
//
// CERT and KEY are the certificate registered for the service (Admin > Services). TLS_CERT and
// TLS_KEY serve this program's own https address, https://localhost:9443/callback: register that
// as its redirect address.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:https";

const env = (name) => {
  if (!process.env[name]) throw new Error(`set ${name}`);
  return process.env[name];
};
const rudrm = new URL(env("RUDRM"));
const clientId = env("CLIENT_ID");
const port = Number(process.env.PORT ?? 9443);
const redirectUri = `https://localhost:${port}/callback`;
const mtls = {
  cert: readFileSync(env("CERT")),
  key: readFileSync(env("KEY")),
  ca: readFileSync(env("CA")),
  ecdhCurve: "X25519MLKEM768",
};

/** One request to RUDRM with the service's certificate. */
function call(method, path, { token, form, json } = {}) {
  const body = form
    ? new URLSearchParams(form).toString()
    : json
      ? JSON.stringify(json)
      : undefined;
  const headers = {
    ...(body
      ? {
          "content-type": form
            ? "application/x-www-form-urlencoded"
            : "application/json",
        }
      : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = request(
      new URL(path, rudrm),
      { ...mtls, method, headers },
      (res) => {
        let text = "";
        res.on("data", (d) => (text += d));
        res.on("end", () =>
          res.statusCode < 300
            ? resolve(JSON.parse(text))
            : reject(new Error(`${res.statusCode}: ${text}`)),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

// What one visit to the start page needs when the person comes back.
const waiting = new Map();

createServer(
  { cert: readFileSync(env("TLS_CERT")), key: readFileSync(env("TLS_KEY")) },
  async (req, res) => {
    const url = new URL(req.url, redirectUri);
    try {
      if (url.pathname === "/") {
        const state = randomBytes(16).toString("base64url");
        const verifier = randomBytes(32).toString("base64url");
        waiting.set(state, verifier);
        const query = new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: redirectUri,
          state,
          scope: "content:submit readers:read",
          code_challenge: createHash("sha256")
            .update(verifier)
            .digest("base64url"),
          code_challenge_method: "S256",
        });
        res
          .writeHead(302, {
            location: new URL(`/oauth/authorize?${query}`, rudrm).href,
          })
          .end();
        return;
      }
      if (url.pathname !== "/callback") return res.writeHead(404).end();
      // `state` ties the reply to a visit made here, and `iss` to this server (RFC 9207).
      const verifier = waiting.get(url.searchParams.get("state"));
      waiting.delete(url.searchParams.get("state"));
      if (!verifier || url.searchParams.get("iss") !== rudrm.origin)
        throw new Error("this reply isn't one I asked for");
      if (url.searchParams.has("error"))
        throw new Error(url.searchParams.get("error"));
      const tokens = await call("POST", "/oauth/token", {
        form: {
          grant_type: "authorization_code",
          client_id: clientId,
          code: url.searchParams.get("code"),
          code_verifier: verifier,
          redirect_uri: redirectUri,
        },
      });
      const now = Date.now();
      const item = await call("POST", "/api/content", {
        token: tokens.access_token,
        json: {
          title: "Sent by the example service",
          contentType: "text",
          text: "Release me in RUDRM.",
          notBefore: new Date(now).toISOString(),
          notAfter: new Date(now + 7 * 86_400_000).toISOString(),
          allowedTiers: ["D"],
        },
      });
      // A real service keeps tokens.refresh_token, secretly, and uses each one once.
      res
        .writeHead(200, { "content-type": "text/plain; charset=utf-8" })
        .end(
          `Created a held item. Release it at ${new URL(`/content/${item.id}`, rudrm)}\n`,
        );
    } catch (e) {
      res
        .writeHead(400, { "content-type": "text/plain; charset=utf-8" })
        .end(e.message);
    }
  },
).listen(port, "127.0.0.1", () =>
  console.log(`open https://localhost:${port}/`),
);
