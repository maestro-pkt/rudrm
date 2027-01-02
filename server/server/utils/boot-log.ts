/**
 * @module utils/boot-log
 * A device's TCG boot log, checked against its TPM quote
 * (site/history/tpm-attestation-design.md). The log comes from the client, so
 * nothing in it counts until it replays to the quoted PCRs - and replaying only
 * covers each event's *digest*. An event's type and body are not measured. So
 * every event in a PCR the policy reads must hash to its digest, and is judged by
 * that body alone, whatever type it claims.
 * Used by api/attest/boot.post.ts, after utils/device-auth.ts checked the quote.
 */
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

/** One parsed TCG log event: PCR index, event type, measured digest, and raw body. */
interface BootEvent {
  pcr: number;
  type: number;
  digest: Buffer;
  body: Buffer;
}

/**
 * The error for a log that can't be parsed.
 * Called by: the parsers here.
 */
const malformed = () => new Error("malformed boot log");
/**
 * SHA-256 of the parts, concatenated.
 * Called by: replay(), dbAuthority() and evaluateBootLog().
 */
const sha256 = (...parts: Buffer[]) =>
  createHash("sha256").update(Buffer.concat(parts)).digest();

/**
 * A bounds-checked little-endian cursor over the log:
 * every read throws "malformed boot log" instead of running past the buffer.
 * Called by: parse() and tags().
 * @param buf - the bytes to read from.
 */
function reader(buf: Buffer) {
  let at = 0;
  /** The next `n` bytes, as a view. */
  const take = (n: number) => {
    if (n < 0 || at + n > buf.length) throw malformed();
    return buf.subarray(at, (at += n));
  };
  return {
    take,
    u16: () => take(2).readUInt16LE(0),
    u32: () => take(4).readUInt32LE(0),
    more: () => at < buf.length,
  };
}

/**
 * Parses a TCG "Spec ID Event03" log into events (SHA-256 bank required).
 * Called by: evaluateBootLog().
 * @param log - the raw boot log bytes (client-supplied, at most 1 MiB).
 * @returns the events in log order.
 * @throws when the log is oversized, has no SHA-256 bank, or is malformed.
 */
