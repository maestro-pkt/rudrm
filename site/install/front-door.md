# Single front door (passthrough proxy)

The app needs no reverse proxy: `server.mjs` does its own TLS, client certificates and hybrid
key exchange. The front door (in the default stack, no profile) adds one port for everything,
**without decrypting the app's traffic**:

```text
:443 ──┬─ logs.localhost ──── nginx does TLS ─> opensearch-dashboards:5601
(nginx) └─ anything else ─── TCP passthrough ──> nuxt-mtls:8445 (TLS, mTLS, X25519MLKEM768 there)
```

nginx picks the route from the host name the client sends in its TLS hello (SNI), which it can
read without decrypting. Chrome and Edge resolve `*.localhost` to 127.0.0.1, so dev needs no
hosts-file entries.

## Start it

```powershell
cd deploy
docker compose up -d                       # the front door is part of the default stack; add --profile opensearch for the admin route
# https://localhost/            the app (the certificate prompt appears here)
# https://logs.localhost/       OpenSearch Dashboards
```

**Options**: `PROXY_HOST_PORT` if 443 is taken; `PROXY_BIND=0.0.0.0` to serve other machines,
such as the test VMs (the default is 127.0.0.1). The app's own ports (8443 mTLS, 3000 dev) are
**not** published by the default stack — they stay on the compose network, reachable from the
host only with `docker-compose.debug.yml` added.

## Why passthrough, and not nginx doing the TLS

The server uses the whole client certificate, not only the person's name:

- the fingerprint, which licenses are bound to (`cnf.x5t#S256`) and which finds the person;
- the serial number, checked against the CRL on every request;
- whether our CA issued it.

If nginx did the TLS, it would have to pass the certificate on in a header. Nuxt would then have
to trust that header, and any way past nginx would let a caller be anyone. nginx would also need
OpenSSL 3.5 or later for `X25519MLKEM768`, the only key exchange the server accepts. Passthrough
avoids all of that: nginx never sees a certificate or any content.

## The client's address: PROXY protocol

Behind a passthrough proxy, every connection comes from the proxy. That matters for the rate
limits on requests without a client certificate (device attestation, threat model T-16), which
count per address: everyone would share one limit. So nginx starts each connection with a
one-line [PROXY protocol](https://www.haproxy.org/download/2.9/doc/proxy-protocol.txt) header
naming the client, sent to a **second listener**, `PROXY_PROTOCOL_PORT` (8445 in compose).

- The server's own port (8443, on the compose network only) never accepts the header.
- The second port accepts connections only from `PROXY_PROTOCOL_TRUSTED` (here the host name
  `proxy`). Anyone else is cut off, and so is a missing or malformed header.
- The header only sets the address used for rate limits on requests without a certificate.
  It can't change who someone is: that still comes from the certificate, checked by Node.
- Don't publish the second port.

## Admin tools

`logs.localhost` works only while the front door is bound to 127.0.0.1. With any other `PROXY_BIND`
nginx sends that name to the app instead, because Dashboards has only a password login and OpenSearch
ships with demo users. From another machine, use an SSH tunnel to `127.0.0.1:5601` on the server.

The admin route does end TLS at nginx, with `admin.crt` and `admin.key` from `PROXY_TLS_DIR`, a
certificate for `logs.rudrm.internal` (or `logs.localhost`). The internal name needs an entry in
your hosts file or DNS. Dashboards keeps its own login.

## Renewing certificates

`deploy/renew-certs.sh`, run weekly from cron on the RUDRM host, renews the app's and the admin
tools' certificates with `pki cert renew` from the PKI's repository (`PKI_REPO`), reloads nginx,
and reissues the [key-server link](/install/key-backends) when it is due. The app takes a new
`server.crt` by itself.

```
0 3 * * 1  /srv/rudrm/deploy/renew-certs.sh
```

Windows' `curl` also checks revocation online and fails on the test CA with "revocation status is
unknown"; add `--ssl-no-revoke`. Browsers don't have this problem.

## Production

- Use your own host names: one for the app (it must be in the server certificate) and one per
  admin tool.
- Give the admin routes real certificates (`deploy/proxy/nginx.conf.template`, `ssl_certificate`) and put SSO in front
  of them (OpenSearch supports OIDC/SAML), or keep them off the public listener.
- Set `PROXY_PROTOCOL_TRUSTED` to the proxy's fixed address(es). With a cloud load balancer, use
  its TCP/TLS passthrough mode with PROXY protocol v1. Version 2 (binary) isn't parsed yet.
- Several Nuxt instances behind the proxy work for TLS, but revocation pushes and attestation
  nonces live in one process's memory. That needs a shared broker (e.g. Redis) first.

Tests: `p9-proxy.test.ts` (P9-56, P9-57). The whole API suite also runs through the proxy:
`DRM_MANAGED=1 DRM_SERVER=https://localhost:443 npm test` from `tests/`.

---
