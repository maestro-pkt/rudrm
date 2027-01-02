/**
 * @module tests/lib/drm
 * Shared client for RUDRM's test tooling: real mTLS requests with the test
 * PKI identities, and the same client-side crypto a real viewer / rudrm-agent
 * does (ML-KEM-1024 decapsulation, HKDF-SHA-384, AES-256-GCM, ML-DSA device
 * signatures). Used by tests/manual/drm-client.mjs (the CLI the test plan
 * drives by hand), tests/api (the Vitest suite), tests/e2e and the browser
 * scripts in tests/manual, so all of them exercise the server the same way.
 *
 * Needs Node >= 24.7 (bundled OpenSSL 3.5: ML-KEM, ML-DSA, X25519MLKEM768).
 *
 * Environment (TODO #103 - the tests preconfigure themselves):
 *   DRM_MANAGED=1  set by lib/test-stack.mjs (acquireStack) once it has provisioned the
 *                  dedicated `rudrm-test` stack (deploy/docker-compose.test.yml): the PKI is
 *                  <repo>/pki/out-test, the server is https://localhost:18443, containers are
 *                  rudrm-test-* and PKI_USER_DOMAIN names the sample people's domain.
 *   DRM_SERVER     server origin (default https://localhost:8443, the dev stack's debug port)
 *   PKI_OUT        test PKI directory (default <repo>/pki/out)
 *   PKI_USER_DOMAIN  sample people's email domain (default rudrm.test)
 *   DRM_POSTGRES_CONTAINER / DRM_NUXT_MTLS_CONTAINER / DRM_RUSTFS_CONTAINER / DRM_PROXY_CONTAINER /
 *   DRM_OPENBAO_CONTAINER / DRM_KMS_CONTAINER / DRM_OPENSEARCH_CONTAINER /
 *   DRM_VECTOR_CONTAINER / DRM_AUDIT_SHIPPER_CONTAINER /
 *   DRM_PROMETHEUS_CONTAINER / DRM_GRAFANA_CONTAINER / DRM_POSTGRES_EXPORTER_CONTAINER
 *                  container names (defaults match the `drm` dev project; global setup points
 *                  them at `rudrm-test`, and a renamed project can set them too)
 *
 * Prerequisites: the mTLS stack up and seeded (`db:seed` enrolls the sample
 * certs by fingerprint) - every helper here reads key files from PKI_OUT and
 * talks to SERVER, so a missing PKI/stack fails at identity()/http(), not
 * with a server error. No helper writes to the server except the calls it
 * names; http() is the only transport, identity() the only key loader.
 */
