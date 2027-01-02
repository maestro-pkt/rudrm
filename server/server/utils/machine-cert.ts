/**
 * @module utils/machine-cert
 * Company machine certificates (design: site/history/fleet-enrollment-design.md).
 * A machine that can show a certificate from the company's own CA (Intune, AD CS)
 * is enrolled without anyone approving it. The server is told which CA
 * certificates (*.crt, *.pem) and CRLs (*.crl) to trust in DEVICE_ENROLL_CA_DIR,
 * read on every call so a new CRL takes effect at once. Only the leaf's CRL is
 * checked (openssl -crl_check), so intermediates need an out-of-band revocation.
 * Called by utils/enrollment.ts; file reading is shared with utils/ek-cert.ts.
 */
import { execFile } from "node:child_process";
import { constants, verify, X509Certificate } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The outcome of checkMachineCert(): the machine's identity (its leaf's first DNS name), or why it
 * was refused. `badSignature`: the leaf's key didn't sign the request.
 */
export type MachineCertResult =
  | { ok: true; identity: string }
  | { ok: false; reason: string; badSignature?: true };

/**
 * A refusal with its reason.
 * Called by: checkMachineCert().
 */
const fail = (reason: string): MachineCertResult => ({
  ok: false,
  reason: `machine certificate: ${reason}`,
});

/**
 * DER bytes -> PEM (64-column base64), for handing a parsed cert to openssl.
 * Called by: checkMachineCert() here and checkEkChain() in utils/ek-cert.ts.
 */
export const toPem = (der: Buffer) =>
  `-----BEGIN CERTIFICATE-----\n${der
    .toString("base64")
    .match(/.{1,64}/g)!
    .join("\n")}\n-----END CERTIFICATE-----\n`;

/**
 * The leaf's first DNS name, lowercased; undefined if it has none we can use.
 * Called by: checkMachineCert(), once the chain has verified.
 * @param leaf - the parsed certificate.
 */
function identityOf(leaf: X509Certificate): string | undefined {
  // Node quotes SAN values that hold special characters; a quote means some entry
  // (an email or URI, say) could have smuggled in text that looks like "DNS:...".
  if (leaf.subjectAltName?.includes('"')) return undefined;
  const dns = leaf.subjectAltName
    ?.split(/,\s*/)
    .find((s) => s.startsWith("DNS:"))
    ?.slice(4)
    .toLowerCase();
  return dns &&
    dns.length <= 253 &&
    /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(dns)
    ? dns
    : undefined;
}

/**
 * TLS signature encodings: DER ECDSA (P-256/SHA-256, P-384/SHA-384) or RSA-PSS/SHA-256 with a
 * 32-byte salt.
 * Called by: checkMachineCert().
 * @param leaf - the certificate whose key claimed to sign.
 * @param signed - the bytes that were signed.
 * @param signature - the claimed signature.
 * @returns true/false for a recognized key type; undefined for an unrecognized one (caller refuses).
 */
