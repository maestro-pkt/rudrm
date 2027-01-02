/**
 * @module tests/api/p9-kms.test
 * site/verify/test-plan.md P9-58 to P9-62: the key backend (server/utils/kms.ts, license-signer.ts,
 * kmip.ts, openbao.ts; site/install/key-backends.md). P9-58 runs with any backend. The rest
 * need nuxt-mtls on a key server, and are skipped otherwise; they test whichever one it uses:
 *   $env:KMS_PROVIDER="kmip";    docker compose --profile kms up -d       (Eviden KMS)
 *   $env:KMS_PROVIDER="openbao"; docker compose --profile openbao up -d   (OpenBao)
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { X509Certificate, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  aesGcmDecrypt,
  CONTAINERS,
  decodeToken,
  http,
  lease,
  licenseSignerCert,
  PKI_OUT,
} from "../lib/drm.mjs";
import { createContent, expectStatus, license, psql } from "./util";

/**
 * Whether this container is running.
 * Called by: this module as it loads, to choose what to skip.
 */
function container(name: string): boolean {
  try {
    return (
      execFileSync(
        "docker",
        ["ps", "--filter", `name=^${name}$`, "--format", "{{.Names}}"],
        { encoding: "utf8" },
      ).trim() === name
    );
  } catch {
    return false;
  }
}
/**
 * A variable of the server's container, or "" when it isn't set.
 * Called by: this module as it loads.
 */
function serverEnv(name: string): string {
  try {
    return execFileSync(
      "docker",
      ["exec", CONTAINERS.nuxtMtls, "printenv", name],
      { encoding: "utf8" },
    ).trim();
  } catch {
    return "";
  }
}
/** The server's KMS_PROVIDER. */
const provider = container(CONTAINERS.nuxtMtls)
  ? serverEnv("KMS_PROVIDER")
  : "";
/** The key server in use, or "" for the file KEK. */
const backend =
  provider === "kmip" && container(CONTAINERS.kms)
    ? "kmip"
    : provider === "openbao" && container(CONTAINERS.openbao)
      ? "openbao"
      : "";
const kmip = backend === "kmip";
const keyServer = backend !== "";
/** How a DEK wrapped by the current key server is stored. */
const wrappedRe =
  backend === "kmip"
    ? /^kmip:rudrm-kek:[A-Za-z0-9+/=]+$/
    : /^openbao:rudrm-kek:vault:v\d+:[A-Za-z0-9+/=]+$/;

/**
 * Runs an ES module with node inside nuxt-mtls (cwd /app, so it can import the server's own utils
 * and their dependencies) and returns its stdout.
 * Called by: P9-60 and P9-61.
 *
 * @param env - variables for this one process.
 */
