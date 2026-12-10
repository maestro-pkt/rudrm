import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";

// node:crypto has no CRL parser, so this shells out to the openssl CLI
// (installed via apt in the Dockerfile) rather than hand-rolling ASN.1.
// `currentRevokedSerials()` rereads a CRL file whenever it changes on disk
// (threat model T-08), so a re-issued CRL - e.g. after `user-pki.sh remove`
// - takes effect within CRL_RECHECK_MS without a restart.
export type RevokedSet = Set<string>;

export function loadRevokedSerials(crlPath: string): RevokedSet {
  const text = execFileSync("openssl", ["crl", "-in", crlPath, "-noout", "-text"], {
    encoding: "utf8",
  });
  const serials: RevokedSet = new Set();
  const re = /Serial Number:\s*([0-9A-Fa-f]+)/g;
  let match: RegExpExecArray | null;
  // eslint-disable-next-line no-cond-assign
  while ((match = re.exec(text))) {
    serials.add(match[1].toUpperCase());
  }
  return serials;
}

export function isRevoked(serialNumber: string, revoked: RevokedSet): boolean {
  return revoked.has(serialNumber.toUpperCase());
}

const CRL_RECHECK_MS = Number(process.env.CRL_RECHECK_MS ?? 2000);
const cache = new Map<string, { checkedAt: number; mtimeMs: number; size: number; serials: RevokedSet }>();

/**
 * The revoked serials in `crlPath`, reloaded when the file's mtime or size
 * changes; the file is stat()ed at most once per CRL_RECHECK_MS. If a reload
 * fails (e.g. the file is mid-write), the last good set is kept and the
 * reload is retried on the next check.
 */
export function currentRevokedSerials(crlPath: string, now = Date.now()): RevokedSet {
  const hit = cache.get(crlPath);
  if (hit && now - hit.checkedAt < CRL_RECHECK_MS) return hit.serials;
  try {
    const st = statSync(crlPath);
    if (hit && st.mtimeMs === hit.mtimeMs && st.size === hit.size) {
      hit.checkedAt = now;
      return hit.serials;
    }
    const serials = loadRevokedSerials(crlPath);
    cache.set(crlPath, { checkedAt: now, mtimeMs: st.mtimeMs, size: st.size, serials });
    if (hit) console.log(`[crl] reloaded ${crlPath}: ${serials.size} revoked`);
    return serials;
  } catch (err) {
    if (!hit) throw err; // no good copy yet: fail closed, as at boot
    console.warn(`[crl] reload of ${crlPath} failed, keeping the previous list: ${(err as Error).message}`);
    hit.checkedAt = now;
    return hit.serials;
  }
}