import { request } from "node:https";
import {
  createDecipheriv,
  createHash,
  constants,
  createPrivateKey,
  decapsulate,
  generateKeyPairSync,
  hkdfSync,
  sign,
  X509Certificate,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The repository's root directory. */
export const REPO = resolve(HERE, "..", "..");
/** Whether DRM_MANAGED=1, which changes the defaults of PKI_OUT and SERVER to the test stack's. */
export const MANAGED = process.env.DRM_MANAGED === "1";
/** The test PKI's directory: `web/` (browser-facing half) and `pq/` (devices, license signing). */
export const PKI_OUT = resolve(
  process.env.PKI_OUT ??
    (MANAGED ? join(REPO, "pki", "out-test") : join(REPO, "pki", "out")),
);
/** The server's origin, as a URL. */
export const SERVER = new URL(
  process.env.DRM_SERVER ??
    (MANAGED ? "https://localhost:18443" : "https://localhost:8443"),
);
/** Directory of the JSON request bodies and pictures that fixture() reads. */
export const FIXTURES = join(REPO, "tests", "manual", "fixtures");
/** Email domain of the sample people, and of the people that tests add. */
export const PKI_USER_DOMAIN = process.env.PKI_USER_DOMAIN ?? "rudrm.test";

/**
 * The `name@domain` emails of the sample people (alice/bob/carol/mallory for a test PKI built
 * with PKI_SAMPLES=1). Derived from each certificate's CN, so a PKI built with a different
 * PKI_USER_DOMAIN (or issued people) needs no test edits - the tests follow the PKI.
 * Called by: emails and fixture().
 *
 * @param {string} who - a name that identity() knows.
 * @returns {string}
 * @throws {Error} when the certificate's CN isn't an email.
 */
export function sampleEmail(who) {
  const cn = new X509Certificate(identity(who).cert).subject
    .split("\n")
    .find((l) => l.startsWith("CN="))
    ?.slice(3)
    .trim();
  if (!cn?.includes("@"))
    throw new Error(
      `sample identity ${who}: certificate CN "${cn}" is not an email - build the test PKI with make-pki.sh`,
    );
  return cn;
}
/**
 * Sample people's emails as thunks (sampleEmail reads the cert CN each call, so a rebuilt PKI just
 * works).
 * Called by: tests/api, tests/e2e and the browser scripts in tests/manual.
 */
export const emails = {
  alice: () => sampleEmail("alice"),
  bob: () => sampleEmail("bob"),
  carol: () => sampleEmail("carol"),
  mallory: () => sampleEmail("mallory"),
  for: (who) => sampleEmail(who),
};

/**
 * Container names, overridable for a renamed Compose project; global setup sets them for
 * `rudrm-test`.
 * Used by: api/util.ts, the API tests that run docker, e2e/fixtures.ts and tests/manual.
 */
export const CONTAINERS = {
  postgres: process.env.DRM_POSTGRES_CONTAINER ?? "drm-postgres-1",
  nuxtMtls: process.env.DRM_NUXT_MTLS_CONTAINER ?? "drm-nuxt-mtls-1",
  rustfs: process.env.DRM_RUSTFS_CONTAINER ?? "drm-rustfs-1",
  proxy: process.env.DRM_PROXY_CONTAINER ?? "drm-proxy-1",
  kms: process.env.DRM_KMS_CONTAINER ?? "drm-kms-1",
  openbao: process.env.DRM_OPENBAO_CONTAINER ?? "drm-openbao-1",
  opensearch: process.env.DRM_OPENSEARCH_CONTAINER ?? "drm-opensearch-1",
  vector: process.env.DRM_VECTOR_CONTAINER ?? "drm-vector-1",
  auditShipper:
    process.env.DRM_AUDIT_SHIPPER_CONTAINER ?? "drm-audit-shipper-1",
  prometheus: process.env.DRM_PROMETHEUS_CONTAINER ?? "drm-prometheus-1",
  grafana: process.env.DRM_GRAFANA_CONTAINER ?? "drm-grafana-1",
  postgresExporter:
    process.env.DRM_POSTGRES_EXPORTER_CONTAINER ?? "drm-postgres-exporter-1",
  /**
   * The project's network for one tier (<project>_<tier>; docker-compose.yml lists them), derived
   * from a container name.
   */
  network(tier) {
    return `${this.nuxtMtls.replace(/-nuxt-mtls-\d+$/, "")}_${tier}`;
  },
};

/**
 * Whether this Node is at least 24.7, whose bundled OpenSSL 3.5 has ML-KEM, ML-DSA and
 * X25519MLKEM768.
 * Called by: api/global-setup.ts and e2e/global-setup.ts.
 *
 * @returns {boolean}
 */
export function nodeVersionOk() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  return major > 24 || (major === 24 && minor >= 7);
}

// ---------------------------------------------------------------- identities

/**
 * TLS client identity: alice | bob | carol | mallory | device-01 | none, or {cert, key} in memory.
 * Called by: http(), openEvents(), sampleEmail(), certFingerprint() and manual/drm-client.mjs.
 *
 * @param {string|{cert: string|Buffer, key: string|Buffer}} who - any other name loads
 *   `web/users/<name>.crt` and `.key`, so a person whom testkit added goes by email.
 * @returns {{cert?: string|Buffer, key?: string|Buffer}} TLS options; empty for "none".
 * @throws when the files don't exist.
 */
export function identity(who) {
  if (typeof who === "object" && who) return { cert: who.cert, key: who.key };
  if (who === "none") return {};
  if (who.startsWith("device-")) {
    return {
      cert: readFileSync(join(PKI_OUT, "pq", "devices", `${who}.crt`)),
      key: readFileSync(join(PKI_OUT, "pq", "devices", `${who}.key`)),
    };
  }
  return {
    cert: readFileSync(join(PKI_OUT, "web", "users", `${who}.crt`)),
    key: readFileSync(join(PKI_OUT, "web", "users", `${who}.key`)),
  };
}

// ------------------------------------------------------------------ transport

/**
 * One HTTPS request as `who`. Resolves {status, headers, data, group}, where
 * data is parsed JSON when possible (raw: true keeps the Buffer) and group is
 * the negotiated TLS key-exchange group.
 * Called by: every helper here that talks to the server, and nearly every test in tests/api,
 * tests/e2e and tests/manual.
 *
 * @param {string|object} who - see identity().
 * @param {string} method
 * @param {string} path - with its query.
 * @param {unknown} [body] - sent as JSON; a string is sent as it is, still with the JSON content
 *   type unless `headers` changes it.
 * @param {{raw?: boolean, ecdhCurve?: string, headers?: Record<string, string>}} [options]
 * @returns {Promise<{status: number, headers: object, data: any, group?: string}>} any HTTP status
 *   resolves; only a connection or TLS failure rejects.
 */