function inServer(script: string, env: Record<string, string> = {}): string {
  const e = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return execFileSync(
    "docker",
    [
      "exec",
      ...e,
      CONTAINERS.nuxtMtls,
      "node",
      "--input-type=module",
      "-e",
      script,
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
}

/**
 * Opens an item as the viewer does; returns every segment's text.
 * Called by: P9-59 and P9-62.
 */
async function viewAll(who: "alice" | "bob", contentId: string) {
  const lic = await license(who, contentId);
  expectStatus(lic, 200);
  const meta = (await http(who, "GET", `/api/content/${contentId}`)).data;
  const ids = meta.segments.map((s: { id: string }) => s.id);
  const l = await lease(who, lic.data.licenseId, ids);
  expect(l.status, l.error).toBe(200);
  const out: string[] = [];
  for (const id of ids) {
    const res = await http(
      who,
      "GET",
      `/api/segment/${id}?leaseId=${l.leaseId}`,
      undefined,
      { raw: true },
    );
    expect(res.status).toBe(200);
    out.push(aesGcmDecrypt(l.deks.get(id), res.data).toString("utf8"));
  }
  return out;
}

describe("P9 key backend", () => {
  it("P9-58 the signing certificate the server reports chains to the PQ CA and verifies its licenses", async () => {
    const pem = await licenseSignerCert("bob");
    const leaf = new X509Certificate(pem);
    const intermediate = new X509Certificate(
      readFileSync(join(PKI_OUT, "pq", "intermediate", "intermediate.crt")),
    );
    expect(leaf.checkIssued(intermediate)).toBe(true);
    expect(leaf.verify(intermediate.publicKey)).toBe(true);
    expect(leaf.publicKey.asymmetricKeyType).toBe("ml-dsa-87");
    expect(new Date(leaf.validTo).getTime()).toBeGreaterThan(Date.now());

    const item = await createContent("alice", "text-basic.json");
    const t = decodeToken((await license("alice", item.id)).data.license);
    expect(verify(null, t.signingInput, leaf.publicKey, t.signature)).toBe(
      true,
    );

    // Like every /api route, it needs a client certificate.
    expect((await http("none", "GET", "/api/license/signer")).status).toBe(401);
  });

  it.skipIf(!keyServer)(
    `P9-59 with KMS_PROVIDER=${backend || "kmip|openbao"}, new DEKs are wrapped by the key server and content still opens`,
    async () => {
      const item = await createContent("alice", "text-basic.json");
      const wrapped = psql(
        `select wrapped_dek from segments where content_id = '${item.id}'`,
      ).split("\n");
      expect(wrapped.length).toBeGreaterThan(1);
      for (const w of wrapped) expect(w).toMatch(wrappedRe);
      // The license was signed in the key server (P9-58 checks the certificate it chains to).
      const text = await viewAll("alice", item.id);
      expect(text.join("\n").length).toBeGreaterThan(0);
    },
  );

  it.skipIf(!kmip)(
    "P9-60 (Eviden KMS) the keys can't be exported, and another certificate can't use them",
    () => {
      const out = inServer(`
      import https from "node:https";
      import { readFileSync } from "node:fs";
      const call = (cert, key, body) => new Promise((ok) => {
        const req = https.request("https://kms:9998/kmip/2_1", { method: "POST", cert, key,
          ca: readFileSync("/kms-certs/ca-bundle.pem"), headers: { "content-type": "application/json" } },
          (res) => { let b = ""; res.on("data", (d) => b += d); res.on("end", () => ok({ status: res.statusCode, body: b.slice(0, 160) })); });
        req.on("error", (e) => ok({ status: "error", body: e.message }));
        req.end(JSON.stringify(body));
      });
      const id = (v) => ({ tag: "UniqueIdentifier", type: "TextString", value: v });
      const server = [readFileSync("/kms-certs/rudrm-server.crt"), readFileSync("/kms-certs/rudrm-server.key")];
      const alice = [readFileSync("/pki/web/users/alice.crt"), readFileSync("/pki/web/users/alice.key")];
      const enc = { tag: "Encrypt", value: [id("rudrm-kek"), { tag: "CryptographicParameters", value: [
        { tag: "BlockCipherMode", type: "Enumeration", value: "GCM" }, { tag: "CryptographicAlgorithm", type: "Enumeration", value: "AES" }] },
        { tag: "Data", type: "ByteString", value: "00112233" }] };
      console.log(JSON.stringify({
        kekExport: await call(...server, { tag: "Get", value: [id("rudrm-kek")] }),
        licExport: await call(...server, { tag: "Get", value: [id("rudrm-license-87"), { tag: "KeyFormatType", type: "Enumeration", value: "PKCS8" }] }),
        serverEncrypt: await call(...server, enc),
        aliceEncrypt: await call(...alice, enc),
        aliceSign: await call(...alice, { tag: "Sign", value: [id("rudrm-license-87"), { tag: "Data", type: "ByteString", value: "00" }] }),
      }));`);
      const r = JSON.parse(out);
      expect(r.kekExport.status).not.toBe(200);
      expect(r.kekExport.body).toContain("Sensitive");
      expect(r.licExport.status).not.toBe(200);
      expect(r.licExport.body).toContain("Sensitive");
      expect(r.serverEncrypt.status).toBe(200); // the same call works for the owner...
      expect(r.aliceEncrypt.status).not.toBe(200); // ...and not for another user of the same CA
      expect(r.aliceSign.status).not.toBe(200);
    },
  );

  it.skipIf(backend !== "openbao")(
    "P9-60 (OpenBao) the keys can't be exported or reconfigured, and another certificate can't log in",
    () => {
      const out = inServer(`
      import https from "node:https";
      import { readFileSync } from "node:fs";
      const ca = readFileSync("/openbao-certs/ca-bundle.pem");
      const call = (cert, key, method, path, body, token) => new Promise((ok) => {
        const headers = { "content-type": "application/json" };
        if (token) headers["x-vault-token"] = token;
        const req = https.request("https://openbao:8200/v1/" + path, { method, cert, key, ca, headers },
          (res) => { let b = ""; res.on("data", (d) => b += d); res.on("end", () => ok({ status: res.statusCode, body: b })); });
        req.on("error", (e) => ok({ status: "error", body: e.message }));
        req.end(body ? JSON.stringify(body) : undefined);
      });
      const server = [readFileSync("/openbao-certs/rudrm-server.crt"), readFileSync("/openbao-certs/rudrm-server.key")];
      const alice = [readFileSync("/pki/web/users/alice.crt"), readFileSync("/pki/web/users/alice.key")];
      const login = await call(...server, "POST", "auth/cert/login", { name: "rudrm-server" });
      const tok = login.status === 200 ? JSON.parse(login.body).auth.client_token : "";
      console.log(JSON.stringify({
        login: login.status,
        encrypt: await call(...server, "POST", "transit/encrypt/rudrm-kek", { plaintext: "AAECAw==" }, tok),
        kekExport: await call(...server, "GET", "transit/export/encryption-key/rudrm-kek", null, tok),
        licExport: await call(...server, "GET", "transit/export/signing-key/rudrm-license-87", null, tok),
        makeExportable: await call(...server, "POST", "transit/keys/rudrm-kek/config", { exportable: true }, tok),
        readKey: await call(...server, "GET", "transit/keys/rudrm-kek", null, tok),
        aliceLogin: await call(...alice, "POST", "auth/cert/login", { name: "rudrm-server" }),
      }));`);
      const r = JSON.parse(out.trim().split("\n").pop()!);
      expect(r.login).toBe(200);
      expect(r.encrypt.status).toBe(200); // the server's token does what it needs...
      for (const k of ["kekExport", "licExport", "makeExportable", "readKey"])
        expect(r[k].status, k).toBe(403); // ...and nothing else
      expect(r.aliceLogin.status).not.toBe(200); // same CA, but not CN=rudrm-server
    },
  );

  it.skipIf(!keyServer)(
    "P9-61 unwrap follows the stored format: file-KEK DEKs still open, tampering and unknown ids fail",
    () => {
      const out = inServer(`
      import { randomBytes } from "node:crypto";
      import { wrapKey, unwrapKey } from "./server/utils/kms.ts";
      const dek = randomBytes(32);
      const asServer = await wrapKey(dek);
      process.env.KMS_PROVIDER = "file";
      const asFile = await wrapKey(dek);
      process.env.KMS_PROVIDER = "${backend}";
      const r = {
        serverPrefix: asServer.startsWith("${backend}:rudrm-kek:"),
        filePrefix: !/^(kmip|openbao):/.test(asFile),
        serverBack: (await unwrapKey(asServer)).equals(dek),
        fileBack: (await unwrapKey(asFile)).equals(dek),
      };
      const parts = asServer.split(":");
      const raw = Buffer.from(parts.pop(), "base64"); raw[raw.length - 1] ^= 1;
      r.tampered = await unwrapKey([...parts, raw.toString("base64")].join(":")).then(() => "opened", (e) => e.message);
      r.unknownId = await unwrapKey(asServer.replace("rudrm-kek", "no-such-key")).then(() => "opened", (e) => e.message);
      console.log(JSON.stringify(r));`);
      const r = JSON.parse(out.trim().split("\n").pop()!);
      expect(r).toMatchObject({
        serverPrefix: true,
        filePrefix: true,
        serverBack: true,
        fileBack: true,
      });
      expect(r.tampered).toMatch(/KMIP Decrypt failed|OpenBao decrypt failed/);
      expect(r.unknownId).toMatch(/KMIP Decrypt failed|OpenBao decrypt failed/);
    },
  );

  it.skipIf(!keyServer)(
    "P9-62 npm run kms:rewrap moves an item between backends and it still opens",
    async () => {
      const item = await createContent("alice", "text-basic.json");
      const before = await viewAll("alice", item.id);
      /** Rewraps the item's DEKs for `provider`; returns what the script printed. */
      const run = (provider: string) =>
        execFileSync(
          "docker",
          [
            "exec",
            "-e",
            `KMS_PROVIDER=${provider}`,
            CONTAINERS.nuxtMtls,
            "npm",
            "run",
            "-s",
            "kms:rewrap",
            "--",
            "--content",
            item.id,
          ],
          { encoding: "utf8", timeout: 60_000 },
        );
      /** The item's wrapped DEKs, as stored. */
      const dekOf = () =>
        psql(
          `select wrapped_dek from segments where content_id = '${item.id}'`,
        ).split("\n");

      expect(run("file")).toMatch(/now wrapped by file/);
      for (const w of dekOf()) expect(w).not.toMatch(/^(kmip|openbao):/);
      expect(await viewAll("alice", item.id)).toEqual(before);

      expect(run(backend)).toMatch(new RegExp(`now wrapped by ${backend}`));
      for (const w of dekOf()) expect(w).toMatch(wrappedRe);
      expect(await viewAll("alice", item.id)).toEqual(before);
    },
  );
});
