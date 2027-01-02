/**
 * @module utils/crl-parse
 * Decodes a certificate revocation list (RFC 5280 section 5, DER or PEM) and checks its signature,
 * neither of which node:crypto does for a CRL. `openssl crl -text` prints 100 to 200 bytes per
 * entry and takes seconds on a big list; this reads 100,000 entries in a fraction of one.
 *
 * The bytes are untrusted until `signedBy` says otherwise, so anything that isn't well-formed DER
 * throws: a list that is only partly read would let revoked certificates back in.
 *
 * RUDRM (server/server/utils/crl-parse.ts) and the RUDRM PKI (portal/server/utils/crl-parse.ts)
 * each have a copy of this file. Keep them the same.
 *
 * Used by: readCrl() in utils/crl.ts, which adds the rules on expiry, rollback and the last good list.
 */
import { verify, type X509Certificate } from "node:crypto";

/** What decodeCrl() makes of a file, and signedBy() checks. The buffers are views into `der`. */
export type DecodedCrl = {
  /** The whole list, without any PEM wrapping. */
  der: Buffer;
  /** Revoked serials, written as X509Certificate.serialNumber writes them. */
  serials: Set<string>;
  /** Rises with every list a CA issues; readCrl()'s caller uses it to refuse an older one. */
  crlNumber?: bigint;
  /** When the list expires. In ms since 1970. */
  nextUpdate?: number;
  /** The issuer's Name, tag and length included. */
  issuer: Buffer;
  /** TBSCertList, tag and length included: the bytes that were signed. */
  tbs: Buffer;
  /** The signature algorithm's OID, as the hex of its DER content. */
  algorithm: string;
  /** The signature, without the BIT STRING's unused-bits byte. */
  signature: Buffer;
};

// The DER tags a CRL uses. EXPLICIT_0 wraps the version in a certificate and the extensions in a CRL.
const INTEGER = 0x02,
  BIT_STRING = 0x03,
  OCTET_STRING = 0x04,
  OID = 0x06,
  SEQUENCE = 0x30;
const BOOLEAN = 0x01,
  UTC_TIME = 0x17,
  GENERALIZED_TIME = 0x18,
  EXPLICIT_0 = 0xa0;
/** The cRLNumber extension, 2.5.29.20. */
const CRL_NUMBER = "551d14";

/** One DER value: its tag, and where it, its content and the next value start. */
type Value = { tag: number; at: number; start: number; end: number };

/**
 * Refuses the file.
 * Called by: everything here that reads DER.
 * @param what - the fault, for the log.
 * @throws always.
 */
const bad = (what: string): never => {
  throw new Error(`malformed CRL: ${what}`);
};

/**
 * Reads the DER values between two offsets, in order, and never outside them. Containers are read
 * with a reader of their own, so a bad length inside one can't reach past its end.
 * Used by: decodeCrl(), comparable() and subjectOf().
 */
class Reader {
  der: Buffer;
  at: number;
  end: number;

  /**
   * @param der - the bytes that offsets refer to; never copied.
   * @param at - where to start.
   * @param end - the first byte not to read.
   */
  constructor(der: Buffer, at = 0, end = der.length) {
    this.der = der;
    this.at = at;
    this.end = end;
  }

  /** Whether anything is left to read. */
  get more(): boolean {
    return this.at < this.end;
  }

  /** Whether the next value has one of these tags: how optional fields are told apart. */
  is(...tags: number[]): boolean {
    return this.more && tags.includes(this.der[this.at]!);
  }

