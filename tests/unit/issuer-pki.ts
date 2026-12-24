// A throwaway trust directory made with openssl: a root, two user CAs and a services CA, each with
// its own CRL. Shared by the unit tests here and tests/api/p15-issuers.test.ts.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function issuerPki(dir: string) {
  const at = (name: string) => join(dir, name);
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const newKey = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-384", "-nodes"];
  writeFileSync(at("ext"), "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n");
  writeFileSync(at("leaf.ext"), "extendedKeyUsage=clientAuth\n");
  writeFileSync(at("conf"), "[ca]\ndefault_ca=c\n[c]\ndatabase=index\ncrlnumber=number\ndefault_md=sha384\nunique_subject=no\n");

  /** A self-signed root, or with `signer` a CA under it. */
  const ca = (name: string, cn: string, signer?: string) => {
    if (!signer) {
      openssl("req", "-x509", ...newKey, "-keyout", `${name}.key`, "-out", `${name}.crt`, "-days", "30",
        "-subj", `/CN=${cn}`, "-addext", "keyUsage=critical,keyCertSign,cRLSign");
      return;
    }
    openssl("req", "-new", ...newKey, "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", `/CN=${cn}`);
    openssl("x509", "-req", "-in", `${name}.csr`, "-CA", `${signer}.crt`, "-CAkey", `${signer}.key`,
      "-extfile", "ext", "-days", "20", "-out", `${name}.crt`);
  };
  const leaf = (name: string, cn: string, signer: string, serial: number) => {
    openssl("req", "-new", ...newKey, "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", `/CN=${cn}`);
    openssl("x509", "-req", "-in", `${name}.csr`, "-CA", `${signer}.crt`, "-CAkey", `${signer}.key`,
      "-extfile", "leaf.ext", "-set_serial", String(serial), "-days", "10", "-out", `${name}.crt`);
    return { cert: readFileSync(at(`${name}.crt`), "utf8"), key: readFileSync(at(`${name}.key`), "utf8") };
  };
  let number = 1;
  /** Writes <signer>.crl, listing these leaves; `expired` dates it in 2020. */
  const crl = (signer: string, revoked: string[] = [], expired = false) => {
    writeFileSync(at("index"), "");
    writeFileSync(at("number"), `${(++number).toString(16).padStart(2, "0")}\n`);
    for (const name of revoked) openssl("ca", "-config", "conf", "-revoke", `${name}.crt`, "-keyfile", `${signer}.key`, "-cert", `${signer}.crt`);
    openssl("ca", "-config", "conf", "-gencrl", "-keyfile", `${signer}.key`, "-cert", `${signer}.crt`, "-out", `${signer}.crl`,
      ...expired ? ["-crl_lastupdate", "20200101000000Z", "-crl_nextupdate", "20200102000000Z"] : ["-crldays", "5"]);
  };

  ca("root", "Test Root");
  for (const [name, cn] of [["users-a", "Users CA A"], ["users-b", "Users CA B"], ["services", "Services CA"]]) {
    ca(name!, cn!, "root");
    crl(name!);
  }
  return { at, ca, leaf, crl };
}