function signatureVerifies(
  leaf: X509Certificate,
  signed: Buffer,
  signature: Buffer,
): boolean | undefined {
  const key = leaf.publicKey;
  try {
    if (key.asymmetricKeyType === "ec") {
      const curve = key.asymmetricKeyDetails?.namedCurve;
      const hash =
        curve === "prime256v1"
          ? "sha256"
          : curve === "secp384r1"
            ? "sha384"
            : undefined;
      return hash
        ? verify(hash, signed, { key, dsaEncoding: "der" }, signature)
        : undefined;
    }
    if (key.asymmetricKeyType === "rsa") {
      return verify(
        "sha256",
        signed,
        { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
        signature,
      );
    }
  } catch {
    return false;
  }
  return undefined;
}

/**
 * Concatenates every file in `dir` with one of `exts` (sorted), read fresh each call (async).
 * Called by: companyCertsConfigured() and checkMachineCert() here, and checkEkChain() in
 * utils/ek-cert.ts.
 * @param dir - directory to read.
 * @param exts - filename suffixes to include (e.g. [".crt", ".pem"]).
 */
export async function readAll(dir: string, exts: string[]): Promise<string> {
  const names = (await readdir(dir))
    .filter((n) => exts.some((e) => n.toLowerCase().endsWith(e)))
    .sort();
  return (
    await Promise.all(names.map((n) => readFile(join(dir, n), "utf8")))
  ).join("\n");
}

/**
 * Whether this server accepts company machine certificates at all (a CA is in DEVICE_ENROLL_CA_DIR).
 * Called by: handleEnroll() in utils/enrollment.ts, to word the reason a PC waits.
 */
export async function companyCertsConfigured(): Promise<boolean> {
  const dir = process.env.DEVICE_ENROLL_CA_DIR;
  return (
    !!dir &&
    (await readAll(dir, [".crt", ".pem"]).catch(() => "")).trim() !== ""
  );
}

/**
 * Verifies a company machine certificate (async: proof-of-key first, then
 * `openssl verify -crl_check` against the configured CAs/CRLs).
 * Called by: handleEnroll() in utils/enrollment.ts.
 * @param chainDer - DER certificates, leaf first (client-supplied).
 * @param signed - the bytes the leaf key must have signed (the enrollment request).
 * @param signature - the leaf key's signature over `signed`.
 * @returns the machine identity on success, or a refusal reason (never throws for a bad chain).
 */
export async function checkMachineCert(
  chainDer: Buffer[],
  signed: Buffer,
  signature: Buffer,
): Promise<MachineCertResult> {
  const dir = process.env.DEVICE_ENROLL_CA_DIR;
  let cas = "";
  let crls = "";
  if (dir) {
    try {
      [cas, crls] = await Promise.all([
        readAll(dir, [".crt", ".pem"]),
        readAll(dir, [".crl"]),
      ]);
    } catch {
      /* an unreadable folder is the same as an empty one */
    }
  }
  if (!cas.trim()) return fail("no company CA is configured on the server");
  if (!crls.trim())
    return fail("no CRL for the company CA is configured on the server");

  const [first] = chainDer;
  if (!first) return fail("could not be read");
  let leaf: X509Certificate;
  try {
    leaf = new X509Certificate(first);
    for (const c of chainDer.slice(1)) new X509Certificate(c);
  } catch {
    return fail("could not be read");
  }

  // The device proves it holds the certificate's key before anything is spawned.
  const sigOk = signatureVerifies(leaf, signed, signature);
  if (sigOk === undefined)
    return fail("key type is not supported (use ECDSA P-256/P-384 or RSA)");
  if (!sigOk)
    return {
      ok: false,
      reason: "machine certificate signature does not verify",
      badSignature: true,
    };

  const work = await mkdtemp(join(tmpdir(), "rudrm-mc-"));
  try {
    await Promise.all([
      writeFile(join(work, "leaf.pem"), toPem(first)),
      // openssl refuses an empty -untrusted file, so without intermediates the leaf stands
      // in.
      writeFile(
        join(work, "untrusted.pem"),
        chainDer.slice(1).map(toPem).join("") || toPem(first),
      ),
      writeFile(join(work, "cas.pem"), cas),
      writeFile(join(work, "crls.pem"), crls),
    ]);
    try {
      await run(
        "openssl",
        [
          // Without -no-CApath and -no-CAstore, openssl would also trust the system's own
          // CAs.
          "verify",
          "-crl_check",
          "-purpose",
          "sslclient",
          "-no-CApath",
          "-no-CAstore",
          "-CAfile",
          join(work, "cas.pem"),
          "-untrusted",
          join(work, "untrusted.pem"),
          "-CRLfile",
          join(work, "crls.pem"),
          join(work, "leaf.pem"),
        ],
        { timeout: 10_000 },
      );
    } catch (e) {
      const text = `${(e as { stderr?: string }).stderr ?? ""}${(e as { stdout?: string }).stdout ?? ""}`;
      const msg = /error \d+ at \d+ depth lookup: (.+)/.exec(text)?.[1]?.trim();
      return fail(
        msg === "unable to get local issuer certificate"
          ? "was not issued by a trusted company CA (unknown issuer)"
          : (msg ?? "could not be verified"),
      );
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }

  const identity = identityOf(leaf);
  return identity ? { ok: true, identity } : fail("has no usable DNS name");
}