  /**
   * Reads one value and moves past it.
   * @param tags - the tags allowed here; none means any.
   * @returns where the value is.
   * @throws when it has another tag, isn't DER, or runs past this reader's end.
   */
  next(...tags: number[]): Value {
    const { der, at, end } = this;
    if (at + 2 > end) bad("it ends too early");
    const tag = der[at]!;
    if (tags.length && !tags.includes(tag))
      bad(`unexpected tag 0x${tag.toString(16)} at byte ${at}`);
    // Low five bits all set means that the tag number follows in more bytes. Nothing in X.509 needs it.
    if ((tag & 0x1f) === 0x1f) bad("multi-byte tag");
    let start = at + 2;
    let length = der[at + 1]!;
    if (length & 0x80) {
      // Long form: the low bits count the length bytes. Zero of them is BER's indefinite length.
      const bytes = length & 0x7f;
      if (bytes < 1 || bytes > 4 || start + bytes > end)
        bad(`bad length at byte ${at}`);
      length = der.readUIntBE(start, bytes);
      // DER has one way to write a length: the shortest.
      if (length < 0x80 || der[start] === 0) bad(`bad length at byte ${at}`);
      start += bytes;
    }
    if (start + length > end)
      bad(`the value at byte ${at} runs past its container`);
    this.at = start + length;
    return { tag, at, start, end: this.at };
  }

  /**
   * Reads one value and returns a reader for its content.
   * @param tags - as for next().
   */
  into(...tags: number[]): Reader {
    const value = this.next(...tags);
    return new Reader(this.der, value.start, value.end);
  }

  /**
   * Ends a container whose fields have all been read.
   * @throws when something is left over.
   */
  done(): void {
    if (this.more) bad(`unexpected data at byte ${this.at}`);
  }
}

/** A value's content, without its tag and length. */
const content = (der: Buffer, value: Value) =>
  der.subarray(value.start, value.end);
/** A value with its tag and length. */
const whole = (der: Buffer, value: Value) => der.subarray(value.at, value.end);

/**
 * An INTEGER's value.
 * Called by: serial(), and decodeCrl() for the version and CRL number.
 * @throws when it is empty, or longer than its value needs.
 */
function integer(der: Buffer, value: Value): bigint {
  const bytes = content(der, value);
  if (!bytes.length) bad("empty integer");
  // DER allows a leading 00 or ff only where the sign bit would otherwise be wrong.
  if (
    bytes.length > 1 &&
    ((bytes[0] === 0 && bytes[1]! < 0x80) ||
      (bytes[0] === 0xff && bytes[1]! >= 0x80))
  ) {
    bad("padded integer");
  }
  return BigInt.asIntN(bytes.length * 8, BigInt(`0x${bytes.toString("hex")}`));
}

/**
 * A serial as X509Certificate.serialNumber gives it: whole bytes, uppercase, "-" if negative.
 * isRevoked() compares the two as strings, so any difference would let a revoked certificate in.
 * Called by: decodeCrl(), for each entry.
 */
function serial(der: Buffer, value: Value): string {
  const number = integer(der, value);
  if (number === 0n) return "0";
  const hex = (number < 0n ? -number : number).toString(16).toUpperCase();
  return `${number < 0n ? "-" : ""}${hex.length % 2 ? "0" : ""}${hex}`;
}

/**
 * A UTCTime or GeneralizedTime in ms since 1970, in the one form RFC 5280 allows (seconds and Z).
 * Called by: decodeCrl(), for thisUpdate and nextUpdate.
 * @throws when it isn't a real date in that form.
 */
function time(der: Buffer, value: Value): number {
  const text = content(der, value).toString("latin1");
  const parts = (
    value.tag === UTC_TIME
      ? /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/
      : /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/
  ).exec(text);
  if (!parts) return bad("bad date");
  const [year, month, day, hour, minute, second] = parts
    .slice(1)
    .map(Number) as [number, number, number, number, number, number];
  // A UTCTime has two year digits: 50 to 99 are 19xx (RFC 5280 section 4.1.2.5.1).
  const full = value.tag === UTC_TIME ? year + (year < 50 ? 2000 : 1900) : year;
  const ms = Date.UTC(full, month - 1, day, hour, minute, second);
  // Date.UTC would turn 31 February into 3 March.
  const iso = `${String(full).padStart(4, "0")}-${parts[2]}-${parts[3]}T${parts[4]}:${parts[5]}:${parts[6]}.000Z`;
  if (new Date(ms).toISOString() !== iso) bad("bad date");
  return ms;
}

