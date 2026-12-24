// Extra user CAs in the running test PKI's trust directory, for P15 and P16.
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PKI_OUT } from "../lib/drm.mjs";
import { issuerPki } from "../unit/issuer-pki.ts";
import { psql } from "./util.ts";

export const trust = join(PKI_OUT, "web");
const IDS = ["users-a", "users-b", "services"];

/** Renamed into place, as trust-sync does it. */
const put = (name: string, content: string) => {
  writeFileSync(join(trust, `.${name}.new`), content, { mode: 0o644 });
  renameSync(join(trust, `.${name}.new`), join(trust, name));
};

/**
 * Adds two user CAs and a services CA while the server runs. `restore` puts the directory back and
 * forgets the certificates they issued, since another run's CAs have the same ids.
 */
export async function addIssuers() {
  const work = mkdtempSync(join(tmpdir(), "rudrm-issuers-"));
  const pki = issuerPki(work);
  const saved = new Map(["generations.json", "ca-bundle.pem"].map((f) => [f, readFileSync(join(trust, f), "utf8")]));
  const base = JSON.parse(saved.get("generations.json")!).generations;
  const publish = (name: string) => put(name, readFileSync(pki.at(name), "utf8"));
  /** Makes the extra CAs listed exactly these. Each is issuing, unless written `id:state`. */
  const list = (...entries: string[]) => {
    const ids = entries.map((entry) => entry.split(":")[0]!);
    put("ca-bundle.pem", [...ids, "root"].map((id) => readFileSync(pki.at(`${id}.crt`), "utf8")).join("") + saved.get("ca-bundle.pem"));
    put("generations.json", JSON.stringify({ root: "root.crt", generations: [...base, ...ids.map((id, i) => ({ id, role: id === "services" ? "services" : "users",
      state: entries[i]!.split(":")[1] ?? "issuing", certificate: `${id}.crt`, crl: `${id}.crl` }))] }));
  };
  for (const id of IDS) {
    publish(`${id}.crt`);
    publish(`${id}.crl`);
  }
  list(...IDS);
  // The server picks up the list within a few seconds.
  await new Promise((r) => setTimeout(r, 3000));
  const restore = () => {
    psql(`delete from certs where issuer in (${IDS.map((id) => `'${id}'`).join(", ")})`);
    for (const [name, content] of saved) put(name, content);
    for (const id of IDS) for (const ext of ["crt", "crl"]) rmSync(join(trust, `${id}.${ext}`), { force: true });
    rmSync(work, { recursive: true, force: true });
  };
  return { pki, publish, list, restore };
}
