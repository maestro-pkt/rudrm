# OCSP and CRL

Each hierarchy's intermediate has its own OCSP responder identity and CRL. They're separate
because they're separate issuers; one OCSP process can't answer for both.
`deploy/docker-compose.yml` has `ocsp-classical` (`:8888`) and `ocsp-pq` (`:8889`) under the `pki`
compose profile. Their ports aren't published to the host by default; for the host-side check
below, add `-f docker-compose.yml -f docker-compose.debug.yml`, which publishes them on
127.0.0.1:

```sh
docker compose --profile pki up -d ocsp-classical ocsp-pq
```

Manual check without compose. It needs `openssl` on the host; any version works for OCSP on the
classical hierarchy. On Windows, use Git Bash's `openssl`:

```sh
openssl ocsp -CAfile out/classical/intermediate/intermediate.crt \
  -issuer out/classical/intermediate/intermediate.crt \
  -cert out/classical/users/mallory.crt -url http://127.0.0.1:8888 -noverify
# -> out/classical/users/mallory.crt: revoked
```

Note: the server itself does not query OCSP per request yet. `mtls.ts` only checks the CRL file
loaded at boot (see the root `CLAUDE.md`, "mTLS enforcement").
