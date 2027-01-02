/**
 * @module server
 * The entry point of a built server (`npm run start`; the nuxt-mtls service).
 * Custom HTTPS entry (plan.md §10). Wraps the Nitro `node-listener` build
 * output with Node's https server so we control mTLS + the hybrid-PQ TLS
 * group, instead of taking whatever Nitro's own node-server preset would do.
 * Only works against a build (`npm run build`), not `nuxi dev` - the dev
 * server owns its own listener and has no hook for this.
 * Security invariants: requestCert=true but rejectUnauthorized=false, so
 * middleware/mtls.ts answers a proper 401 (a TLS-layer reject would just drop
 * the connection); TLS leaf is always the classical ECDSA cert (browsers
 * don't validate ML-DSA leaves); only X25519MLKEM768 KEX by default
 * (TLS_ALLOW_CLASSICAL_KEX=1 re-allows X25519 for debugging). Also serves the
 * PROXY-protocol listener (real client address for rate limits) and the
 * Prometheus metrics port (METRICS_PORT, default 9464, 0 = off; mutual TLS with METRICS_TLS_DIR).
 */
import { createServer } from "node:https";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { watchTls } from "./tls-context.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkiOut = process.env.PKI_OUT ?? join(__dirname, "..", "pki", "out");

// Browser-facing trust (server/utils/trust.ts) and the server's own certificate, each in a
// directory of its own.
const trustDir = process.env.CLASSICAL_PKI_DIR ?? join(pkiOut, "web");
const serverTlsDir =
  process.env.SERVER_TLS_DIR ?? join(pkiOut, "web", "server");

const tlsFiles = {
  cert: join(serverTlsDir, "server.crt"),
  key: join(serverTlsDir, "server.key"),
  classicalCa: join(trustDir, "ca-bundle.pem"),
  pqCa: join(pkiOut, "pq", "ca-bundle.pem"),
};
for (const file of [
  ...Object.values(tlsFiles),
  join(trustDir, "generations.json"),
]) {
  if (!existsSync(file)) {
    throw new Error(
      `missing ${file} - build the test PKI first (see pki/README.md), ` +
        `or set PKI_OUT, CLASSICAL_PKI_DIR and SERVER_TLS_DIR to existing directories`,
    );
  }
}

const { handler } = await import("./.output/server/index.mjs");

// The server's own TLS leaf is a classical ECDSA cert, not a PQ one:
// browsers don't validate ML-DSA-signed leaf certs, only the hybrid-PQ KEX
// group below. The `ca` list covers every issuer because *client* certs come
// from any of them (browsers via the trust directory, rudrm-agent also via
// PQ) - see CLAUDE.md "mTLS enforcement". It can't say which issuers are for
// people, and it can't take one away from a client that sends its own chain:
// server/middleware/mtls.ts checks the issuer of every request.
/**
 * Reads the certificate, key and CA lists into the main listener's full TLS options.
 * Called by: createServer() below, and watchTls() after a file has changed.
 * @returns {import("node:https").ServerOptions} the options.
 */
const readTlsOptions = () => ({
  cert: readFileSync(tlsFiles.cert),
  key: readFileSync(tlsFiles.key),
  ca: [readFileSync(tlsFiles.classicalCa), readFileSync(tlsFiles.pqCa)],
  requestCert: true,
  // Deliberately not `true`: a hard TLS-layer reject drops the connection
  // before the app can ever respond. server/middleware/mtls.ts enforces
  // "no valid, non-revoked, enrolled cert -> 401" at the HTTP layer instead.
  rejectUnauthorized: false,
  // Hybrid PQ key exchange only (threat model T-10): a client without ML-KEM
  // gets a handshake failure, not a classical-only session that a recorded
  // capture could later be decrypted from. Chrome, Edge, Node 24.7+ and
  // rudrm-agent (rustls + aws-lc-rs) all offer X25519MLKEM768.
  // TLS_ALLOW_CLASSICAL_KEX=1 re-allows plain X25519, for debugging only.
  ecdhCurve:
    process.env.TLS_ALLOW_CLASSICAL_KEX === "1"
      ? "X25519MLKEM768:X25519"
      : "X25519MLKEM768",
});

