/**
 * @module tests/unit/trust.test
 * The set of issuers the server trusts (utils/trust.ts), read from a trust directory.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { X509Certificate } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  issuerOf,
  issuers,
  revocationOf,
} from "../../server/server/utils/trust.ts";
import { issuerPki } from "./issuer-pki.ts";

const dir = mkdtempSync(join(tmpdir(), "rudrm-trust-"));
let pki: ReturnType<typeof issuerPki>;
/**
 * An issuer as generations.json lists it.
 * Called by: the "trusted issuers" tests and this module, as it loads.
 */
const entry = (id: string, role: string, state = "issuing") => ({
  id,
  role,
  state,
  certificate: `${id}.crt`,
  crl: `${id}.crl`,
});
/** Every CA that issuerPki() makes. */
const ALL = [
  entry("users-a", "users"),
  entry("users-b", "users"),
  entry("services", "services"),
];
/**
 * Writes generations.json.
 * Called by: beforeEach and the "trusted issuers" tests.
 */
const list = (...generations: object[]) =>
  writeFileSync(
    pki.at("generations.json"),
    JSON.stringify({ root: "root.crt", generations }),
  );
/**
 * Reads the directory now, past the cache.
 * Called by: state() and the "trusted issuers" tests.
 */
const load = () => issuers(dir, true);
/**
 * A new certificate from `signer`.
 * Called by: the "trusted issuers" tests.
 */
const person = (name: string, signer: string, serial: number) =>
  new X509Certificate(pki.leaf(name, `${name}@x.test`, signer, serial).cert);
/**
 * What revocationOf() says of the certificate, or a falsy value when no trusted CA issued it.
 * Called by: the "trusted issuers" tests.
 */
const state = (cert: X509Certificate) => {
  const issuer = issuerOf(cert, load());
  return issuer && revocationOf(issuer, cert.serialNumber, true);
};

beforeAll(() => {
  pki = issuerPki(dir);
});
beforeEach(() => list(...ALL));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("trusted issuers", () => {
  it("finds which CA signed a certificate, and its role", () => {
    expect(issuerOf(person("ann", "users-a", 100), load())).toMatchObject({
      id: "users-a",
      role: "users",
    });
    expect(issuerOf(person("ben", "users-b", 100), load())).toMatchObject({
      id: "users-b",
      role: "users",
    });
    expect(issuerOf(person("svc", "services", 100), load())).toMatchObject({
      id: "services",
      role: "services",
    });
  });

  it("knows no issuer for a CA that isn't listed, nor for one with a listed CA's name", () => {
    pki.ca("stray", "Users CA A", "root");
    expect(issuerOf(person("eve", "stray", 100), load())).toBeUndefined();
  });

  it("drops a removed or retired issuer at once", () => {
    const cert = person("ben2", "users-b", 101);
    expect(issuerOf(cert, load())?.id).toBe("users-b");
    list(entry("users-a", "users"), entry("users-b", "users", "retired"));
    expect(issuerOf(cert, load())).toBeUndefined();
    list(entry("users-a", "users"));
    expect(issuerOf(cert, load())).toBeUndefined();
  });

  it("drops an issuer whose files were deleted with its entry, as trust-sync retires one", () => {
    pki.ca("users-gone", "Users CA Gone", "root");
    pki.crl("users-gone");
    list(...ALL, entry("users-gone", "users"));
    const cert = person("old", "users-gone", 400);
    expect(issuerOf(cert, load())?.id).toBe("users-gone");
    list(...ALL);
    rmSync(pki.at("users-gone.crt"));
    rmSync(pki.at("users-gone.crl"));
    expect(issuerOf(cert, load())).toBeUndefined();
  });

  it("keeps the last good list while the file is unreadable, and has none without one", () => {
    const cert = person("ann2", "users-a", 102);
    load();
    writeFileSync(pki.at("generations.json"), '{"generations":[');
    expect(issuerOf(cert, load())?.id).toBe("users-a");
    const empty = mkdtempSync(join(tmpdir(), "rudrm-trust-none-"));
    expect(() => issuers(empty, true)).toThrow();
    rmSync(empty, { recursive: true });
  });

  it("revokes by each issuer's own CRL, though the serials match", () => {
    const a = person("cat", "users-a", 200);
    const b = person("dan", "users-b", 200);
    pki.crl("users-a", ["cat"]);
    pki.crl("users-b");
    expect(state(a)).toBe("revoked");
    expect(state(b)).toBe("good");
  });

  it("refuses only the issuer whose CRL has expired", () => {
    // A directory of its own: a list already loaded would be kept until it ran out.
    const other = mkdtempSync(join(tmpdir(), "rudrm-trust-old-"));
    const old = issuerPki(other);
    writeFileSync(
      old.at("generations.json"),
      JSON.stringify({ generations: ALL }),
    );
    old.crl("users-a", [], true);
    /** state(), for a new certificate in the other directory. */
    const stateIn = (name: string, signer: string) => {
      const cert = new X509Certificate(
        old.leaf(name, `${name}@x.test`, signer, 300).cert,
      );
      return revocationOf(
        issuerOf(cert, issuers(other, true))!,
        cert.serialNumber,
        true,
      );
    };
    expect(stateIn("fay", "users-a")).toBe("unavailable");
    expect(stateIn("gus", "users-b")).toBe("good");
    old.crl("users-a");
    expect(stateIn("hal", "users-a")).toBe("good");
    // An expired list put over a good one doesn't displace it.
    old.crl("users-a", [], true);
    expect(stateIn("ida", "users-a")).toBe("good");
    rmSync(other, { recursive: true });
  });
});
