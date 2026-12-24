# OCSP and CRL

How the server learns that a certificate is revoked, and how to check it.

## How the server decides

The server reads each issuer's **CRL file** and rereads it whenever the file changes, checked at most every 2 seconds. A revoked person is
refused within seconds of the file changing, with no restart. Enrolling a certificate
always checks the file, so a revoked one can't be enrolled in that gap. The server does **not** query OCSP
per request. To revoke a person's certificate, use `.\pki\user-pki.ps1 remove <email>` (see
[Add and remove people](/configure/people)); that regenerates the CRL.

The CAs that sign people in are listed in `classical/generations.json` (the trust directory,
`CLASSICAL_PKI_DIR`), each with its certificate and CRL; the PQ CRL is
`pq/intermediate/intermediate.crl`. There can be several, and one CA's missing or expired CRL
refuses only its own certificates. A replacement list that is expired, unsigned or older than the
one in use isn't taken. Removing a CA from the list refuses its certificates within seconds.

## The test PKI's OCSP responders

Each hierarchy's intermediate has its own OCSP responder and CRL, because they are separate issuers.
One OCSP process can't answer for both. The responders exist so you can check a certificate by hand.

- `ocsp-classical` (`:8888`) and `ocsp-pq` (`:8889`) are in `deploy/docker-compose.pki-local.yml`. That file is
  optional and belongs to the local test PKI (`local.env` selects it). An enterprise PKI has no
  responders here and uses `crl-sync` to fetch its CRL instead
  ([Example: enterprise step-ca PKI](/install/example-enterprise-pki)).
- Their ports are not published by default. To publish them on `127.0.0.1` for the check below, start with
  `-f docker-compose.yml -f docker-compose.pki-local.yml -f docker-compose.pki-local.debug.yml`:

```sh
docker compose up -d ocsp-classical ocsp-pq
```

## Check by hand

This needs `openssl` on the host; any version works for OCSP on the classical hierarchy. On Windows,
use Git Bash's `openssl`. Run it from `pki/`:

```sh
openssl ocsp -CAfile out/classical/intermediate/intermediate.crt \
  -issuer out/classical/intermediate/intermediate.crt \
  -cert out/classical/users/mallory.crt -url http://127.0.0.1:8888 -noverify
# -> out/classical/users/mallory.crt: revoked
```
