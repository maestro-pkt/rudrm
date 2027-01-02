# Example: a company's step-ca for people, RUDRM's own PQ PKI

Most companies already run a CA and already issue certificates to their people. This example
keeps that: **people sign in with certificates from the company CA** (here
[step-ca](https://smallstep.com/docs/step-ca/), standing in for yours), while RUDRM keeps
running **its own post-quantum PKI** for the parts a classical CA cannot do: device
certificates, the license-signing key, the agent's service certificate.

The company CA runs in **its own Docker Compose project**. That is deliberate: the two stacks
share no network, volume or file system, so every place where RUDRM touches the CA has to be
a real integration point. They are listed below, and each one is exercised in the steps.

```mermaid
flowchart LR
  subgraph corp["Compose project example-corp-pki (the company)"]
    ca["step-ca<br/>:9000 API · :9001 CRL"]
    exp["export (admin tooling)"]
  end
  subgraph rudrm["Compose project drm-ent (RUDRM)"]
    sync["crl-sync"]
    srv["nuxt-mtls<br/>mTLS server"]
  end
  files[("pki/out-enterprise<br/>web/ (from the CA)<br/>pq/ (RUDRM's own)")]
  exp -- "step ca certificate / revoke" --> ca
  exp -- "bundle, intermediate, server cert, people" --> files
  ca -- "CRL over http (host port 9001)" --> sync
  sync -- "company.crl" --> files
  files -- "read-only /pki" --> srv
  user(["person's browser<br/>certificate from the CA"]) -- "mTLS, X25519MLKEM768" --> srv
```

## The integration points

| #   | RUDRM needs                          | The company CA provides it as                                       | Where RUDRM reads it                                                                                                                  |
| --- | ------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Which client certificates to trust   | Issuing CA and root, as one PEM bundle                              | `web/ca-bundle.pem`, the server's TLS `ca` list                                                                                       |
| 1b  | Which of them signs people in        | `generations.json`, written once by the export script               | `web/generations.json`                                                                                                                |
| 2   | Which hierarchy signed a certificate | The issuing CA's certificate                                        | `web/issuers/company.crt`. A certificate is "classical" when this certificate issued it (issuer name and key ID); names do not matter |
| 3   | The web server's own certificate     | Issued to the server name, with the SANs the browsers use           | `web/server/server.{crt,key}`                                                                                                         |
| 4   | Revocation                           | The CA's CRL, published on a URL                                    | `web/issuers/company.crl` as PEM, reread within 2 s of any change. `crl-sync` is what copies the URL to the file                      |
| 5   | A person to certificate mapping      | A certificate with `CN` = the person's email, `clientAuth`, in date | Enrolled in **Admin → People** (leaf certificate only); checked there against the issuing CA and the CRL                              |
| 6   | Nothing                              | OCSP                                                                | Not used. The server never queries a responder, and the test PKI's OCSP responders are not started here                               |

Everything else, `pq/`, comes from `make-pki.sh`. RUDRM holds no classical CA key.

## 1. Start the company CA

From `deploy/examples/enterprise-stepca/`:

```powershell
docker compose up -d ca
```

One start-up job runs the image's `step ca init` (CA "Example Corp", one `admin` JWK
provisioner, password `example-corp-dev-only`), then `ca-setup.sh` enables what a company CA
normally has and the image does not: a CRL on `:9001/1.0/crl`, regenerated on every revocation,
and client certificates that may live a year. The CA publishes `127.0.0.1:9000` (API) and
`127.0.0.1:9001` (CRL, plain HTTP) on your machine; nothing else leaves its project.

## 2. Build RUDRM's PQ PKI next to it

From `pki/` in Git Bash or Linux:

```sh
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd):/pki" -e HOME=/tmp \
  -e PKI_OUT_DIR=out-enterprise \
  -e "PKI_ORG=Example Corp" -e "PKI_CA_NAME=Example Corp" \
  -e PKI_USER_DOMAIN=example.com -e PKI_SERVER_NAME=drm.example.com \
  --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
```

This writes `pki/out-enterprise/pq/` and `ek-ca/`.

## 3. Take what RUDRM needs from the CA

The `export` service is what an administrator would do with the `step` CLI. It reaches the CA
at `https://ca:9000`, so run it from the CA's project:

```powershell
docker compose --profile tools run --rm export
```

`export-for-rudrm.sh` does, in order: write the bundle, the root and the issuing CA certificate (1, 2);
ask the CA for a certificate for `drm.example.com` (3); ask for four sample people,
`alice`, `bob`, `carol` and `mallory` at `example.com`, each as `.crt` (leaf only), `.key` and
`.p12` (password `drm-dev`) (5); revoke mallory at the CA with an admin token; fetch the CRL
(4). The result is `pki/out-enterprise/web/`, a trust directory like the one `trust-sync` keeps.

::: tip A real CA
With your own CA you do the same four things with its own tools: export the issuing CA and
root as a bundle, get a server certificate, point the CRL at a URL you can reach, and issue
people's certificates through your normal process. RUDRM does not care how.
:::

## 4. Trust, map the name, import a person

As in [Use a certificate](/install/pki-clients), with these paths. In an elevated
PowerShell, from the repository root:

```powershell
Add-Content -Path "$env:windir\System32\drivers\etc\hosts" -Value "127.0.0.1 drm.example.com"
# Skip this on a company machine: the root is already trusted there (Group Policy).
Import-Certificate -FilePath .\pki\out-enterprise\web\root.crt -CertStoreLocation Cert:\CurrentUser\Root
Import-PfxCertificate -FilePath .\pki\out-enterprise\web\users\alice.p12 `
  -CertStoreLocation Cert:\CurrentUser\My `
  -Password (ConvertTo-SecureString -String "drm-dev" -AsPlainText -Force)
```

## 5. Start RUDRM against it

From `deploy/`, with the extra compose file that adds `crl-sync`. `deploy/enterprise.env` is this setup's scenario file: it sets `PKI_DIR` and `CLASSICAL_TRUST_DIR` (the sync job mounts the CRL's directory writable; the server's mount stays read-only) and picks that compose file. The `-f` flags below do the same by hand.

```powershell
$env:PKI_DIR = "../pki/out-enterprise"
$env:CLASSICAL_TRUST_DIR = "../pki/out-enterprise/web"
$env:SERVER_TLS_DIR = "../pki/out-enterprise/web/server"
$env:PROXY_TLS_DIR = "../pki/out-enterprise/web/server"
# any free port
$env:PROXY_HOST_PORT = "443"
$f = "-p", "drm-ent", "-f", "docker-compose.yml", "-f", "examples/enterprise-stepca/docker-compose.rudrm.yml"
docker compose @f up -d --build nuxt-mtls crl-sync
docker compose @f run --rm migrate
docker compose @f exec -T -e PKI_USER_DOMAIN=example.com nuxt-mtls npm run db:seed
```

The seed registers the four sample people (matching their certificates by fingerprint) and
the sample device. People from a real CA are enrolled in **Admin → People** instead; the seed
is only for the sample set.

`crl-sync` fetches `http://host.docker.internal:9001/1.0/crl?pem` every 15 s
(`CRL_SYNC_SECONDS`) and replaces the file in one rename. If a fetch fails it logs and the
server keeps using the last CRL it read.

The fetch is plain HTTP, so `crl-sync` checks nothing itself. The server does. It accepts a
CRL only if `web/issuers/company.crt` signed it, its CRL number isn't lower
than the one in use (an old CRL put back), and `nextUpdate` hasn't passed. A CRL that fails
is ignored and the last good list kept; at first load the server refuses to start. When the
list in use passes its `nextUpdate`, sign-ins stop until a fresh CRL arrives, so
the CA must keep reissuing it (step-ca does, every `cacheDuration`). The dev PKI's CRLs last
30 days. Over a network you don't control, still serve the CRL over HTTPS.

## 6. Check it

Open `https://drm.example.com/api/session` and pick `alice@example.com`:

```json
{"signedIn":true,"email":"alice@example.com", ... "isAdmin":true}
```

Mallory's certificate is valid and in date, but revoked at the CA before RUDRM ever saw it:

```json
{ "signedIn": false, "reason": "client certificate revoked" }
```

The license signer is RUDRM's, not the company's. `GET /api/license/signer` returns a
certificate with `CN=Example Corp License Signer`, an ML-DSA-87 key, issued by
`Example Corp PQ Intermediate CA`.

## 7. Add a person from the company CA

An administrator asks the CA for the certificate the way they normally would. With the `step`
CLI:

```powershell
docker compose --profile tools run --rm --entrypoint sh export -c '
  step ca certificate dave@example.com /out/web/users/dave.crt /out/web/users/dave.key \
    --provisioner admin --provisioner-password-file /home/step/secrets/password \
    --ca-url https://ca:9000 --root /home/step/certs/root_ca.crt --not-after 8760h
  awk "/BEGIN CERTIFICATE/ { n++ } n == 1" /out/web/users/dave.crt > /tmp/leaf
  cat /tmp/leaf > /out/web/users/dave.crt'
```

`step ca certificate` writes the leaf followed by the CA chain; **Admin → People** takes
exactly one certificate, so keep the leaf (the `awk`). Then **Add person...** for
`dave@example.com` and upload `dave.crt`. The check there is RUDRM's own: issued by the
certificate from point 2, `CN` equals the email, `clientAuth`, in date, not on the CRL.

## 8. Revoke someone at the CA

Revoke in the company's own tooling; RUDRM is not told. With an admin token:

```powershell
docker compose --profile tools run --rm --entrypoint sh export -c '
  R="--ca-url https://ca:9000 --root /home/step/certs/root_ca.crt"
  S=$(step certificate inspect /out/web/users/bob.crt --format json | jq -r .serial_number)
  T=$(step ca token --revoke --provisioner admin --provisioner-password-file /home/step/secrets/password $R "$S" 2>/dev/null)
  step ca revoke --token "$T" --reason "left the company" $R "$S"'
```

The CA writes a new CRL at once (`generateOnRevoke`). `crl-sync` picks it up within its
interval, and the server rereads the file within 2 s. In the test run Bob's next request was
refused 11 s after the revoke, with a 15 s interval.

A revoked certificate stops every new request that uses it. It does not by itself revoke
licenses already issued to that person: for that, remove them in **Admin → People → Remove...**
as in [People and devices](/configure/people).

## Clean up

```powershell
# from deploy/; its data stays in DRM_DATA_DIR
docker compose @f down
# from deploy/examples/enterprise-stepca/
docker compose --profile tools down
# the step-ca example's state (its DRM_DATA_DIR)
Remove-Item -Recurse -Force .\data
Remove-Item -Recurse -Force .\pki\out-enterprise
```

## Limits of this example

- **step-ca's CRL support is marked experimental by its authors**, and the default CRL
  lifetime is 24 h (`cacheDuration`). Polling is a design choice here, not a requirement:
  anything that puts a PEM CRL at `web/issuers/company.crl` works (a
  scheduled task, a mounted share, your PKI's own publisher).
- **One issuing CA here.** `generations.json` can list several (AD CS for Windows, IdM for
  Linux); each needs its certificate, its CRL and an entry.
- **rudrm-agent selects the person's Windows certificate by the issuers in its configured CA
  bundle** (`agent/src/user_cert.rs`), so a company CA needs no rebuilt agent. Browsers, Tier D
  and the protected viewer do not use this path at all.
- **People's keys come out of the CA unencrypted** here (`step ca certificate` default, and
  `export` runs as root so that files are writable on the host). Fine for a demo, not for
  people's real keys: use the CA's enrollment flow, ideally with keys generated on the
  person's machine.
- The `.crt` files for people are leaf-only; `server.crt` keeps the chain the CA wrote, which
  is what a TLS server should send.