/**
 * The bytes of a DER file, or of the first CRL in a PEM one.
 * Called by: decodeCrl().
 * @throws when it is neither, or the PEM is damaged.
 */
function toDer(file: Buffer): Buffer {
  if (file[0] === SEQUENCE) return file;
  const BEGIN = "-----BEGIN X509 CRL-----";
  const text = file.toString("latin1");
  // Not one regex over the lot: backtracking over megabytes of base64 can exhaust its stack.
  const begin = text.indexOf(BEGIN);
  const end = text.indexOf("-----END X509 CRL-----", begin);
  if (begin < 0 || end < 0) bad("neither DER nor a complete PEM file");
  const base64 = text.slice(begin + BEGIN.length, end).replace(/\s+/g, "");
  const der = Buffer.from(base64, "base64");
  // Buffer.from skips what isn't base64.
  if (der.toString("base64") !== base64) bad("bad base64");
  return der;
}

/**
 * Decodes a CRL file. This does not check the signature: see `signedBy`.
 * Called by: readCrl() in utils/crl.ts, each time a list's file has changed.
 * @param file - the file's bytes, DER or PEM.
 * @throws when any part of it is malformed.
 */
export function decodeCrl(file: Buffer): DecodedCrl {
  const der = toDer(file);
  const outer = new Reader(der);
  const list = outer.into(SEQUENCE);
  outer.done();

  // CertificateList: the signed part, then how it was signed, then the signature.
  const tbs = list.next(SEQUENCE);
  const algorithm = list.next(SEQUENCE);
  const signature = content(der, list.next(BIT_STRING));
  list.done();
  // The first byte of a BIT STRING counts unused bits at its end. A signature is whole bytes.
  if (signature.length < 2 || signature[0] !== 0) bad("bad signature");

  // TBSCertList, field by field. The version (1 means v2) is absent from a v1 list.
  const body = new Reader(der, tbs.start, tbs.end);
  if (body.is(INTEGER) && integer(der, body.next()) !== 1n)
    bad("unknown version");
  // The algorithm is stated inside the signed part too, so that it can't be swapped.
  if (!whole(der, body.next(SEQUENCE)).equals(whole(der, algorithm)))
    bad("two different signature algorithms");
  const issuer = whole(der, body.next(SEQUENCE));
  time(der, body.next(UTC_TIME, GENERALIZED_TIME)); // thisUpdate
  const nextUpdate = body.is(UTC_TIME, GENERALIZED_TIME)
    ? time(der, body.next())
    : undefined;

  const serials = new Set<string>();
  // Absent when nothing is revoked, though some CAs write an empty one.
  if (body.is(SEQUENCE)) {
    const entries = body.into();
    while (entries.more) {
      const entry = entries.into(SEQUENCE);
      serials.add(serial(der, entry.next(INTEGER)));
      entry.next(UTC_TIME, GENERALIZED_TIME);
      if (entry.more) entry.next(SEQUENCE); // reason and so on: listed is revoked, whatever they say
      entry.done();
    }
  }

  let crlNumber: bigint | undefined;
  if (body.is(EXPLICIT_0)) {
    const wrapper = body.into();
    const extensions = wrapper.into(SEQUENCE);
    wrapper.done();
    while (extensions.more) {
      const extension = extensions.into(SEQUENCE);
      const id = content(der, extension.next(OID)).toString("hex");
      if (extension.is(BOOLEAN)) extension.next(); // critical
      const value = extension.into(OCTET_STRING);
      extension.done();
      if (id !== CRL_NUMBER) continue;
      if (crlNumber !== undefined) bad("two CRL numbers");
      crlNumber = integer(der, value.next(INTEGER));
      value.done();
      if (crlNumber < 0n) bad("negative CRL number");
    }
  }
  body.done();

  return {
    der,
    serials,
    crlNumber,
    nextUpdate,
    issuer,
    tbs: whole(der, tbs),
    algorithm: content(
      der,
      new Reader(der, algorithm.start, algorithm.end).next(OID),
    ).toString("hex"),
    signature: signature.subarray(1),
  };
}