export function http(
  who,
  method,
  path,
  body,
  { raw = false, ecdhCurve = "X25519MLKEM768:X25519", headers = {} } = {},
) {
  const payload =
    body === undefined
      ? undefined
      : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  return new Promise((resolvePromise, reject) => {
    const req = request(
      {
        host: SERVER.hostname,
        port: SERVER.port || 443,
        path,
        method,
        ca: readFileSync(join(PKI_OUT, "web", "ca-bundle.pem")),
        // SNI may not be an IP address (RFC 6066).
        servername:
          SERVER.hostname === "127.0.0.1" ? undefined : SERVER.hostname,
        ecdhCurve,
        agent: false, // a new connection each time, so no identity reuses another's session
        ...identity(who),
        headers: payload
          ? {
              "content-type": "application/json",
              "content-length": payload.length,
              ...headers,
            }
          : headers,
      },
      (res) => {
        const group = res.socket?.getEphemeralKeyInfo?.()?.name;
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          let data = buf;
          if (!raw) {
            const text = buf.toString("utf8");
            try {
              data = JSON.parse(text);
            } catch {
              data = text;
            }
          }
          resolvePromise({
            status: res.statusCode,
            headers: res.headers,
            data,
            group,
          });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Human-readable error from an http() result: the server's statusMessage/message, else the raw
 * body.
 * Called by: expectStatus() in api/util.ts, the lease and signing helpers here, e2e/viewer.spec.ts,
 * manual/drm-client.mjs and manual/viewer-browser.mjs.
 *
 * @param {{data: any}} res
 * @returns {string}
 */
export function errorText(res) {
  const d = res.data;
  if (d && typeof d === "object" && !Buffer.isBuffer(d))
    return d.statusMessage ?? d.message ?? JSON.stringify(d);
  return Buffer.isBuffer(d)
    ? (tryJson(d)?.statusMessage ?? d.toString("utf8"))
    : String(d);
}

/**
 * Parse a Buffer as JSON if it is; otherwise return it as a utf8 string (never throws).
 * Called by: errorText() and manual/drm-client.mjs.
 *
 * @param {Buffer|Uint8Array|string} buf
 */
export function tryJson(buf) {
  try {
    return JSON.parse(Buffer.from(buf).toString("utf8"));
  } catch {
    return Buffer.from(buf).toString("utf8");
  }
}

/**
 * Subscribe to /api/events (SSE) as `who`. Collects parsed events; `next(type,
 * ms)` resolves with the first event of that type, `close()` ends the stream.
 * `next` also returns an event that arrived before the call, and rejects after `ms`.
 * `ready` resolves with the HTTP status once the headers are in.
 * Called by: the API tests that check live events (P3, P5, P8, P9, P12).
 *
 * @param {string|object} who - see identity().
 */
export function openEvents(who) {
  const events = [];
  const waiters = [];
  let buffer = "";
  let status;
  let req;
  const ready = new Promise((resolveReady, rejectReady) => {
    req = request(
      {
        host: SERVER.hostname,
        port: SERVER.port || 443,
        path: "/api/events",
        method: "GET",
        ca: readFileSync(join(PKI_OUT, "web", "ca-bundle.pem")),
        agent: false,
        ...identity(who),
        headers: { accept: "text/event-stream" },
      },
      (res) => {
        status = res.statusCode;
        resolveReady(status);
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buffer += chunk;
          let i;
          while ((i = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, i);
            buffer = buffer.slice(i + 2);
            const ev = { type: "message", data: "" };
            for (const line of block.split("\n")) {
              if (line.startsWith("event:")) ev.type = line.slice(6).trim();
              else if (line.startsWith("data:"))
                ev.data += line.slice(5).trim();
            }
            try {
              ev.json = JSON.parse(ev.data);
            } catch {}
            events.push(ev);
            // Waiters are never removed; resolving one again does nothing.
            for (const w of waiters.filter((w) => w.type === ev.type))
              w.resolve(ev);
          }
        });
      },
    );
    req.on("error", rejectReady);
    req.end();
  });
  return {
    events,
    ready,
    get status() {
      return status;
    },
    next(type, ms = 5000) {
      const found = events.find((e) => e.type === type);
      if (found) return Promise.resolve(found);
      return new Promise((res, rej) => {
        const w = { type, resolve: res };
        waiters.push(w);
        setTimeout(
          () => rej(new Error(`no "${type}" event within ${ms} ms`)),
          ms,
        );
      });
    },
    close() {
      req?.destroy();
    },
  };
}

// ------------------------------------------------------------------ templates

/**
 * Body templates: ${now}, ${now+90s}, ${now-1h}, ${now+2d} -> ISO timestamps;
 * ${file:path} -> base64 of that file, relative to baseDir.
 * Called by: readBodyArg() and fixture().
 *
 * @param {string} text
 * @param {string} [baseDir]
 * @returns {string}
 */
export function expandTemplate(text, baseDir = process.cwd()) {
  return text
    .replace(/\$\{now(?:([+-])(\d+)([smhd]))?\}/g, (_, sign, n, unit) => {
      const mult = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[unit ?? "s"];
      const offset = sign ? (sign === "+" ? 1 : -1) * Number(n) * mult : 0;
      return new Date(Date.now() + offset).toISOString();
    })
    .replace(/\$\{file:([^}]+)\}/g, (_, p) =>
      readFileSync(resolve(baseDir, p)).toString("base64"),
    );
}

/**
 * A request body from the command line: `json` as it is, or `@file.json` read, and either one with
 * its templates expanded (a file's relative to its folder).
 * Called by: manual/drm-client.mjs.
 *
 * @param {string} [arg]
 * @returns {string|undefined}
 */
export function readBodyArg(arg) {
  if (arg === undefined) return undefined;
  if (!arg.startsWith("@")) return expandTemplate(arg);
  const file = resolve(arg.slice(1));
  return expandTemplate(readFileSync(file, "utf8"), dirname(file));
}

/**
 * A tests/manual/fixtures JSON body, templates expanded, as an object. Fixtures name the
 * sample people by their PKI file names ("bob"); `email("<name>@...")` placeholders are
 * rewritten to that person's certificate CN, so a test PKI on another domain needs no
 * fixture edits (`expandTemplate`'s ${...} syntax is untouched - this runs after it).
 * Called by: createContent() in api/util.ts, and the API, e2e and manual tests that build a body
 * themselves.
 *
 * @param {string} name - file name in FIXTURES.
 * @param {object} [overrides] - top-level fields to replace.
 * @returns {any}
 */
export function fixture(name, overrides = {}) {
  const file = join(FIXTURES, name);
  const text = expandTemplate(readFileSync(file, "utf8"), FIXTURES).replace(
    /"(alice|bob|carol|mallory)@[^"]+"/g,
    (_, who) => `"${sampleEmail(who)}"`,
  );
  return { ...JSON.parse(text), ...overrides };
}

/**
 * The left edge of the text, from the box of the viewer's surface or text host: a centered,
 * fixed-width sheet (app/utils/annotations/sheet.ts).
 * Called by: the viewer and creator browser tests in e2e/ and manual/.
 *
 * @param {{x: number, width: number}} box
 * @returns {number}
 */
export const textLeft = (box) =>
  box.x + Math.max(0, (box.width - 808) / 2) + 36;

// --------------------------------------------------------------------- crypto

/**
 * Decrypts this repo's wire format: iv(12) || tag(16) || ciphertext.
 * Called by: unwrapLease(), and the tests that read a segment, clip or annotation layer.
 *
 * @param {Buffer} key - 32 bytes.
 * @param {Buffer} blob
 * @returns {Buffer}
 * @throws {Error} when the tag doesn't verify.
 */
export function aesGcmDecrypt(key, blob) {
  const d = createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}

/**
 * Base64url without padding - a license token's part encoding.
 * Called by: api/p3-licenses-leases.test.ts and manual/drm-client.mjs.
 *
 * @param {string|Buffer} buf
 * @returns {string}
 */
export function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

/**
 * SHA-256 of a utf8 string, base64url - how lease request digests are bound into device purposes.
 * Called by: leaseRequestDigest() and enrollRequest().
 *
 * @param {string} text
 * @returns {string}
 */
export function sha256b64url(text) {
  return createHash("sha256").update(text, "utf8").digest("base64url");
}

/**
 * Splits a compact ML-DSA token (license, clip grant or attestation) into its parts, without
 * verifying it. `signingInput` is what the signature covers.
 * Called by: the API tests that check a token's contents, and manual/drm-client.mjs.
 *
 * @param {string} token
 */
export function decodeToken(token) {
  const [h, p, s] = token.split(".");
  return {
    header: JSON.parse(Buffer.from(h, "base64url").toString("utf8")),
    payload: JSON.parse(Buffer.from(p, "base64url").toString("utf8")),
    signingInput: Buffer.from(`${h}.${p}`, "ascii"),
    signature: Buffer.from(s, "base64url"),
    parts: [h, p, s],
  };
}

/** licenseSignerCert()'s cached PEM. */
let signerCert;
/**
 * The certificate (PEM) of the key that signs licenses, clip grants and
 * attestation tokens, as the server reports it (GET /api/license/signer). With
 * a key server (KMS_PROVIDER=kmip or openbao) that's its key's certificate, not
 * pki/out/pq/license/license-signing.crt. Fetched once per process.
 * Called by: licenseSignerKey() and api/p9-kms.test.ts.
 *
 * @param {string|object} [who] - the identity that asks; any enrolled one will do.
 * @returns {Promise<string>}
 * @throws {Error} when the server doesn't answer 200.
 */
export async function licenseSignerCert(who = "alice") {
  if (!signerCert) {
    const res = await http(who, "GET", "/api/license/signer");
    if (res.status !== 200)
      throw new Error(`GET /api/license/signer: HTTP ${res.status}`);
    signerCert = res.data.certPem;
  }
  return signerCert;
}
/**
 * Public key of licenseSignerCert() - what tests verify license/clip signatures against.
 * Called by: api/p3-licenses-leases.test.ts, api/p6-p7-device-clip.test.ts and
 * manual/drm-client.mjs.
 *
 * @param {string|object} [who]
 * @returns {Promise<import("node:crypto").KeyObject>}
 */
export async function licenseSignerKey(who) {
  return new X509Certificate(await licenseSignerCert(who)).publicKey;
}

/**
 * SHA-256 fingerprint as the server stores it (uppercase hex, no colons).
 * Called by: the API tests that check a certificate binding (P1, P3, P6/P7, P14).
 *
 * @param {string|object} who - see identity().
 * @returns {string}
 */
export function certFingerprint(who) {
  return new X509Certificate(identity(who).cert).fingerprint256
    .replace(/:/g, "")
    .toUpperCase();
}

/**
 * Decapsulate a lease response into its segment DEKs (not exported).
 * Mirrors the server exactly: HKDF-SHA-384(sharedSecret, salt="", info=leaseId)
 * - the empty salt and leaseId-bound info are the wire contract; with either
 * changed the unwrap fails, which is how the tests prove the server bound it.
 * Called by: lease() and clipLease().
 *
 * @param {any} l - the lease route's response body.
 * @param {import("node:crypto").KeyObject} privateKey - the ML-KEM key the lease was asked for
 *   with.
 * @returns {object} the lease's id, expiry and renewal count; `deks`, a Map from segment id to key;
 *   and `annotations` (with its `dek`), if the person has a layer.
 */
function unwrapLease(l, privateKey) {
  const shared = Buffer.from(
    decapsulate(privateKey, Buffer.from(l.kemCiphertext, "base64")),
  );
  const wrapKey = Buffer.from(
    hkdfSync(
      "sha384",
      shared,
      Buffer.alloc(0),
      Buffer.from(l.leaseId, "utf8"),
      32,
    ),
  );
  const deks = new Map(
    l.segments.map((s) => [
      s.segmentId,
      aesGcmDecrypt(wrapKey, Buffer.from(s.wrappedKey, "base64")),
    ]),
  );
  // The person's own annotation layer on the item, if they have one (api/annotations).
  const annotations = l.annotations && {
    ...l.annotations,
    dek: aesGcmDecrypt(
      wrapKey,
      Buffer.from(l.annotations.wrappedKey, "base64"),
    ),
  };
  return {
    leaseId: l.leaseId,
    expiresAt: l.expiresAt,
    renewalCount: l.renewalCount,
    deks,
    annotations,
  };
}

/**
 * Browser-style lease: fresh ML-KEM-1024 key, POST /api/lease, unwrap the DEKs.
 * Called by: the API tests that open content, and manual/drm-client.mjs.
 *
 * @param {string|object} who - see identity().
 * @param {string} licenseId
 * @param {string[]} segmentIds - segments to get the keys of.
 * @param {string} [previousLeaseId] - the lease this one renews.
 * @param {(purpose: string) => Promise<object>} [prover] - Tier E only: tierEProver(deviceId).
 * @returns {Promise<object>} unwrapLease()'s result with `status`; on a refusal (it doesn't
 *   throw) only `status` and `error`, as "HTTP <status> <message>".
 */
export async function lease(
  who,
  licenseId,
  segmentIds,
  previousLeaseId,
  prover,
) {
  const { publicKey, privateKey } = generateKeyPairSync("ml-kem-1024");
  const jwk = publicKey.export({ format: "jwk" });
  const deviceProof = prover
    ? await prover(
        tierELeasePurpose(licenseId, jwk.pub, segmentIds, previousLeaseId),
      )
    : undefined;
  const res = await http(who, "POST", "/api/lease", {
    licenseId,
    clientKemPub: jwk,
    segmentIds,
    previousLeaseId,
    deviceProof,
  });
  if (res.status >= 400)
    return {
      status: res.status,
      error: `HTTP ${res.status} ${errorText(res)}`,
    };
  return { status: res.status, ...unwrapLease(res.data, privateKey) };
}

// ------------------------------------------------------------ device signing

/**
 * What a device signs for one lease, hashed: the KEM key, the segments and the renewed lease
 * (server/utils/device-auth.ts).
 * Called by: tierELeasePurpose() and clipLease().
 *
 * @param {string} pub - the KEM public key, as in its JWK's `pub`.
 * @param {string[]} segmentIds - in the order the request sends them.
 * @param {string} [previousLeaseId]
 * @returns {string}
 */
const leaseRequestDigest = (pub, segmentIds, previousLeaseId) =>
  sha256b64url(`${pub}\n${segmentIds.join(",")}\n${previousLeaseId ?? ""}`);

/**
 * The exact purpose string a Tier E device signs for a lease (lease-core.ts verifies it).
 * Called by: lease() and api/p9-tier-e-lease.test.ts.
 *
 * @param {string} licenseId
 * @param {string} pub
 * @param {string[]} segmentIds
 * @param {string} [previousLeaseId]
 * @returns {string}
 */
export const tierELeasePurpose = (
  licenseId,
  pub,
  segmentIds,
  previousLeaseId,
) =>
  `tier-e-lease\n${licenseId}\n${leaseRequestDigest(pub, segmentIds, previousLeaseId)}`;

/**
 * For lease()'s prover: signs a Tier E lease with an enrolled device's key.
 * Called by: withDevice() in api/util.ts, the P9 and P10 device tests, and manual/drm-client.mjs.
 *
 * @param {string} deviceId
 * @param {import("node:crypto").KeyObject} [key] - its ML-DSA private key.
 * @returns {(purpose: string) => Promise<object>}
 */
export const tierEProver =
  (deviceId, key = deviceKeyFor()) =>
  (purpose) =>
    deviceSigned(deviceId, key, purpose);

/**
 * The enrolled device key, or (wrongKey) a fresh random ML-DSA-87 key.
 * Called by: tierEProver() and attestDevice() by default, the device and clip tests in api/, and
 * manual/drm-client.mjs.
 *
 * @param {{device?: string, wrongKey?: boolean}} [options]
 * @returns {import("node:crypto").KeyObject}
 */
export function deviceKeyFor({ device = "device-01", wrongKey = false } = {}) {
  return wrongKey
    ? generateKeyPairSync("ml-dsa-87").privateKey
    : createPrivateKey(
        readFileSync(join(PKI_OUT, "pq", "devices", `${device}.key`)),
      );
}

/**
 * Waits `ms` milliseconds.
 * Called by: nonceWithRetry(), retryRateLimit() and enrollRequest().
 *
 * @param {number} ms
 */
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * POST a nonce request cert-less, retrying 429s. Returns the nonce; any other
 * HTTP error throws.
 *
 * The nonce route is rate-limited per client address (middleware/rate-limit.ts,
 * group "attest": burst 60, 120/min), and every test runs cert-less from the
 * same loopback address - so a long serial suite legitimately earns 429s.
 * Retry those (honoring Retry-After, capped) instead of failing the test;
 * the limit itself is covered by p9-rate-limit.test.ts.
 * Called by: deviceSigned().
 *
 * @param {object} body
 * @param {string} [path]
 * @param {number} [attempts] - tries in all; a 429 on the last one throws.
 * @returns {Promise<string>}
 */
async function nonceWithRetry(body, path = "/api/attest/nonce", attempts = 4) {
  for (let i = 0; ; i++) {
    const n = await http("none", "POST", path, body);
    if (n.status === 429 && i < attempts - 1) {
      const retryAfter = Number(n.headers?.["retry-after"]);
      await sleepMs(
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 5000)
          : 1200,
      );
      continue;
    }
    if (n.status >= 400)
      throw new Error(`nonce: HTTP ${n.status} ${errorText(n)}`);
    return n.data.nonce;
  }
}