function parse(log: Buffer): BootEvent[] {
  if (log.length > MAX_LOG) throw new Error("boot log is too large");
  const r = reader(log);
  // The first record is in the old SHA-1 layout and describes the rest.
  r.u32();
  r.u32();
  r.take(20);
  const spec = reader(r.take(r.u32()));
  if (spec.take(16).toString("latin1") !== "Spec ID Event03\0")
    throw malformed();
  // platformClass, spec version (minor, major, errata) and uintnSize
  spec.take(8);
  // Digest size by hash algorithm: the events below list digests without their lengths.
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

/**
 * Replays events into PCR values (extend = SHA-256 of previous || digest),
 * handling the locality-0 no-action event firmware records without extending.
 * Called by: evaluateBootLog().
 * @param events - parsed log events.
 * @returns PCR index -> final value (only PCRs that were extended).
 */
function replay(events: BootEvent[]): Map<number, Buffer> {
  const pcrs = new Map<number, Buffer>();
  for (const e of events) {
    if (e.type === EV.noAction) {
      // Firmware records the locality PCR 0 started from without extending it.
      if (
        e.pcr === 0 &&
        e.body.subarray(0, 16).toString("latin1") === "StartupLocality\0"
      ) {
        pcrs.set(0, Buffer.concat([Buffer.alloc(31), e.body.subarray(16, 17)]));
      }
      continue;
    }
    pcrs.set(e.pcr, sha256(pcrs.get(e.pcr) ?? Buffer.alloc(32), e.digest));
  }
  return pcrs;
}

/**
 * The SecureBoot variable's value if this event measures it. The body is a UEFI_VARIABLE_DATA:
 * vendor GUID (16), name length in characters (8), data length (8), UTF-16 name, data.
 * Called by: evaluateBootLog().
 * @returns the value; 0 when the data is not one byte; undefined for any other event.
 */
function secureBootValue(body: Buffer): number | undefined {
  if (body.length < 32) return undefined;
  const nameLength = Number(body.readBigUInt64LE(16)) * 2;
  const dataLength = Number(body.readBigUInt64LE(24));
  if (body.subarray(32, 32 + nameLength).toString("utf16le") !== "SecureBoot")
    return undefined;
  return dataLength === 1 ? body[32 + nameLength] : 0;
}

/**
 * The variable itself, as opposed to one entry of it: a chain of EFI_SIGNATURE_LISTs.
 * Called by: dbAuthority().
 */
function isSignatureLists(data: Buffer): boolean {
  let at = 0;
  while (at + 28 <= data.length) {
    // ListSize, HeaderSize, SignatureSize: a header and at least one whole entry.
    const size = data.readUInt32LE(at + 16);
    const each = data.readUInt32LE(at + 24);
    const entries = size - 28 - data.readUInt32LE(at + 20);
    if (
      each <= 16 ||
      entries < each ||
      entries % each !== 0 ||
      at + size > data.length
    )
      return false;
    at += size;
  }
  return at > 0 && at === data.length;
}

/**
 * For an authority event (the `db` entry an image was accepted under): the
 * SHA-256 of what follows the owner GUID. The type isn't measured, so the shape
 * of what was is what tells an authority from the measurement of `db`.
 * Called by: evaluateBootLog().
 * @param body - the event body, a UEFI_VARIABLE_DATA (see secureBootValue).
 * @param afterSeparator - whether the firmware's separator has been seen.
 * @returns the hex hash, or undefined when this is no authority.
 */
function dbAuthority(
  body: Buffer,
  afterSeparator: boolean,
): string | undefined {
  if (body.length < 32) return undefined;
  const nameLength = Number(body.readBigUInt64LE(16)) * 2;
  if (body.subarray(32, 32 + nameLength).toString("utf16le") !== "db")
    return undefined;
  const data = body.subarray(32 + nameLength);
  // The firmware measures `db` itself before its separator. After it, whatever a
  // db event looks like, it is taken as an authority.
  return !afterSeparator && isSignatureLists(data)
    ? undefined
    : sha256(data.subarray(16)).toString("hex");
}

/**
 * The leaf tags of a PCR 12 event; containers hold more. None for a body that isn't tags.
 * Called by: evaluateBootLog().
 */
function tags(body: Buffer): [number, Buffer][] {
  const found: [number, Buffer][] = [];
  /** Collects the tags in `buf`, descending into containers up to MAX_DEPTH. */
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
 * Called by: api/attest/boot.post.ts.
 * @param log - the raw TCG log.
 * @param quote - the PCRs quoted and the digest of their values.
 * @returns the reasons, for the device record and the audit log.
 */
export function evaluateBootLog(
  log: Buffer,
  quote: { pcrs: number[]; pcrDigest: Buffer },
): string[] {
  if (
    !quote.pcrs.includes(PCR_SECURE_BOOT) ||
    !quote.pcrs.includes(PCR_WINDOWS)
  ) {
    throw new Error("the quote leaves out PCR 7 or 12");
  }
  const events = parse(log);
  const pcrs = replay(events);
  if (
    !sha256(...quote.pcrs.map((i) => pcrs.get(i) ?? Buffer.alloc(32))).equals(
      quote.pcrDigest,
    )
  ) {
    throw new Error("the boot log does not match the quoted PCRs");
  }

  const reasons = new Set<string>();
  const measured = new Set<string>();
  // Firmware closes its own PCR 7 measurements with a 4-byte separator; anything
  // the OS extends afterwards can't be what shows Secure Boot was on.
  let firmwareDone = false;
  // Whatever the firmware lets in can write the later PCRs as it likes. So the
  // first thing after its separator has to be Windows' authority for the boot
  // manager, and no other authority may appear anywhere.
  let bootManagerIsWindows: boolean | undefined;
  let otherAuthority = false;
  // Windows closes PCR 12 with a separator before it runs anything else.
  const openWindows = new Set<string>();
  let windowsDone = false;
  for (const e of events) {
    if (e.pcr !== PCR_SECURE_BOOT && e.pcr !== PCR_WINDOWS) continue;
    if (e.type === EV.noAction) continue;
    if (!sha256(e.body).equals(e.digest))
      throw new Error("a boot log event was altered");
    // Every occurrence must be safe: a later event can't take back an earlier one.
    if (e.pcr === PCR_SECURE_BOOT) {
      if (e.body.length === 4) firmwareDone = true;
      else {
        const authority = dbAuthority(e.body, firmwareDone);
        const windows =
          authority !== undefined && WINDOWS_BOOT_CAS.has(authority);
        if (authority !== undefined && !windows) otherAuthority = true;
        if (firmwareDone) bootManagerIsWindows ??= windows;
      }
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
  if (!bootManagerIsWindows || otherAuthority)
    reasons.add("the boot manager was not authorized by Windows");
  for (const name of ["Secure Boot", ...SETTINGS.map((s) => s.name)]) {
    if (!measured.has(name)) reasons.add(`${name} was not measured`);
  }
  return [...reasons];
}