/**
 * Signature algorithms checked here, by OID: the key type each needs, and its hash. In order: ECDSA
 * with SHA-256, 384 and 512; RSA PKCS #1 v1.5 with the same; Ed25519; Ed448, which hash for themselves.
 */
const ALGORITHMS: Record<string, [keyType: string, hash: string | null]> = {
  "2a8648ce3d040302": ["ec", "sha256"],
  "2a8648ce3d040303": ["ec", "sha384"],
  "2a8648ce3d040304": ["ec", "sha512"],
  "2a864886f70d01010b": ["rsa", "sha256"],
  "2a864886f70d01010c": ["rsa", "sha384"],
  "2a864886f70d01010d": ["rsa", "sha512"],
  "2b6570": ["ed25519", null],
  "2b6571": ["ed448", null],
};

/**
 * A name in a form that can be compared. A CA may write its name as one string type in its
 * certificate and another in its CRL, and case and spacing don't count (RFC 5280 section 7.1).
 * Called by: signedBy(), and itself for what a value contains.
 * @param der - one or more DER values.
 * @returns nested arrays, to compare as JSON.
 */
function comparable(der: Buffer): unknown[] {
  const values = new Reader(der);
  const out: unknown[] = [];
  while (values.more) {
    const value = values.next();
    const bytes = content(der, value);
    // 0x20 marks a value made of other values; 0x0c, 0x13 and 0x16 are UTF8, Printable and IA5 strings.
    if (value.tag & 0x20) out.push([value.tag, comparable(bytes)]);
    else if ([0x0c, 0x13, 0x16].includes(value.tag))
      out.push(
        bytes.toString("utf8").trim().replace(/\s+/g, " ").toLowerCase(),
      );
    else out.push([value.tag, bytes.toString("hex")]);
  }
  return out;
}

/**
 * The certificate's subject as DER, which X509Certificate offers only as text.
 * Called by: signedBy().
 */
function subjectOf(certificate: X509Certificate): Buffer {
  const der = certificate.raw;
  const body = new Reader(der).into(SEQUENCE).into(SEQUENCE);
  if (body.is(EXPLICIT_0)) body.next(); // version
  body.next(INTEGER);
  for (let skip = 0; skip < 3; skip++) body.next(SEQUENCE); // algorithm, issuer, validity
  return whole(der, body.next(SEQUENCE));
}

/**
 * Whether `ca` issued and signed the list. Undefined when the signature algorithm isn't one this
 * checks, which says nothing either way: the caller must check it by other means or refuse it.
 * Called by: readCrl() in utils/crl.ts, which falls back to the openssl command.
 * @param crl - from decodeCrl().
 * @param ca - the CA that should have issued it.
 */
export function signedBy(
  crl: DecodedCrl,
  ca: X509Certificate,
): boolean | undefined {
  // The OID comes from an unverified file, so it must not find anything on Object.prototype.
  const known = Object.hasOwn(ALGORITHMS, crl.algorithm)
    ? ALGORITHMS[crl.algorithm]
    : undefined;
  if (!known) return undefined;
  const [keyType, hash] = known;
  // The signature first, so that only names the CA wrote are looked into.
  return (
    ca.publicKey.asymmetricKeyType === keyType &&
    verify(hash, crl.tbs, ca.publicKey, crl.signature) &&
    JSON.stringify(comparable(crl.issuer)) ===
      JSON.stringify(comparable(subjectOf(ca)))
  );
}
