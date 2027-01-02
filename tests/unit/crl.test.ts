/**
 * @module tests/unit/crl.test
 * Reading a CA's revocation list (utils/crl-parse.ts) and when one is accepted (utils/crl.ts).
 * openssl makes the CAs and the ordinary lists. Lists that openssl won't make are encoded here and
 * signed with the CA's key, so that only the fault under test can be the reason they are refused.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { execFileSync } from "node:child_process";
import {
  createPrivateKey,
  randomBytes,
  sign,
  X509Certificate,
} from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodeCrl, signedBy } from "../../server/server/utils/crl-parse.ts";
import {
  currentRevokedSerials,
  isRevoked,
} from "../../server/server/utils/crl.ts";

const dir = mkdtempSync(join(tmpdir(), "rudrm-crl-"));
/**
 * A path in the test's directory.
 * Called by: the helpers here.
 */
const at = (name: string) => join(dir, name);
/**
 * Runs openssl in that directory; returns its stdout.
 * Called by: ca(), opensslList() and the "reading a list" tests.
 */
const openssl = (...args: string[]) =>
  execFileSync("openssl", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: "pipe",
    maxBuffer: 1 << 28,
  });
/** Numbers the lists that save() writes. */
let files = 0;
/**
 * Writes a list under a name not used before, because crl.ts caches by path.
 * Called by: accept() and the "which list is in use" tests.
 */
const save = (list: Buffer | string) => {
  const path = at(`list-${++files}.crl`);
  writeFileSync(path, list);
  return path;
};
/**
 * Whether crl.ts takes this list as `ca`'s: returns the revoked serials, or throws.
 * Called by: the tests in every block here.
 */
const accept = (list: Buffer | string, ca = "ca") =>
  currentRevokedSerials(save(list), at(`${ca}.crt`));

/** Key arguments: ECDSA P-384. */
const EC = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-384"];
/**
 * A self-signed CA: <name>.crt and <name>.key.
 * Called by: beforeAll and the "who signed it" tests.
 */
const ca = (name: string, cn: string, key = EC, ...more: string[]) =>
  openssl(
    "req",
    "-x509",
    ...key,
    "-nodes",
    "-keyout",
    `${name}.key`,
    "-out",
    `${name}.crt`,
    "-days",
    "5",
    "-subj",
    `/CN=${cn}`,
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
    ...more,
  );
/**
 * A list from `openssl ca`, with these serials (hex, whole bytes) revoked.
 * Called by: the tests in every block here.
 *
 * @param options - more arguments for `openssl ca`.
 */
const opensslList = (
  name: string,
  serials: string[],
  { reason = "", number = "10", options = [] as string[] } = {},
) => {
  writeFileSync(
    at("index"),
    serials
      .map(
        (s, i) =>
          `R\t401231000000Z\t260101000000Z${reason && `,${reason}`}\t${s}\tunknown\t/CN=p${i}\n`,
      )
      .join(""),
  );
  writeFileSync(at("number"), `${number}\n`);
  openssl(
    "ca",
    "-config",
    "conf",
    "-gencrl",
    "-keyfile",
    `${name}.key`,
    "-cert",
    `${name}.crt`,
    "-out",
    "out.crl",
    "-crldays",
    "2",
    ...options,
  );
  return readFileSync(at("out.crl"), "utf8");
};

// A small DER encoder, for lists that openssl won't make.
/**
 * One DER element: tag, length (long form from 128 bytes), contents.
 * Called by: utc(), generalized(), entry(), numberExtension(), nameOf() and other tests here.
 */
const der = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  if (body.length < 128)
    return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const hex = body.length.toString(16);
  const length = Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex");
  return Buffer.concat([
    Buffer.from([tag, 0x80 | length.length]),
    length,
    body,
  ]);
};
/** Bytes from hex. */
const hex = (s: string) => Buffer.from(s, "hex");
/** A UTCTime (YYMMDDHHMMSSZ). */
const utc = (s: string) => der(0x17, Buffer.from(s));
/** A GeneralizedTime (YYYYMMDDHHMMSSZ). */
const generalized = (s: string) => der(0x18, Buffer.from(s));
/** A revokedCertificates entry: serial and date. */
const entry = (serial: string) =>
  der(0x30, der(0x02, hex(serial)), utc("260101000000Z"));
/**
 * The AlgorithmIdentifier of the signatures that make() makes, and below another, for a mismatch.
 */
const ECDSA_SHA384 = der(0x30, der(0x06, hex("2a8648ce3d040303")));
const ECDSA_SHA256 = der(0x30, der(0x06, hex("2a8648ce3d040302")));
/** The cRLNumber extension. */
const numberExtension = (n: string) =>
  der(0x30, der(0x06, hex("551d14")), der(0x04, der(0x02, hex(n))));
