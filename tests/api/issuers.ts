/**
 * @module tests/api/issuers
 * Extra user CAs in the running test PKI's trust directory, for P15, P16 and
 * both P18 suites.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PKI_OUT } from "../lib/drm.mjs";
import { issuerPki } from "../unit/issuer-pki.ts";
import { psql } from "./util.ts";

/**
 * The trust directory the server reads (utils/trust.ts).
 * Used by: this file and p15-issuers.test.ts.
 */
export const trust = join(PKI_OUT, "web");
/** Ids of the extra CAs, as issuerPki() names their files. */
const IDS = ["users-a", "users-b", "services"];

/**
 * Writes a file of the trust directory. It is renamed into place, as trust-sync does it, so the
 * server never reads half a file.
 * Called by: publish(), list() and restore().
 *
 * @param name - file name in the directory.
 * @param content - its whole new content.
 */
const put = (name: string, content: string) => {
  writeFileSync(join(trust, `.${name}.new`), content, { mode: 0o644 });
  renameSync(join(trust, `.${name}.new`), join(trust, name));
};

/**
 * Adds two user CAs and a services CA while the server runs. `restore` puts the directory back and
 * forgets the certificates they issued, since another run's CAs have the same ids.
 * Called by: beforeAll in the P15, P16, P18 demo and P18 rekey tests.
 *
 * @returns `pki`, which issues certificates and CRLs; `publish`, which copies one of its files into
 *   the trust directory; `list`; and `restore`, for afterAll.
 */
export async function addIssuers() {
  const work = mkdtempSync(join(tmpdir(), "rudrm-issuers-"));
  const pki = issuerPki(work);
  const saved = new Map(
    ["generations.json", "ca-bundle.pem"].map((f) => [
      f,
      readFileSync(join(trust, f), "utf8"),
    ]),
  );
  // The test PKI's own entries stay, so the sample people keep working.
  const base = JSON.parse(saved.get("generations.json")!).generations;
  /** Copies a file that openssl made into the trust directory. */
  const publish = (name: string) =>
    put(name, readFileSync(pki.at(name), "utf8"));
  /** Makes the extra CAs listed exactly these. Each is issuing, unless written `id:state`. */
  const list = (...entries: string[]) => {
    const ids = entries.map((entry) => entry.split(":")[0]!);
    put(
      "ca-bundle.pem",
      [...ids, "root"]
        .map((id) => readFileSync(pki.at(`${id}.crt`), "utf8"))
        .join("") + saved.get("ca-bundle.pem"),
    );
    put(
      "generations.json",
      JSON.stringify({
        root: "root.crt",
        generations: [
          ...base,
          ...ids.map((id, i) => ({
            id,
            role: id === "services" ? "services" : "users",
            state: entries[i]!.split(":")[1] ?? "issuing",
            certificate: `${id}.crt`,
            crl: `${id}.crl`,
          })),
        ],
      }),
    );
  };
  for (const id of IDS) {
    publish(`${id}.crt`);
    publish(`${id}.crl`);
  }
  list(...IDS);
  // The server picks up the list within a few seconds.
  await new Promise((r) => setTimeout(r, 3000));
  /** See addIssuers(). */
  const restore = () => {
    psql(
      `delete from certs where issuer in (${IDS.map((id) => `'${id}'`).join(", ")})`,
    );
    for (const [name, content] of saved) put(name, content);
    for (const id of IDS)
      for (const ext of ["crt", "crl"])
        rmSync(join(trust, `${id}.${ext}`), { force: true });
    rmSync(work, { recursive: true, force: true });
  };
  return { pki, publish, list, restore };
}
