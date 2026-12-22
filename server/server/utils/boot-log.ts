// A device's TCG boot log, checked against its TPM quote
// (site/history/tpm-attestation-design.md). The log comes from the client, so
// nothing in it counts until it replays to the quoted PCRs - and replaying only
// covers each event's *digest*. An event's type and body are not measured. So
// every event in a PCR the policy reads must hash to its digest, and is judged by
// that body alone, whatever type it claims.
import { createHash } from "node:crypto";

const MAX_LOG = 1024 * 1024;
const MAX_DEPTH = 4;
const SHA256 = 0x000b;
const EV = { noAction: 3 };
const PCR_SECURE_BOOT = 7;
const PCR_WINDOWS = 12;
/** SHA-256 of the db certificates Microsoft signs the Windows boot manager under. */
const WINDOWS_BOOT_CAS = new Set([
  "e8e95f0733a55e8bad7be0a1413ee23c51fcea64b3c8fa6a786935fddcc71961", // Microsoft Windows Production PCA 2011
  "076f1fea90ac29155ebf77c17682f75f1fdd1be196da302dc8461e350a9ae330", // Windows UEFI CA 2023
]);

/** Windows' boot settings in PCR 12: tag id, and the value that is safe. */
const SETTINGS = [
  { id: 0x00040001, name: "boot debugging", safe: 0 },
  { id: 0x00050001, name: "kernel debugging", safe: 0 },
  { id: 0x00050003, name: "test signing", safe: 0 },
  { id: 0x00050002, name: "code integrity", safe: 1 },
];
const CONTAINER = 0x40000000;

interface BootEvent {
  pcr: number;
  type: number;
  digest: Buffer;
  body: Buffer;
}

const malformed = () => new Error("malformed boot log");
const sha256 = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();

function reader(buf: Buffer) {
  let at = 0;
  const take = (n: number) => {
    if (n < 0 || at + n > buf.length) throw malformed();
    return buf.subarray(at, (at += n));
  };
  return { take, u16: () => take(2).readUInt16LE(0), u32: () => take(4).readUInt32LE(0), more: () => at < buf.length };
}

function parse(log: Buffer): BootEvent[] {
  if (log.length > MAX_LOG) throw new Error("boot log is too large");
  const r = reader(log);
  // The first record is in the old SHA-1 layout and describes the rest.
  r.u32();
  r.u32();
  r.take(20);
  const spec = reader(r.take(r.u32()));
  if (spec.take(16).toString("latin1") !== "Spec ID Event03\0") throw malformed();
  spec.take(8);
  const sizes = new Map<number, number>();
  for (let n = spec.u32(); n > 0; n--) sizes.set(spec.u16(), spec.u16());
  if (sizes.get(SHA256) !== 32) throw new Error("boot log has no SHA-256 bank");

  const events: BootEvent[] = [];
  while (r.more()) {
    const pcr = r.u32();
    const type = r.u32();
    let digest: Buffer | undefined;
    for (let n = r.u32(); n > 0; n--) {
      const alg = r.u16();
      const size = sizes.get(alg);
      if (size === undefined) throw malformed();
      const value = r.take(size);
      if (alg === SHA256) digest = value;
    }
    const body = r.take(r.u32());
    if (!digest) throw malformed();
    events.push({ pcr, type, digest, body });
  }
  return events;
}

function replay(events: BootEvent[]): Map<number, Buffer> {
  const pcrs = new Map<number, Buffer>();
  for (const e of events) {
    if (e.type === EV.noAction) {
      // Firmware records the locality PCR 0 started from without extending it.
      if (e.pcr === 0 && e.body.subarray(0, 16).toString("latin1") === "StartupLocality\0") {
        pcrs.set(0, Buffer.concat([Buffer.alloc(31), e.body.subarray(16, 17)]));
      }
      continue;
    }
    pcrs.set(e.pcr, sha256(pcrs.get(e.pcr) ?? Buffer.alloc(32), e.digest));
  }
  return pcrs;
}

/** The SecureBoot variable's value if this event measures it. */
function secureBootValue(body: Buffer): number | undefined {
  if (body.length < 32) return undefined;
  const nameLength = Number(body.readBigUInt64LE(16)) * 2;
  const dataLength = Number(body.readBigUInt64LE(24));
  if (body.subarray(32, 32 + nameLength).toString("utf16le") !== "SecureBoot") return undefined;
  return dataLength === 1 ? body[32 + nameLength] : 0;
}

