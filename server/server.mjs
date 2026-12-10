// Custom HTTPS entry (plan.md §10). Wraps the Nitro `node-listener` build
// output with Node's https server so we control mTLS + the hybrid-PQ TLS
// group, instead of taking whatever Nitro's own node-server preset would do.
// Only works against a build (`npm run build`), not `nuxi dev` - the dev
// server owns its own listener and has no hook for this.
import { createServer } from "node:https";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkiOut = process.env.PKI_OUT ?? join(__dirname, "..", "pki", "out");

for (const rel of [
  "classical/server/server.crt",
  "classical/server/server.key",
  "classical/ca-bundle.pem",
  "pq/ca-bundle.pem",
]) {
  if (!existsSync(join(pkiOut, rel))) {
    throw new Error(
      `missing ${join(pkiOut, rel)} - run pki/make-pki.sh first (see pki/README.md), ` +
        `or set PKI_OUT to point at an existing out/ directory`,
    );
  }
}

const { handler } = await import("./.output/server/index.mjs");

// The server's own TLS leaf is the classical ECDSA cert, not a PQ one:
// browsers don't validate ML-DSA-signed leaf certs, only the hybrid-PQ KEX
// group below. The `ca` list covers both hierarchies because *client*
// certs come from either one (browsers via classical, drm-agent via PQ) -
// see CLAUDE.md "mTLS enforcement".
const tlsOptions = {
  cert: readFileSync(join(pkiOut, "classical/server/server.crt")),
  key: readFileSync(join(pkiOut, "classical/server/server.key")),
  ca: [
    readFileSync(join(pkiOut, "classical/ca-bundle.pem")),
    readFileSync(join(pkiOut, "pq/ca-bundle.pem")),
  ],
  requestCert: true,
  // Deliberately not `true`: a hard TLS-layer reject drops the connection
  // before the app can ever respond. server/middleware/mtls.ts enforces
  // "no valid, non-revoked, enrolled cert -> 401" at the HTTP layer instead.
  rejectUnauthorized: false,
  // Hybrid PQ key exchange only (threat model T-10): a client without ML-KEM
  // gets a handshake failure, not a classical-only session that a recorded
  // capture could later be decrypted from. Chrome, Edge, Node 24.7+ and
  // drm-agent (rustls + aws-lc-rs) all offer X25519MLKEM768.
  // TLS_ALLOW_CLASSICAL_KEX=1 re-allows plain X25519, for debugging only.
  ecdhCurve: process.env.TLS_ALLOW_CLASSICAL_KEX === "1" ? "X25519MLKEM768:X25519" : "X25519MLKEM768",
};

const port = Number(process.env.PORT ?? 8443);
const host = process.env.HOST ?? "0.0.0.0";

const server = createServer(tlsOptions, handler);
server.listen(port, host, () => {
  console.log(`PQ-DRM listening on https://${host}:${port}`);
});