/**
 * A Name that is one CN, in the string type `tag`: the same text may be encoded in several ways.
 */
const nameOf = (tag: number, cn: string) =>
  der(
    0x30,
    der(0x31, der(0x30, der(0x06, hex("550403")), der(tag, Buffer.from(cn)))),
  );

/** A list's fields, each already encoded, for make(). */
type Parts = {
  version: Buffer;
  inner: Buffer;
  outer: Buffer;
  issuer: Buffer;
  thisUpdate: Buffer;
  nextUpdate: Buffer;
  revoked: Buffer;
  extensions: Buffer;
  after: Buffer;
};
/** Leaves a field out of make()'s list. */
const none = Buffer.alloc(0);
/**
 * A list signed by the test CA, valid except for `change`.
 * Called by: the "reading a list" tests, the "malformed lists" tests, the "who signed it" tests and
 * the "which list is in use" tests.
 */
function make(change: Partial<Parts> = {}): Buffer {
  const p: Parts = {
    version: der(0x02, hex("01")),
    inner: ECDSA_SHA384,
    outer: ECDSA_SHA384,
    issuer: nameOf(0x0c, "Test CA"),
    thisUpdate: utc("260101000000Z"),
    nextUpdate: utc("491231235959Z"),
    revoked: der(0x30, entry("05")),
    extensions: der(0xa0, der(0x30, numberExtension("10"))),
    after: none,
    ...change,
  };
  const tbs = der(
    0x30,
    p.version,
    p.inner,
    p.issuer,
    p.thisUpdate,
    p.nextUpdate,
    p.revoked,
    p.extensions,
    p.after,
  );
  const signature = sign(
    "sha384",
    tbs,
    createPrivateKey(readFileSync(at("ca.key"))),
  );
  return der(0x30, tbs, p.outer, der(0x03, hex("00"), signature));
}