/**
 * Device-signed request fields, exactly as rudrm-agent builds them
 * (server/utils/device-auth.ts): a fresh nonce, then sign `${nonce}\n${purpose}`.
 * Called by: tierEProver(), attestDevice(), clipLease(), the device and clip tests in api/, and
 * manual/drm-client.mjs.
 *
 * @param {string} deviceId
 * @param {import("node:crypto").KeyObject} key - the device's ML-DSA-87 private key.
 * @param {string} purpose - what the signature authorizes; empty (attestation) signs the bare nonce.
 * @param {import("node:crypto").KeyObject} [tpmKey] - a P-256 private key: adds tpmSignature, as a
 *   TPM-enrolled device does.
 * @param {string} [tpmPurpose] - makes the TPM key sign something else (tests only).
 * @returns {Promise<{deviceId: string, nonce: string, signature: string, tpmSignature?: string}>}
 */
export async function deviceSigned(
  deviceId,
  key,
  purpose,
  tpmKey,
  tpmPurpose = purpose,
) {
  const nonce = await nonceWithRetry({ deviceId });
  /** The bytes signed for purpose `p`. */
  const input = (p) => Buffer.from(p ? `${nonce}\n${p}` : nonce, "utf8");
  const signature = sign(null, input(purpose), key).toString("base64");
  if (!tpmKey) return { deviceId, nonce, signature };
  const tpmSignature = sign("sha256", input(tpmPurpose), {
    key: tpmKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64");
  return { deviceId, nonce, signature, tpmSignature };
}

/**
 * Sends again when the rate limiter (not the route, which sets no Retry-After) refused: it runs
 * before a nonce is spent.
 * Gives up after four tries and returns the 429.
 * Called by: enrollRequest(), api/p13-attestation.test.ts and api/p9-device-tpm.test.ts.
 *
 * @param {() => Promise<object>} send - makes the request; called again for each try.
 * @returns {Promise<object>} http()'s result.
 */
export async function retryRateLimit(send) {
  for (let i = 0; ; i++) {
    const res = await send();
    const retryAfter = Number(res.headers?.["retry-after"]);
    if (res.status !== 429 || !(retryAfter > 0) || i === 3) return res;
    await sleepMs(Math.min(retryAfter * 1000, 5000));
  }
}

/**
 * A new machine asking to be enrolled, as rudrm-agent does (server/utils/enrollment.ts):
 * nonce for the ML-DSA key, then both keys (and the machine certificate's key,
 * if any) sign `${nonce}\nenroll\n<digest>`. mlDsa and tpm are generateKeyPairSync
 * pairs; machine is { chainPem: [leaf, ...CAs], key } for a company certificate.
 * badMachineSignature corrupts that signature (tests only).
 * `attestation` is called with the signed bytes and returns the request's attestation part; `noTpm`
 * and `attestationError` are the PC's own account of its TPM. `purpose` replaces what is signed.
 * Called by: the P10 and P13 API tests, e2e/device-admin.spec.ts and
 * manual/device-admin-browser.mjs.
 *
 * @returns {Promise<object>} http()'s result, whatever its status.
 */
export async function enrollRequest({
  mlDsa,
  tpm,
  name,
  machine,
  purpose,
  attestation,
  attestationError,
  noTpm,
  omitTpmSignature = false,
  badMachineSignature = false,
}) {
  /** A key pair's public key as base64 SPKI DER, the form the API takes. */
  const spki = (k) =>
    k.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const mlDsaSpki = spki(mlDsa);
  const tpmSpki = tpm ? spki(tpm) : undefined; // undefined: a PC without a TPM 2.0 (`noTpm` says what it has)
  // enroll/nonce is rate-limited too (group "enroll"); a 429 here used to fail
  // the P10 tests outright. Retry, but return the response (not throw) on a
  // real error, as before - callers assert on status.
  let nonce;
  for (let i = 0; ; i++) {
    const n = await http("none", "POST", "/api/enroll/nonce", { mlDsaSpki });
    if (n.status === 429 && i < 3) {
      const retryAfter = Number(n.headers?.["retry-after"]);
      await sleepMs(
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 5000)
          : 1200,
      );
      continue;
    }
    if (n.status >= 400) return n;
    nonce = n.data.nonce;
    break;
  }
  const chain = machine
    ? machine.chainPem.map((pem) => new X509Certificate(pem).raw)
    : [];
  const leaf = chain.length
    ? createHash("sha256").update(chain[0]).digest("hex")
    : "";
  const digest = sha256b64url(
    `${mlDsaSpki}\n${tpmSpki ?? ""}\n${name}\n${leaf}`,
  );
  const signed = Buffer.from(
    `${nonce}\n${purpose ?? `enroll\n${digest}`}`,
    "utf8",
  );
  const body = {
    mlDsaSpki,
    tpmSpki,
    name,
    nonce,
    noTpm,
    attestationError,
    signature: sign(null, signed, mlDsa.privateKey).toString("base64"),
  };
  if (tpm && !omitTpmSignature) {
    body.tpmSignature = sign("sha256", signed, {
      key: tpm.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64");
  }
  if (machine) {
    const key = machine.key;
    // The same encodings a TLS client would use: DER ECDSA, or RSA-PSS with a 32-byte salt.
    const sig =
      key.asymmetricKeyType === "rsa"
        ? sign("sha256", signed, {
            key,
            padding: constants.RSA_PKCS1_PSS_PADDING,
            saltLength: 32,
          })
        : sign("sha256", signed, { key, dsaEncoding: "der" });
    if (badMachineSignature) sig[sig.length - 1] ^= 1;
    body.machine = {
      chain: chain.map((c) => c.toString("base64")),
      signature: sig.toString("base64"),
    };
  }
  // TPM key attestation: built over the same signing input the keys signed.
  if (attestation) body.attestation = attestation(signed);
  return retryRateLimit(() => http("none", "POST", "/api/enroll", body));
}

/**
 * One real attestation (nonce, device signature, POST /api/attest); returns the token.
 * Called by: withDevice() in api/util.ts, the P9 and P10 device tests, and manual/drm-client.mjs.
 *
 * @param {string} deviceId
 * @param {import("node:crypto").KeyObject} [key]
 * @returns {Promise<string>}
 * @throws {Error} when the server refuses.
 */
export async function attestDevice(deviceId, key = deviceKeyFor()) {
  const res = await http(
    "none",
    "POST",
    "/api/attest",
    await deviceSigned(deviceId, key, ""),
  );
  if (res.status >= 400)
    throw new Error(`attest: HTTP ${res.status} ${errorText(res)}`);
  return res.data.attestationToken;
}

/**
 * rudrm-agent's clip lease: device-signed, purpose bound to the KEM key + segments.
 * Called by: the clip tests in api/ (P7, P8, P9, P14) and manual/drm-client.mjs.
 *
 * @param {string} deviceId
 * @param {import("node:crypto").KeyObject} key - the device's ML-DSA private key.
 * @param {string} licenseId - a clip license.
 * @param {string[]} segmentIds
 * @param {string} [previousLeaseId]
 * @param {string|object} [who] - the person whose certificate goes with it.
 * @returns {Promise<object>} as lease(), with `trim`: the snippet's offsets, or null for whole
 *   paragraphs.
 */
export async function clipLease(
  deviceId,
  key,
  licenseId,
  segmentIds,
  previousLeaseId,
  who = "alice",
) {
  const { publicKey, privateKey } = generateKeyPairSync("ml-kem-1024");
  const jwk = publicKey.export({ format: "jwk" });
  const digest = leaseRequestDigest(jwk.pub, segmentIds, previousLeaseId);
  const fields = await deviceSigned(
    deviceId,
    key,
    `clip-lease\n${licenseId}\n${digest}`,
  );
  // The person's cert over mTLS (rudrm-agent takes it from the Windows store)
  // plus the device signature: both are required since 2026-12-10.
  const res = await http(who, "POST", "/api/clip/lease", {
    ...fields,
    licenseId,
    clientKemPub: jwk,
    segmentIds,
    previousLeaseId,
  });
  if (res.status >= 400)
    return {
      status: res.status,
      error: `HTTP ${res.status} ${errorText(res)}`,
    };
  return {
    status: res.status,
    trim: res.data.trim ?? null,
    userNumber: res.data.userNumber,
    ...unwrapLease(res.data, privateKey),
  };
}

// --------------------------------------------------------------------- images

/**
 * Minimal PNG encoder (RGB, no external deps): a color gradient with a grid
 * every 128px, so tile placement and watermarks are easy to judge.
 * Called by: api/p2-content.test.ts, api/p8-documents.test.ts, e2e/viewer.spec.ts,
 * manual/drm-client.mjs and manual/make-picture-doc.mjs.
 *
 * @param {number|string} [width] - a string when it comes from a command line.
 * @param {number|string} [height]
 * @returns {Buffer}
 */
export function makePng(width = 1200, height = 800) {
  const w = Number(width);
  const h = Number(height);
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3); // byte 0 is the row's filter: 0, none
    for (let x = 0; x < w; x++) {
      const grid = x % 128 === 0 || y % 128 === 0;
      row[1 + x * 3] = grid ? 0 : Math.round((x / w) * 255);
      row[2 + x * 3] = grid ? 0 : Math.round((y / h) * 255);
      row[3 + x * 3] = grid ? 0 : 160;
    }
    rows.push(row);
  }
  /** CRC-32's lookup table, for the checksum every PNG chunk ends with. */
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  /** The CRC-32 of `buf`. */
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  /** One PNG chunk: length, type, data, and the CRC of type and data. */
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB, deflate, adaptive filtering, not interlaced
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Decode a non-interlaced 8-bit RGB/RGBA PNG (what sharp writes here) to {width, height, channels,
 * data}.
 * Called by: api/p8-documents.test.ts, to compare a clip's pixels with the original's.
 *
 * @param {Buffer} buf
 * @returns {{width: number, height: number, channels: 3|4, data: Buffer}}
 * @throws {Error} for any other kind of PNG.
 */
export function decodePng(buf) {
  const { width, height } = pngSize(buf);
  // IHDR's data starts at byte 16: width, height, then these one-byte fields.
  const depth = buf[24],
    type = buf[25],
    interlace = buf[28];
  const channels = type === 2 ? 3 : type === 6 ? 4 : 0;
  if (depth !== 8 || !channels || interlace)
    throw new Error(
      `unsupported PNG (depth ${depth}, type ${type}, interlace ${interlace})`,
    );
  const idat = [];
  for (let p = 8; p < buf.length;) {
    const len = buf.readUInt32BE(p),
      name = buf.subarray(p + 4, p + 8).toString("ascii");
    if (name === "IDAT") idat.push(buf.subarray(p + 8, p + 8 + len));
    p += 12 + len; // length, type and CRC are 4 bytes each
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= channels ? out[y * stride + i - channels] : 0;
      const b = y ? out[(y - 1) * stride + i] : 0;
      const c = y && i >= channels ? out[(y - 1) * stride + i - channels] : 0;
      // PNG filter reconstruction: f is the row's filter byte (0 None, 1 Sub,
      // 2 Up, 3 Average, 4 Paeth); a, b and c are the bytes to the left, above, and above left.
      const pr =
        Math.abs(b - c) < Math.abs(a - c) &&
        Math.abs(b - c) <= Math.abs(a + b - 2 * c)
          ? b
          : Math.abs(a - c) <= Math.abs(a + b - 2 * c)
            ? a
            : c;
      out[y * stride + i] =
        (x +
          (f === 0
            ? 0
            : f === 1
              ? a
              : f === 2
                ? b
                : f === 3
                  ? (a + b) >> 1
                  : pr)) &
        255;
    }
  }
  return { width, height, channels, data: out };
}

/**
 * Width/height from the IHDR chunk (bytes 16-24); throws on a non-PNG.
 * Called by: decodePng(), api/p3-licenses-leases.test.ts and api/p8-documents.test.ts.
 *
 * @param {Buffer} buf
 * @returns {{width: number, height: number}}
 */
export function pngSize(buf) {
  if (buf.subarray(1, 4).toString("ascii") !== "PNG")
    throw new Error("not a PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}
