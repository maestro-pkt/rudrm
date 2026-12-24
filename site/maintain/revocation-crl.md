# OCSP and CRL

How the server learns that a certificate is revoked, and how to check it.

## How the server decides

The server reads each issuer's **CRL file** and rereads it whenever the file changes, checked at most every 2 seconds. A revoked person is
refused within seconds of the file changing, with no restart. Enrolling a certificate
always checks the file, so a revoked one can't be enrolled in that gap. The server does **not** query OCSP
per request. To revoke a person's certificate, disable them in the certificate portal (with the test PKI,
`testkit user revoke <email>`; see [Add and remove people](/configure/people)). The CA publishes a new
CRL, and `trust-sync` fetches it within about a minute.

The CAs that sign people in are listed in `generations.json` in the trust directory
(`CLASSICAL_PKI_DIR`), each with its certificate and CRL; the PQ CRL is
`pq/intermediate/intermediate.crl`. There can be several, and one CA's missing or expired CRL
refuses only its own certificates. A replacement list that is expired, unsigned or older than the
one in use isn't taken. Removing a CA from the list refuses its certificates within seconds.

## The test PKI's OCSP responder

The post-quantum hierarchy of the test PKI has an OCSP responder, so you can check a certificate by
hand. The browser-facing CAs publish CRLs only.

- `ocsp-pq` (`:8889`) is in `deploy/docker-compose.pki-local.yml`. That file is optional and belongs
  to the local test PKI (`local.env` selects it).
- Its port is not published by default. To publish it on `127.0.0.1`, start with
  `-f docker-compose.yml -f docker-compose.pki-local.yml -f docker-compose.pki-local.debug.yml`:

```sh
docker compose up -d ocsp-pq
```

## Check a person's certificate by hand

Read the list the server is using. For the test PKI, from `pki/`:

```sh
openssl crl -in out/web/issuers/users-g1-p384.crl -noout -text
openssl verify -crl_check -CAfile out/web/root.crt -untrusted out/web/issuers/users-g1-p384.crt \
  -CRLfile out/web/issuers/users-g1-p384.crl out/web/users/mallory.crt
# -> error 23 ... certificate revoked
```