beforeAll(() => {
  writeFileSync(
    at("conf"),
    "[ca]\ndefault_ca=c\n[c]\ndatabase=index\ncrlnumber=number\ndefault_md=sha384\nunique_subject=no\n",
  );
  ca("ca", "Test CA");
  ca("forger", "Test CA"); // the same name, another key
  ca("other", "Other CA");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("big lists", () => {
  // `openssl crl -text` prints 1 MiB, Node's default limit, at 5,200 of these.
  it("reads 50,000 entries with reasons, and finds every one", () => {
    const serials = Array.from({ length: 50_000 }, () =>
      `4${randomBytes(16).toString("hex").slice(1)}`.toUpperCase(),
    );
    const revoked = accept(
      opensslList("ca", serials, { reason: "keyCompromise" }),
    );
    expect(revoked.size).toBe(serials.length);
    expect(serials.every((s) => isRevoked(s, revoked))).toBe(true);
    expect(isRevoked("4FFF", revoked)).toBe(false);
  });
});

describe("reading a list", () => {
  it("agrees with openssl, from PEM and from DER", () => {
    const serials = [
      "01",
      "7F",
      "80",
      "0100",
      "00FF",
      "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
      "0A0B0C",
    ];
    const pem = opensslList("ca", serials, {
      number: "0123456789ABCDEF0123456789ABCDEF01",
    });
    writeFileSync(at("in.crl"), pem);
    const text = openssl("crl", "-in", "in.crl", "-noout", "-text");
    const expected = [...text.matchAll(/Serial Number: (\w+)/g)]
      .map((m) => m[1])
      .sort();
    expect(expected.length).toBe(serials.length);
    openssl("crl", "-in", "in.crl", "-outform", "DER", "-out", "in.der");
    for (const list of [
      Buffer.from(pem),
      Buffer.from(pem.replaceAll("\n", "\r\n")),
      Buffer.from(`${text}\n${pem}`),
      readFileSync(at("in.der")),
    ]) {
      const crl = decodeCrl(list);
      expect([...crl.serials].sort()).toEqual(expected);
      expect(crl.crlNumber).toBe(0x0123456789abcdef0123456789abcdef01n);
      const next = openssl("crl", "-in", "in.crl", "-noout", "-nextupdate")
        .trim()
        .replace("nextUpdate=", "");
      expect(crl.nextUpdate).toBe(Date.parse(next));
    }
  });

  it.each([
    "0",
    "1",
    "127",
    "128",
    "255",
    "256",
    "0x0a0b0c",
    "0x8000000000000000000000000000000000000001",
    "-1",
    "-128",
    "-129",
    "-256",
  ])("writes serial %s as node:crypto writes a certificate's", (serial) => {
    openssl(
      "req",
      "-x509",
      "-key",
      "ca.key",
      "-subj",
      "/CN=leaf",
      "-days",
      "1",
      "-set_serial",
      serial,
      "-out",
      "leaf.crt",
    );
    const cert = new X509Certificate(readFileSync(at("leaf.crt")));
    // The serial's own bytes, from the certificate: SEQUENCE, SEQUENCE, [0] version, INTEGER.
    const raw = cert.raw;
    const start = raw.indexOf(hex("a003020102")) + 5;
    const bytes = raw
      .subarray(start + 2, start + 2 + raw[start + 1]!)
      .toString("hex");
    expect([
      ...decodeCrl(make({ revoked: der(0x30, entry(bytes)) })).serials,
    ]).toEqual([cert.serialNumber]);
  });

  it("reads a list with nothing revoked, both ways of writing one", () => {
    expect(accept(opensslList("ca", [])).size).toBe(0);
    expect(accept(make({ revoked: none })).size).toBe(0);
    expect(accept(make({ revoked: der(0x30) })).size).toBe(0);
  });

  it("reads dates of both kinds", () => {
    expect(
      decodeCrl(make({ nextUpdate: utc("491231235959Z") })).nextUpdate,
    ).toBe(Date.UTC(2049, 11, 31, 23, 59, 59));
    expect(
      decodeCrl(make({ nextUpdate: utc("500101000000Z") })).nextUpdate,
    ).toBe(Date.UTC(1950, 0, 1));
    expect(
      decodeCrl(make({ nextUpdate: generalized("20500101000000Z") }))
        .nextUpdate,
    ).toBe(Date.UTC(2050, 0, 1));
  });
});

describe("malformed lists", () => {
  it("accepts the list that these are made from", () => {
    expect([...accept(make())]).toEqual(["05"]);
  });

  it("refuses a list cut short at any byte", () => {
    const list = make({ revoked: der(0x30, entry("05"), entry("06")) });
    const read = Array.from(list.keys()).filter((n) => {
      try {
        decodeCrl(list.subarray(0, n));
        return true;
      } catch {
        return false;
      }
    });
    expect(read).toEqual([]);
  });

  it("refuses a list with any one byte changed", () => {
    const list = make({ revoked: der(0x30, entry("05"), entry("06")) });
    const issuer = new X509Certificate(readFileSync(at("ca.crt")));
    const accepted = Array.from(list.keys()).filter((n) => {
      const changed = Buffer.from(list);
      changed[n]! ^= 0x01;
      try {
        return signedBy(decodeCrl(changed), issuer) !== false;
      } catch {
        return false;
      }
    });
    expect(accepted).toEqual([]);
  });

  // Each is signed by the CA, so a wrong signature isn't what refuses it.
  const faults: [string, () => Buffer | string][] = [
    ["data after the list", () => Buffer.concat([make(), hex("00")])],
    ["data after the extensions", () => make({ after: der(0x05) })],
    [
      "an entry that runs past the list of entries",
      () => make({ revoked: der(0x30, entry("05"), hex("3014020106")) }),
    ],
    [
      "an entry that isn't a sequence",
      () =>
        make({
          revoked: der(0x30, entry("05"), der(0x31, der(0x02, hex("06")))),
        }),
    ],
    [
      "an entry without a serial",
      () => make({ revoked: der(0x30, der(0x30, utc("260101000000Z"))) }),
    ],
    [
      "an entry without a date",
      () => make({ revoked: der(0x30, der(0x30, der(0x02, hex("06")))) }),
    ],
    [
      "extra data in an entry",
      () =>
        make({
          revoked: der(
            0x30,
            der(
              0x30,
              der(0x02, hex("06")),
              utc("260101000000Z"),
              der(0x30),
              der(0x30),
            ),
          ),
        }),
    ],
    ["an empty serial", () => make({ revoked: der(0x30, entry("")) })],
    ["a padded serial", () => make({ revoked: der(0x30, entry("0005")) })],
    [
      "an indefinite length",
      () =>
        make({
          revoked: Buffer.concat([hex("3080"), entry("05"), hex("0000")]),
        }),
    ],
    [
      "a length written the long way",
      () => make({ revoked: Buffer.concat([hex("308114"), entry("05")]) }),
    ],
    ["a length of five bytes", () => make({ revoked: hex("30850000000001") })],
    [
      "a date that doesn't exist",
      () => make({ nextUpdate: utc("490231000000Z") }),
    ],
    [
      "a date without a time zone",
      () => make({ nextUpdate: utc("491231235959") }),
    ],
    ["an unknown version", () => make({ version: der(0x02, hex("02")) })],
    ["two signature algorithms", () => make({ inner: ECDSA_SHA256 })],
    [
      "two CRL numbers",
      () =>
        make({
          extensions: der(
            0xa0,
            der(0x30, numberExtension("10"), numberExtension("11")),
          ),
        }),
    ],
    [
      "a negative CRL number",
      () => make({ extensions: der(0xa0, der(0x30, numberExtension("ff"))) }),
    ],
    ["an empty file", () => ""],
    ["a file that isn't a list", () => "not a list\n"],
    [
      "PEM without its end",
      () => opensslList("ca", ["05"]).replace(/-----END[^]*/, ""),
    ],
    [
      "PEM with a stray character",
      () => opensslList("ca", ["05"]).replace("\nM", "\n*M"),
    ],
    ["a certificate", () => readFileSync(at("ca.crt"))],
  ];
  it.each(faults)("refuses %s", (_, list) => {
    expect(() => accept(list())).toThrow(/malformed CRL/);
  });
});

describe("who signed it", () => {
  it("refuses another key under the CA's name, and another CA", () => {
    const list = opensslList("ca", ["05"]);
    expect(accept(list).size).toBe(1);
    expect(() => accept(opensslList("forger", []))).toThrow(/is not signed by/);
    expect(() => accept(list, "other")).toThrow(/is not signed by/);
  });

  it("refuses the CA's key under another name", () => {
    expect(() => accept(make({ issuer: nameOf(0x0c, "Other CA") }))).toThrow(
      /is not signed by/,
    );
    expect(() => accept(make({ issuer: der(0x30) }))).toThrow(
      /is not signed by/,
    );
  });

  it("takes the CA's name in another string type, case or spacing", () => {
    expect(accept(make({ issuer: nameOf(0x13, "Test CA") })).size).toBe(1);
    expect(accept(make({ issuer: nameOf(0x0c, " test  ca") })).size).toBe(1);
  });

  const PSS = ["-sigopt", "rsa_padding_mode:pss"];
  // openssl checks the last: signedBy doesn't know the algorithm.
  it.each([
    [
      "P-256",
      ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256"],
      [],
      true,
    ],
    ["RSA", ["-newkey", "rsa:2048"], [], true],
    ["RSA-PSS", ["-newkey", "rsa:2048"], PSS, undefined],
  ] as [string, string[], string[], true | undefined][])(
    "checks a list signed with %s",
    (name, key, options, native) => {
      ca(`${name}-a`, "Same Name", key);
      ca(`${name}-b`, "Same Name", key);
      const list = opensslList(`${name}-a`, ["05"], { options });
      expect(
        signedBy(
          decodeCrl(Buffer.from(list)),
          new X509Certificate(readFileSync(at(`${name}-a.crt`))),
        ),
      ).toBe(native);
      expect(accept(list, `${name}-a`).size).toBe(1);
      expect(() => accept(list, `${name}-b`)).toThrow(/is not signed by/);
      expect(() => accept(list, "ca")).toThrow(/is not signed by/);
    },
  );
});

describe("which list is in use", () => {
  it("refuses a list that has expired, never expires or has no number", () => {
    expect(() => accept(make({ nextUpdate: utc("200102000000Z") }))).toThrow(
      /past its nextUpdate/,
    );
    expect(() => accept(make({ nextUpdate: none }))).toThrow(
      /past its nextUpdate/,
    );
    expect(() => accept(make({ extensions: none }))).toThrow(/no CRL number/);
  });

  it("needs none of that, nor a signature, without an issuer (the PQ list)", () => {
    expect(
      currentRevokedSerials(
        save(make({ version: none, nextUpdate: none, extensions: none })),
      ).size,
    ).toBe(1);
  });

  it("keeps the last good list when a forged, older, expired or damaged one replaces it", () => {
    const path = save(opensslList("ca", ["05"], { number: "10" }));
    /** The serials in use now, past the cache. */
    const now = () => [
      ...currentRevokedSerials(path, at("ca.crt"), Date.now(), true),
    ];
    expect(now()).toEqual(["05"]);
    const bad = [
      opensslList("forger", [], { number: "20" }),
      opensslList("ca", [], { number: "05" }),
      make({ revoked: none, nextUpdate: utc("200102000000Z") }),
      make().subarray(0, 100),
      "",
    ];
    for (const list of bad) {
      writeFileSync(path, list);
      expect(now()).toEqual(["05"]);
    }
    writeFileSync(path, opensslList("ca", ["05", "06"], { number: "11" }));
    expect(now().sort()).toEqual(["05", "06"]);
    // Once the list in use has run out, nothing stands in for it.
    writeFileSync(path, "");
    expect(() =>
      currentRevokedSerials(
        path,
        at("ca.crt"),
        Date.now() + 3 * 86_400_000,
        true,
      ),
    ).toThrow();
  });
});