const port = Number(process.env.PORT ?? 8443);
const host = process.env.HOST ?? "0.0.0.0";

const server = createServer(readTlsOptions(), (req, res) => {
  // A response that never finished: the client saw a network error ("Failed to fetch"), and
  // nothing else records it.
  res.once("close", () => {
    if (!res.writableFinished && !req.url.startsWith("/api/events"))
      console.warn(
        `dropped: ${req.method} ${req.url.split("?")[0]} (body read: ${req.complete})`,
      );
  });
  handler(req, res);
});
// Connections that fail before there is a request to answer.
server.on("tlsClientError", (err) =>
  console.warn(`tls error: ${err.code ?? err.message}`),
);
server.on("clientError", (err, socket) => {
  if (err.code !== "ECONNRESET")
    console.warn(`http error: ${err.code ?? err.message}`);
  if (socket.writable)
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  else socket.destroy();
});
// A renewed server certificate or a changed CA list takes effect without a restart.
watchTls(server, readTlsOptions, Object.values(tlsFiles));
server.listen(port, host, () => {
  console.log(`RUDRM listening on https://${host}:${port}`);
});

// Second listener for a TCP passthrough proxy (deploy/proxy, compose service `proxy`).
// The proxy doesn't decrypt anything: TLS, mTLS and the hybrid key exchange still end here.
// It only prefixes each connection with a PROXY protocol v1 line naming the real client, so
// per-address rate limits (middleware/rate-limit.ts, for callers without a certificate) see
// that client, not the proxy. Off unless PROXY_PROTOCOL_PORT is set; connections are accepted
// only from PROXY_PROTOCOL_TRUSTED (comma-separated addresses or host names), and a missing
// or malformed header closes the connection. Never publish this port.
const proxyPort = Number(process.env.PROXY_PROTOCOL_PORT ?? 0);
if (proxyPort > 0) {
  const net = await import("node:net");
  const { lookup } = await import("node:dns/promises");
  const trustedNames = (process.env.PROXY_PROTOCOL_TRUSTED ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  /**
   * Strips the IPv4-mapped IPv6 prefix so trusted/proxied addresses compare equal.
   * Called by: isTrusted().
   * @param {string | undefined} a - an IP address.
   * @returns {string} the plain address; "" for none.
   */
  const plain = (a) => (a ?? "").replace(/^::ffff:/, "");
  /**
   * Whether `addr` matches a PROXY_PROTOCOL_TRUSTED entry (IP exact, or hostname resolving to it).
   * Looked up for every connection (async DNS): the proxy's container address can change.
   * Called by: the proxy listener below, for each connection.
   * @param {string | undefined} addr - the connection's remote address.
   * @returns {Promise<boolean>}
   */
  async function isTrusted(addr) {
    for (const name of trustedNames) {
      if (net.isIP(name)) {
        if (plain(name) === plain(addr)) return true;
        continue;
      }
      try {
        if (
          (await lookup(name, { all: true })).some(
            (r) => plain(r.address) === plain(addr),
          )
        )
          return true;
      } catch {
        /* the proxy isn't running: nothing to trust */
      }
    }
    return false;
  }
  // "<proxy address>:<proxy port>" of the open connection -> real client address. The TLS
  // socket Node builds on top keeps the same remote address and port, so the app can look
  // it up with public fields only (server/utils/client-address.ts).
  const clients = new Map();
  globalThis.__rudrmProxiedClients = clients;

  net
    .createServer((raw) => {
      raw.pause();
      /** Drops the connection without an answer. */
      const fail = () => raw.destroy();
      // A connection has 5 seconds to send its header.
      const timer = setTimeout(fail, 5000);
      raw.on("error", fail);
      isTrusted(raw.remoteAddress).then((ok) => {
        if (!ok) {
          clearTimeout(timer);
          console.warn(
            `proxy listener: refused ${raw.remoteAddress} (not in PROXY_PROTOCOL_TRUSTED)`,
          );
          return fail();
        }
        let buf = Buffer.alloc(0);
        /**
         * Collects bytes up to the end of the header line, then hands the connection to the HTTPS
         * server.
         * Called by: the raw socket, until the header line is complete.
         * @param {Buffer} chunk - the bytes received.
         */
        const onData = (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          const end = buf.indexOf("\r\n");
          if (end < 0) {
            if (buf.length > 107) {
              clearTimeout(timer);
              fail();
            }
            return;
          } // v1 lines are at most 107 bytes
          raw.off("data", onData);
          clearTimeout(timer);
          // PROXY <TCP4|TCP6> <client address> <proxy address> <client port> <proxy port>
          const parts = buf.subarray(0, end).toString("latin1").split(" ");
          if (parts[0] !== "PROXY") return fail();
          let client = raw.remoteAddress; // "PROXY UNKNOWN": keep the proxy's own address
          if (parts[1] === "TCP4" || parts[1] === "TCP6") {
            if (parts.length !== 6 || !net.isIP(parts[2])) return fail();
            client = parts[2];
          } else if (parts[1] !== "UNKNOWN") return fail();
          const key = `${raw.remoteAddress}:${raw.remotePort}`;
          clients.set(key, client);
          raw.once("close", () => clients.delete(key));
          raw.pause();
          // What follows the header is the start of the TLS handshake: put it back for the
          // TLS layer.
          raw.unshift(buf.subarray(end + 2));
          server.emit("connection", raw); // the HTTPS server does the TLS handshake as usual
        };
        raw.on("data", onData);
        raw.resume();
      }, fail);
    })
    .listen(proxyPort, host, () => {
      console.log(
        `RUDRM proxy-protocol listener on ${host}:${proxyPort}, trusting ${trustedNames.join(", ") || "nobody"}`,
      );
    });
}

// Prometheus metrics (server/utils/metrics.ts) on their own port,
// not on the mTLS listener: a scraper has no person's certificate, and the
// metrics carry no personal or content data. Keep this port off the public
// network (only docker-compose.debug.yml publishes it, on 127.0.0.1). METRICS_PORT=0 turns it off.
// With METRICS_TLS_DIR (tls.crt, tls.key, ca.crt; Compose sets it) only a client with a certificate
// from that CA gets an answer. Without it the port is plain HTTP.
const metricsPort = Number(process.env.METRICS_PORT ?? 9464);
if (metricsPort > 0) {
  const dir = process.env.METRICS_TLS_DIR;
  const { createServer: createMetricsServer } = await import(
    dir ? "node:https" : "node:http"
  );
  const options = dir
    ? {
        cert: readFileSync(join(dir, "tls.crt")),
        key: readFileSync(join(dir, "tls.key")),
        ca: readFileSync(join(dir, "ca.crt")),
        requestCert: true,
        rejectUnauthorized: true,
      }
    : {};
  const scheme = dir ? "https" : "http";
  createMetricsServer(options, async (req, res) => {
    // Set by the app, which is bundled separately (utils/metrics.ts).
    const m = globalThis.__rudrmMetrics;
    if (req.method !== "GET" || req.url !== "/metrics")
      return res.writeHead(404).end();
    if (!m) return res.writeHead(503).end("metrics not ready\n");
    res
      .writeHead(200, { "content-type": m.registry.contentType })
      .end(await m.registry.metrics());
  }).listen(metricsPort, process.env.METRICS_HOST ?? "0.0.0.0", () => {
    console.log(
      `RUDRM metrics on ${scheme}://${process.env.METRICS_HOST ?? "0.0.0.0"}:${metricsPort}/metrics`,
    );
  });
}
