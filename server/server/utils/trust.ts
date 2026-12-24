/**
 * @module utils/trust
 * The CAs that may have issued a browser-facing client certificate, read from a
 * trust directory: generations.json, ca-bundle.pem, and each issuer's
 * certificate and CRL at the paths the list gives. The RUDRM PKI's trust-sync
 * writes it, as does the PKI's testkit. There may be several
 * issuers at once, each with its own CRL, and the set changes while the server
 * runs. Only a "users" issuer's certificates are a person's. The list is taken
 * as given: whoever writes the directory has checked it. The PQ hierarchy
 * (devices) is not part of it.
 */
import { X509Certificate } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { currentRevokedSerials, isRevoked } from "./crl.ts";

export type Issuer = { id: string; role: string; state: string; certificate: X509Certificate; certPath: string; crlPath: string };

/** CLASSICAL_PKI_DIR, or web/ under PKI_OUT (testkit's output). */
export function trustDir(): string {
  return process.env.CLASSICAL_PKI_DIR
    ?? join(process.env.PKI_OUT ?? join(process.cwd(), "..", "pki", "out"), "web");
}

const RECHECK_MS = Number(process.env.CRL_RECHECK_MS ?? 2000);
type Loaded = { checkedAt: number; stamp: string; files: string[]; issuers: Issuer[] };
const cache = new Map<string, Loaded>();

/** Changes when any of `files` is replaced (they are renamed into place) or deleted. */
const stampOf = (files: string[]) => files.map((f) => {
  const s = statSync(f, { throwIfNoEntry: false });
  return s ? `${s.mtimeMs}:${s.size}:${s.ino}` : "gone";
}).join(" ");

function load(dir: string): Loaded {
  const listPath = join(dir, "generations.json");
  const before = stampOf([listPath]);
  const { generations } = JSON.parse(readFileSync(listPath, "utf8")) as {
    generations: { id: string; role: string; state: string; certificate: string; crl: string }[];
  };
  const found = generations.filter((g) => g.state !== "retired").map((g): Issuer => {
    if (!g.id || !g.certificate || !g.crl) throw new Error(`${listPath} has an incomplete entry`);
    const certPath = join(dir, g.certificate);
    return { id: g.id, role: g.role, state: g.state, certPath, crlPath: join(dir, g.crl), certificate: new X509Certificate(readFileSync(certPath)) };
  });
  const files = [listPath, ...found.map((i) => i.certPath)];
  return { checkedAt: Date.now(), stamp: [before, stampOf(files.slice(1))].join(" ").trim(), files, issuers: found };
}

/**
 * The issuers in `dir`, reread when a file changes (checked at most every 2 s,
 * or on every call with `recheck`). A list that can't be read keeps the last
 * good one.
 * @throws when there has never been a good one.
 */
export function issuers(dir = trustDir(), recheck = false): Issuer[] {
  const hit = cache.get(dir);
  if (hit && !recheck && Date.now() - hit.checkedAt < RECHECK_MS) return hit.issuers;
  try {
    if (hit && stampOf(hit.files) === hit.stamp) {
      hit.checkedAt = Date.now();
      return hit.issuers;
    }
    const loaded = load(dir);
    cache.set(dir, loaded);
    if (hit) console.log(`[trust] reloaded ${dir}: ${loaded.issuers.map((i) => i.id).join(", ") || "no issuers"}`);
    return loaded.issuers;
  } catch (err) {
    if (!hit) throw err;
    console.warn(`[trust] reload of ${dir} failed, keeping the previous issuers: ${(err as Error).message}`);
    hit.checkedAt = Date.now();
    return hit.issuers;
  }
}

/** The issuer that signed `cert`, by name, key identifier and signature. */
export function issuerOf(cert: X509Certificate, among = issuers()): Issuer | undefined {
  return among.find((i) => cert.checkIssued(i.certificate) && cert.verify(i.certificate.publicKey));
}

/**
 * Whether the issuer's CRL lists `serial`. "unavailable" when that CRL is
 * missing, unsigned or out of date: it says nothing about other issuers.
 */
export function revocationOf(issuer: Issuer, serial: string, recheck = false): "good" | "revoked" | "unavailable" {
  try {
    return isRevoked(serial, currentRevokedSerials(issuer.crlPath, issuer.certPath, Date.now(), recheck)) ? "revoked" : "good";
  } catch (err) {
    console.warn(`[trust] no usable CRL for ${issuer.id}: ${(err as Error).message}`);
    return "unavailable";
  }
}
