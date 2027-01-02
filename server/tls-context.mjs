/**
 * @module tls-context
 * Takes a new server certificate, key or CA list without a restart. The files
 * are polled: change events don't arrive reliably through a bind mount. A set
 * that can't be read or doesn't fit together keeps the running one, and is
 * tried again at the next poll. Used by server.mjs.
 */
import { statSync } from "node:fs";

/**
 * Polls `files` and gives the server a new TLS context when one has changed. Open connections
 * keep the context they started with.
 * Called by: server.mjs, once at startup.
 * @param {import("node:https").Server} server - the server to update.
 * @param {() => import("node:tls").SecureContextOptions} read - returns the full TLS options
 *   (cert, key, ca, ecdhCurve): setSecureContext replaces them all.
 * @param {string[]} files - the files `read` reads.
 * @param {{ interval?: number, log?: Pick<Console, "log" | "warn"> }} [options] - ms between
 *   polls, and where to report; set by unit tests.
 * @returns {() => void} a function that stops watching.
 * @throws {Error} when a file is missing at startup; later that only delays the reload.
 */
export function watchTls(
  server,
  read,
  files,
  { interval = 2000, log = console } = {},
) {
  /**
   * A string that changes when any file is replaced or rewritten.
   * Called by: watchTls() at startup, and each poll.
   * @returns {string} mtime, size and inode of each file.
   */
  const stampOf = () =>
    files
      .map((f) => {
        const s = statSync(f);
        return `${s.mtimeMs}:${s.size}:${s.ino}`;
      })
      .join(" ");
  let stamp = stampOf();
  let failed = "";
  const timer = setInterval(() => {
    try {
      // Taken before the files are read: one replaced meanwhile is noticed at the next poll.
      const next = stampOf();
      if (next === stamp) return;
      server.setSecureContext(read());
      stamp = next;
      failed = "";
      log.log("[tls] reloaded the server certificate and CA list");
    } catch (err) {
      // Said once, not at every poll.
      if (err.message !== failed)
        log.warn(
          `[tls] reload failed, keeping the running certificate and CA list: ${err.message}`,
        );
      failed = err.message;
    }
  }, interval);
  // Watching alone must not keep the process running.
  timer.unref();
  return () => clearInterval(timer);
}
