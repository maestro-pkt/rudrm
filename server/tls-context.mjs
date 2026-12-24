/**
 * @module tls-context (used by server.mjs)
 * Takes a new server certificate, key or CA list without a restart. The files
 * are polled: change events don't arrive reliably through a bind mount. A set
 * that can't be read or doesn't fit together keeps the running one, and is
 * tried again at the next poll.
 */
import { statSync } from "node:fs";

/**
 * @param server - an https.Server.
 * @param read - returns the full TLS options (cert, key, ca, ecdhCurve): setSecureContext replaces them all.
 * @param files - the files `read` reads.
 * @returns a function that stops watching.
 */
export function watchTls(server, read, files, { interval = 2000, log = console } = {}) {
  const stampOf = () => files.map((f) => {
    const s = statSync(f);
    return `${s.mtimeMs}:${s.size}:${s.ino}`;
  }).join(" ");
  let stamp = stampOf();
  let failed = "";
  const timer = setInterval(() => {
    try {
      const next = stampOf();
      if (next === stamp) return;
      server.setSecureContext(read());
      stamp = next;
      failed = "";
      log.log("[tls] reloaded the server certificate and CA list");
    } catch (err) {
      // Said once, not at every poll.
      if (err.message !== failed) log.warn(`[tls] reload failed, keeping the running certificate and CA list: ${err.message}`);
      failed = err.message;
    }
  }, interval);
  timer.unref();
  return () => clearInterval(timer);
}