/**
 * For an event that measures a `db` entry (the variable itself, or the authority
 * an image was accepted under): the SHA-256 of what follows the owner GUID.
 */
function dbEntry(body: Buffer): string | undefined {
  if (body.length < 32) return undefined;
  const nameLength = Number(body.readBigUInt64LE(16)) * 2;
  if (body.subarray(32, 32 + nameLength).toString("utf16le") !== "db") return undefined;
  return sha256(body.subarray(32 + nameLength + 16)).toString("hex");
}

/** The leaf tags of a PCR 12 event; containers hold more. None for a body that isn't tags. */
function tags(body: Buffer): [number, Buffer][] {
  const found: [number, Buffer][] = [];
  const walk = (buf: Buffer, depth: number) => {
    if (depth > MAX_DEPTH) throw malformed();
    const r = reader(buf);
    while (r.more()) {
      const id = r.u32();
      const value = r.take(r.u32());
      if (id & CONTAINER) walk(value, depth + 1);
      else found.push([id, value]);
    }
  };
  try {
    walk(body, 0);
  } catch {
    // e.g. a separator. The body is what was measured, so nothing is being hidden.
  }
  return found;
}

/**
 * Why this boot is unsafe; empty when it passes. Throws when the log cannot be
 * believed at all. `quote` is what `verifyQuote` returned for the same boot.
 */
export function evaluateBootLog(log: Buffer, quote: { pcrs: number[]; pcrDigest: Buffer }): string[] {
  if (!quote.pcrs.includes(PCR_SECURE_BOOT) || !quote.pcrs.includes(PCR_WINDOWS)) {
    throw new Error("the quote leaves out PCR 7 or 12");
  }
  const events = parse(log);
  const pcrs = replay(events);
  if (!sha256(...quote.pcrs.map((i) => pcrs.get(i) ?? Buffer.alloc(32))).equals(quote.pcrDigest)) {
    throw new Error("the boot log does not match the quoted PCRs");
  }

  const reasons = new Set<string>();
  const measured = new Set<string>();
  // Firmware closes its own PCR 7 measurements with a 4-byte separator; anything
  // the OS extends afterwards can't be what shows Secure Boot was on.
  let firmwareDone = false;
  // The first image accepted after that is the boot manager. Unless Windows signed
  // it, another system is running and can write PCR 12 as it likes.
  let bootManagerCa: string | undefined;
  // Windows closes PCR 12 with a separator before it runs anything else.
  const openWindows = new Set<string>();
  let windowsDone = false;
  for (const e of events) {
    if (e.pcr !== PCR_SECURE_BOOT && e.pcr !== PCR_WINDOWS) continue;
    if (e.type === EV.noAction) continue;
    if (!sha256(e.body).equals(e.digest)) throw new Error("a boot log event was altered");
    // Every occurrence must be safe: a later event can't take back an earlier one.
    if (e.pcr === PCR_SECURE_BOOT) {
      if (e.body.length === 4) firmwareDone = true;
      else if (firmwareDone) bootManagerCa ??= dbEntry(e.body);
      const value = secureBootValue(e.body);
      if (value === undefined) continue;
      if (value !== 1) reasons.add("Secure Boot is off");
      if (!firmwareDone) measured.add("Secure Boot");
    } else {
      if (e.body.length === 4) windowsDone = true;
      for (const [id, value] of tags(e.body)) {
        const setting = SETTINGS.find((s) => s.id === id);
        if (!setting) continue;
        if (!windowsDone) openWindows.add(setting.name);
        if (value.length !== 1 || value[0] !== setting.safe) {
          reasons.add(`${setting.name} is ${setting.safe ? "off" : "on"}`);
        }
      }
    }
  }
  if (windowsDone) for (const name of openWindows) measured.add(name);
  if (!bootManagerCa || !WINDOWS_BOOT_CAS.has(bootManagerCa)) reasons.add("the boot manager was not authorised by Windows");
  for (const name of ["Secure Boot", ...SETTINGS.map((s) => s.name)]) {
    if (!measured.has(name)) reasons.add(`${name} was not measured`);
  }
  return [...reasons];
}
