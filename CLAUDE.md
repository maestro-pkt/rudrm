# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Status: early scaffolding

`plan.md` is the design/build plan for **RUDRM**, a post-quantum-cryptography DRM system for
text and images. It was written on a different machine, targeting workspace path
`/home/me/dev/drm`; this repo is where it's actually being implemented, so paths in `plan.md`
that assume that location don't apply here.

So far: the data layer, local dev stack, and milestones 1-6 (test PKI + Nuxt mTLS skeleton,
content pipeline, licenses + leases, Tier D viewer, sharing + audit, Tier E device attestation)
exist (see "mTLS enforcement", "Content pipeline", "Licenses + leases", "Tier D viewer", "Sharing
&amp; audit", and "Tier E device attestation" below). Milestone 6's browser extension has run
in real Edge since 2026-12-09. Tier E content is shown **only in rudrm-agent's protected viewer**
(the agent's own window, excluded from capture, hosting the viewer page in WebView2 - threat
model T-20), never in a browser tab; read that section before trusting Tier E claims. (Milestone 4's viewer has been run in real Chrome/Edge since 2026-12-08.)
This repo now has a **second language and toolchain**: `agent/` is Rust (needs `cargo`/`rustc` +
an MSVC linker - both installed this milestone via `winget`, not assumed already present) on top
of everything else being Node/TypeScript - and milestone 7 added a **third**: `office-addin/` is
C#/.NET Framework 4.8 (VSTO), which needs **Visual Studio Community 2026 with the
Office/SharePoint workload**, not just Build Tools (see "Clip grants + Office add-in" below). Treat `plan.md` as the source of truth for design decisions below - re-read
it for full detail (crypto algorithm table, lease flow, verification checklist, milestone list)
before implementing any part of the system; this file only summarizes the parts needed to orient
quickly.

## Documentation site

Operator and contributor documentation is a VitePress site in `site/` (`cd site && npm install`, then `npm run docs:dev` or `npm run docs:build`; the build fails on dead links). It replaced the old `docs/*.md`, `deploy/README.md` and `pki/README.md`: `site/install`, `configure`, `run`, `monitor`, `maintain`, `security/threat-model.md`, `verify/test-plan.md` and `public/message-flows.html` (the flow diagrams) are the sources now. Update the matching page whenever behavior changes. Pages must not contain a bare `<word>` outside code (Vue reads it as an element); mermaid diagrams need no escaping. `docs/brand` and `docs/presentation` stay in `docs/`.

## Commands

`setup.ps1` (repo root) is the guided installer: clone/pull, PKI, key backend, `deploy/.env`,
start, seed the first admin, MSI. It drives the scripts below, so keep it in step when their
parameters, the scenario `.env` files or the Compose data directory/profile names change.

Build the test PKI first (needed before anything mTLS-related will work) — see `pki/README.md`:

```sh
cd pki
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
  alpine/openssl:latest /pki/make-pki.sh
```

Run from `server/`:

- `npm install` — install deps.
- `npm run dev` — Nuxt dev server on `:3000`, plain HTTP, no mTLS (wrapped in `dotenvx run --`,
  decrypts `.env`). Use this for everyday UI/route work.
- `npm run build` / `npm run start` — build, then run the real mTLS entry (`server.mjs`) on
  `:8443`. This is the one that actually enforces client certs; `npm run dev` never does.
- `npm run db:generate` — diff `server/db/schema.ts` and write a new SQL migration to `drizzle/`.
- `npm run db:migrate` — apply pending migrations. Run it in the container (`docker compose exec
  -T nuxt-mtls npm run db:migrate`, from `deploy/`): Postgres's port isn't published to the host
  (2026-12-12). From the host you need `docker-compose.debug.yml` (below) and `DATABASE_URL` set in
  the shell env, not `.env` — dotenvx's `run` does not override an already-set env var unless you
  pass `--overload`.
- `npm run db:seed` — load the sample PKI identities (alice/bob/carol/mallory/device-01) into
  `users`/`devices`/`certs` from `pki/out`. Required before `mtls.ts` can map any cert to a user —
  run it any time you rebuild the PKI or reset the DB.
- `npm run db:studio` — Drizzle Studio.

Run from `deploy/`. **Choose a PKI first** (2026-12-19): `docker-compose.yml` has no default `PKI_DIR`, so copy a scenario file to `deploy/.env` (`local.env` test PKI + file keys,  `local-openbao.env`, `local-kms.env`, `enterprise.env`; `production.env` is not read by Compose) or pass `--env-file`. They choose compose files with `COMPOSE_FILE`; the OCSP responders live in the  optional `docker-compose.pki-local.yml`, so an enterprise stack has none. The `pki` profile no longer exists. `sample.env` is gone. Container state is not in Docker volumes: every former named volume is a subdirectory of `DRM_DATA_DIR` (default `./data`, set in the scenario files; the test stack pins `deploy/data-test`).

- `docker compose up -d --build` — builds the Nuxt dev image and starts `proxy` (the front door), `nuxt` (plain
  HTTP, not published), `postgres`, and `rustfs`; `rustfs-init`
  creates the `drm-content` bucket and exits. `nuxt`'s source is bind-mounted from `../server`, so
  edits take effect without a rebuild; rebuild only after changing `package.json` or the
  `Dockerfile`. This is the default group; it still needs a `deploy/.env` that sets `PKI_DIR` (above).
- `docker compose up -d --build nuxt-mtls ocsp-classical ocsp-pq` — the mTLS
  skeleton for real: `nuxt-mtls` (`:8443`, builds then runs `server.mjs`) plus both OCSP
  responders. Needs `pki/out` to exist first (above) and the DB seeded (`docker compose exec
  nuxt-mtls npm run db:seed`).
- **Published ports (user's rule, 2026-12-12, tightened 2026-12-20): only the front door** - the
  proxy on `${PROXY_BIND:-127.0.0.1}:${PROXY_HOST_PORT:-443}` is the only way to the app, OpenSearch Dashboards is on `127.0.0.1:5601`, and Grafana (profile `monitoring`) is on `127.0.0.1:3300`. The mTLS app (`8443`) and dev UI (`3000`) are NOT published; `docker-compose.debug.yml` publishes them on 127.0.0.1, and the Vitest suite and `tests/manual` default to `https://localhost:8443`, so run them with that overlay (or `DRM_SERVER=https://localhost:443`). Postgres, RustFS (`:9000`/`:9001`), the OCSP
  responders (`:8888`/`:8889`; `docker-compose.pki-local.debug.yml`), the server's metrics (`:9464`), OpenSearch (`:9200`) and Prometheus (`:9090`) stay on
  the compose network. Don't add `ports:` to the main file for convenience; for manual checks add
  `-f docker-compose.yml -f docker-compose.debug.yml`, which publishes them on 127.0.0.1.
- `$env:KMS_PROVIDER="kmip"; docker compose --profile kms up -d` — Eviden KMS
  (`deploy/kms/`, nothing published) holds the KEK and the license-signing key; one-shot jobs
  issue its mTLS certs, create the keys (`kms-init.sh`) and certify the signing key with the PQ
  intermediate. Without `KMS_PROVIDER=kmip` the server stays on the file KEK. Before stopping the
  KMS, `KMS_PROVIDER=file npm run kms:rewrap` in the container, or items made under kmip won't open.
- `$env:KMS_PROVIDER="openbao"; docker compose --profile openbao up -d` — the same with
  OpenBao 2.7.3 (`deploy/openbao/`): raft storage, `openbao-init` initializes/unseals (dev: unseal
  key and root token in the `openbao_init` directory under the data directory), creates the Transit keys, the cert role and a
  policy allowing only encrypt/decrypt/sign. It stays sealed after a restart until `up` reruns
  `openbao-init`. Same rewrap rule before stopping it.
- `docker compose up -d` (no profile; `proxy` is always on) — nginx on 127.0.0.1:443 as a single front
  door (`deploy/proxy/`, site/install/front-door.md): the app is **TCP passthrough** (TLS
  and mTLS still end in `server.mjs`; never terminate the app's TLS in a proxy, see "mTLS
  enforcement"), `logs.localhost` (OpenSearch Dashboards) ends TLS at nginx. nginx sends a PROXY
  protocol v1 line to `server.mjs`'s second listener (`PROXY_PROTOCOL_PORT` 8445, accepts only
  `PROXY_PROTOCOL_TRUSTED`), so per-address rate limits see the real client:
  `utils/client-address.ts` `clientAddress(event)` - use it, not `socket.remoteAddress`, for any
  new per-address logic. Tests: `p9-proxy.test.ts`; `DRM_SERVER=https://localhost:443 npm test`
  runs the whole suite through it.
- `docker compose --profile opensearch up -d` — logs, the audit log, metrics and
  alerts, all in OpenSearch (Dashboards on 127.0.0.1:5601). See "Monitoring" and "Logs and audit
  events" below.
- `docker compose --profile monitoring up -d` — Prometheus + Grafana + postgres-exporter
  (restored 2026-12-23 as an independent profile alongside OpenSearch; Grafana on
  127.0.0.1:3300, admin / `GRAFANA_ADMIN_PASSWORD`, default `rudrm-dev`). Prometheus scrapes
  `nuxt-mtls:9464` directly (15 s), keeping histogram buckets OpenSearch lacks, so Grafana has
  percentiles and Postgres metrics. `setup.ps1` asks about `opensearch` and `monitoring`
  separately. Test: `p9-monitoring.test.ts` P9-98 (skipped unless the profile runs).
- `docker compose down` / `docker compose down` — stop and remove containers (the contents of the data directory persist across this; reset one service by deleting its subdirectory, e.g. `postgres_data`).

Run from `agent/` (needs a Rust toolchain + MSVC linker - installed this machine via `winget
install Rustlang.Rustup`; the MSVC linker already existed here from a prior VS Build Tools 2019
install, so that step wasn't re-verified from scratch - see "Tier E device attestation" below if
you need to set this up fresh):

- `cargo build` / `cargo build --release` — compiles `rudrm-agent`.
- `cargo test` — unit tests, including a real (not mocked) `SetWindowDisplayAffinity` round-trip
  against a window the test creates and owns.
- `cargo run -- device-service [--console --config <json>]` (the service enrolls itself) - see "Tier E device attestation".
- `cargo run -- attest --device-id <uuid> --device-key <path to device-01.key> --server
  https://localhost:8443 --ca-bundle <path to classical/ca-bundle.pem>` — runs one real
  attestation against a live server (needs `nuxt-mtls` up and the DB seeded, from the commands
  above). Get `<uuid>` from `select id from devices where name like '%device-01%'` in Postgres.

Run from `office-addin/` (see `office-addin/README.md`):

- `dotnet build Rudrm.Office.Smoke` - builds the Office-independent core (`net48`, SDK-style)
  plus a console smoke test that drives a live `rudrm-agent pipe-server --allow-any-client`.
- `"C:/Program Files/Microsoft Visual Studio/18/Community/MSBuild/Current/Bin/MSBuild.exe"
  Rudrm.Word/Rudrm.Word.csproj -restore` - the VSTO Word add-in. Needs `Rudrm.Word.csproj.user`
  (gitignored) naming a manifest-signing cert thumbprint; without it the build stops at
  "ClickOnce manifest signing option is not selected". On the dev machine a self-signed cert
  (user-approved, CurrentUser\My) is set up and the add-in is registered in HKCU - undo steps in
  `office-addin/README.md`.

From `agent/`, also: `cargo run -- pipe-server --config <json> [--allow-any-client]` (the Office
add-in's named pipe) and `cargo run -- pipe-call '<json>'` (one-shot client for testing it). `--allow-any-client` can't use the device service, so it needs a `DeviceKey` file. The agent restricts its own process: `Stop-Process`/`taskkill` are refused unelevated and its command line can't be read; end it with a terminate-only handle.

Run from the repo root (needs Docker): `.\pki\user-pki.ps1 add|remove|list <email>` issues or
revokes a user certificate against the classical intermediate (`pki/user-pki.sh` in the
`alpine/openssl` container). The server holds no CA key; an admin enrolls the `.crt` in the
console. See `site/configure/people.md`.

Test machines (`tests/vm/README.md`): `.\tests\vm\linux-browser.ps1 -User bob` starts a Debian +
Chromium container (noVNC on 127.0.0.1:6080) with that person's keys imported;
`.\tests\vm\windows-vm.ps1 -IsoPath <win11.iso> -User bob [-Msi ...]` creates a Windows 11
VirtualBox VM that installs unattended and imports them. `-Action Destroy` removes either. The
Windows one was run end to end on 2026-12-10 (Edge 158 signed in as the test user, no cert prompt; `VBoxManage guestcontrol` hung there, so it was checked by typing into the guest and screenshotting). Windows sometimes reserves host ports (`netsh int ipv4 show excludedportrange protocol=tcp`); `POSTGRES_HOST_PORT` (debug override only) moves Postgres.

Manual end-to-end testing: `site/verify/test-plan.md` (step-by-step, per phase, Windows + Linux) driven
by `tests/manual/drm-client.mjs` (real mTLS + ML-KEM/ML-DSA client; `node
tests/manual/drm-client.mjs help`) and fixtures in `tests/manual/fixtures/`. It's a manual
helper, not an automated suite. Its "Known issues" section lists gaps found on 2026-12-08
(e.g. the audit-verify route has no admin check). `nitro.serveStatic: true` in `nuxt.config.ts` is required: the `node-listener` preset serves no `/_nuxt/*` files otherwise, and the viewer's scripts 404.

**Tests**: run from `tests/` (its own package; the suites preconfigure their own `rudrm-test` stack):

- `npm test` - Vitest API integration suite (plan.md §13), `tests/api/*.test.ts`.
  It covers every scriptable row of `site/verify/test-plan.md` phases 1 to 8 (phase 4: the CSP header, P4-10, and the session font map, P4-17); each test
  is named after its row ID.
- `npm run test:slow` - adds the timed checks (P3-13, P3-14, P6-04), about 4 minutes.
- `npm run test:unit` - Vitest unit tests (`tests/unit/*.test.ts`), no stack needed: pure cores of `server/server/utils/**` (audit hash, policy, document allowlist, device-auth purposes, license-token tamper, rate groups T-31/T-32, extension gate). `npm run test:unit:cov` reports utility coverage (~23% statements unit-only; the rest is integration-covered).
- `npm run test:e2e` - Playwright browser specs (`tests/e2e/*.spec.ts`).
- Both the suite and `tests/manual/drm-client.mjs` use `tests/lib/drm.mjs` (mTLS transport, and
  the ML-KEM/HKDF/AES-GCM/ML-DSA client crypto). Add helpers there, not in a second copy.
- See `tests/README.md`. CI: `.forgejo/workflows/ci.yml` + `deploy/ci/README.md` (runs on every push, on self-hosted Ubuntu and Windows 11 runners configured in the `docker2` repo).

There's still no lint config. Playwright browser tests are scripted by hand (`tests/manual/viewer-browser.mjs`, `tests/manual/viewer-lifecycle.mjs`, `tests/manual/viewer-tier-e.mjs` (Edge, headed, needs the native host registered), `tests/manual/creator-browser.mjs`, `tests/manual/extension-browser.mjs`, `tests/manual/csrf-browser.mjs`), not part of `npm test`.

### mTLS enforcement — read this before touching `server.mjs` or `mtls.ts`

`server/server.mjs` sets `requestCert: true, rejectUnauthorized: false` on the HTTPS server, then
`server/server/middleware/mtls.ts` (a Nitro middleware - runs on *every* request) does the real
enforcement: checks `socket.authorized`, checks the cert's serial against the issuing hierarchy's
CRL (loaded once at boot from `pki/out/{classical,pq}/intermediate/intermediate.crl` via the
`openssl` CLI - `node:crypto` has no CRL parser), looks up the cert's SHA-256 fingerprint in the
`certs` table, and 401s on anything that doesn't fully check out. **`rejectUnauthorized` is
deliberately not `true`** even though `plan.md` originally said it should be: with it `true`,
Node drops the connection for any missing/invalid client cert before the request reaches app
code, so the app could never return a proper 401 - which contradicts plan.md's own "Requests
without a valid cert get 401." Don't "fix" this back to `true`; see the note inline in plan.md
§10 for the full reasoning.

**Public paths** (added 2026-12-08, at the user's request): `/` (the landing page,
`app/pages/index.vue`), `/favicon.ico`, `/api/session`, and `/_nuxt/*` (compiled client code,
identical for everyone, with no data) work without a cert. Every other page and API still
401s. The checks live in `checkClientCert()`, which returns a result instead of throwing. On a
public path a failed check just leaves `event.context.mtls` unset and records the reason, which
`GET /api/session` reports, so the landing page can say "signed in as …" or why not. The
browser still shows its cert picker on `/`, because `requestCert` is per connection, not per
path; Cancel works. Nuxt's internal `/__nuxt_error` render (no TLS socket) is let through.
Before that, every error page, including the 401 itself, became a bare 500. Don't widen the
public set without the same "no content, no keys, no other user's data" argument.

Revocation: `mtls.ts` checks the CRL, which `utils/crl.ts` rereads whenever the file changes
(checked at most every 2 s; T-08, 2026-12-09), so `user-pki.ps1 remove` takes effect in seconds
without a restart. OCSP responders exist and are reachable (`openssl ocsp -url
http://127.0.0.1:8888 ...` with `docker-compose.pki-local.debug.yml` - see `site/maintain/revocation-crl.md`) but nothing queries them per request.
`make-pki.sh` rebuilds the whole PKI, so it still needs a re-seed and restart (new fingerprints).

**Cross-site requests (T-21, 2026-12-12)**: the client cert is ambient like a cookie, so a form on
another site could make a signed-in browser share or revoke (confirmed in Edge). Every
state-changing `/api` request now goes through `middleware/cross-site.ts`: `Sec-Fetch-Site` must
be `same-origin`/`none`, `Origin` must be this server, bodies must be `application/json` (415
otherwise). rudrm-agent and scripts send no browser headers and always JSON. A new client that
posts forms or another content type will be refused - send JSON. Tests: `p9-cross-site.test.ts`,
`tests/manual/csrf-browser.mjs`.

Also in the request path since 2026-12-09: `middleware/rate-limit.ts` (T-16, 429 per cert and
route group; Nitro runs middleware in file-name order, so it sees mtls's context), and every
audited change writes its audit row in its own transaction (`appendAudit(..., tx)`, T-13) - pass
`tx` when you add an audited change. Checking readiness after a restart: `curl` on Windows
can't do X25519MLKEM768, so wait for "RUDRM listening" in the container log instead.

The server's own TLS leaf is always the **classical** ECDSA cert
(`pki/out/classical/server/server.crt`) - never the PQ one - because browsers don't validate
ML-DSA-signed leaf certificates, only the hybrid-PQ KEX group. `pki/out/pq/server/` exists but is
unused by `server.mjs`; it's reserved for a possible future PQ-only listener (e.g. dedicated to
`rudrm-agent` traffic) if the two are ever split onto separate ports.

Seeding note: certs are matched to users/devices by SHA-256 fingerprint
(`cert.fingerprint256` with colons stripped, uppercase). If you regenerate the PKI
(`make-pki.sh` wipes and recreates `pki/out` every time), fingerprints change and you must re-run
`npm run db:seed` or every request will 401 with "client certificate not enrolled".

### Content pipeline — milestone 2

`POST /api/content` (requires a *user* client cert, not a device cert - `mtls.ownerType !==
"user"` is a 401) does the whole upload-to-addressed-content flow in one call: validates the
window/TTL/tiers (`server/utils/policy.ts`), resolves recipient emails to user rows and checks
each recipient's tiers are a subset of the item's (not just accepted as given), segments the
content (`server/utils/segmenting.ts` - text splits on blank lines into paragraphs; images tile
on a 512px grid via `sharp`, last row/column clipped to bounds), then per segment: generates a
fresh AES-256-GCM DEK, encrypts (`server/utils/content-crypto.ts`), wraps the DEK with the file-
backed dev KEK (`server/utils/kms.ts`), and uploads the ciphertext blob to RustFS
(`server/utils/s3.ts`, object key `content/{contentId}/segments/{index}`) before writing the
`segments` row. All validation happens *before* any DB/S3 write so a bad request doesn't leave a
half-created item.

`GET /api/content/:id` returns metadata only - title, window, policies, segment sizes/kinds -
never plaintext or keys. Visibility is creator-or-addressed-recipient; it does **not** go
through the license/lease gate below even though that now exists - it's just enough to prove
the policy/addressing model round-trips correctly. Don't extend this route to serve decrypted
content or wire it into licenses/leases; a real viewer route doing that is still future work
(milestone 4).

The KMS (`server/utils/kms.ts`) has two backends, picked by `KMS_PROVIDER` (2026-12-12,
site/install/key-backends.md). `file` (default) generates a 32-byte KEK on first use and
persists it to `server/.kms/kek.bin` (gitignored, mode 0600) - genuinely insecure key-at-rest,
dev only. `kmip` asks a KMIP server (`utils/kmip.ts`, KMIP JSON over mTLS; Eviden KMS in compose
profile `kms`) to wrap with a non-exportable key; `openbao` does the same with OpenBao Transit
(`utils/openbao.ts`, cert-auth login; profile `openbao`, MPL-2.0, `mldsa-65` keys since 2.x). `wrapKey`/`unwrapKey` are **async** and stay the
only interface; unwrapping follows the stored format (`kmip:<keyId>:...` or unprefixed file), not
the setting (`openbao:<key>:vault:v<n>:...` too), so a switch doesn't strand old content, and `npm run kms:rewrap` moves it. Don't
add a backend by branching at call sites - add it in `kms.ts`. Tests: `p9-kms.test.ts`.

Verified end-to-end (text paragraphs and multi-tile images both): create via `POST /api/content`
→ read the `segments` row → fetch the blob from RustFS → `unwrapKey` the DEK → `decryptSegment` →
byte-identical plaintext (images additionally re-decoded with `sharp` to confirm valid, correctly
-sized PNGs per tile). There's no committed script for this - it was done with a throwaway file
mounted into the running container; recreate similarly if you need to re-verify after a change
(`db.select().from(segments)...` + `getObject` + `unwrapKey` + `decryptSegment`).

### Licenses + leases — milestone 3

`server/utils/pqc.ts` wraps `node:crypto`'s ML-DSA/ML-KEM surface. **Key type strings are
lowercase-hyphenated** (`"ml-dsa-65"`, `"ml-kem-768"`) - `"ML-DSA-65"`, `"mldsa65"` etc. all throw
`ERR_INVALID_ARG_VALUE`. Verified directly against the Node build in this repo (26.14.0); don't
trust other naming from memory or training data, re-check if the Node version changes.
`sign()`/`verify()` take `null` for the digest (ML-DSA has no separate digest step, like EdDSA).
ML-KEM is `crypto.encapsulate(publicKey) -> {sharedKey, ciphertext}` and
`crypto.decapsulate(privateKey, ciphertext) -> sharedKey` - a Node-specific API, not Web Crypto
`subtle`. A KEM public key crosses the wire as base64 of its SPKI DER export; reconstruct with
`createPublicKey({ key, format: "der", type: "spki" })`.

`POST /api/license` (user cert only) issues a **JWS-style compact ML-DSA-65-signed token**
(`server/utils/license-token.ts`: `base64url(header).base64url(payload).base64url(sig)`, signed
over the ASCII bytes of the first two parts) using the license-signing key from
`server/utils/license-signer.ts`: with `file`, the PKI's `pki/out/pq/license/license-signing.{key,crt}`;
with `LICENSE_SIGNER`/`KMS_PROVIDER` = `kmip` or `openbao`, a non-exportable ML-DSA-65 key in the
key server and its cert at `KMIP_LICENSE_CERT`/`OPENBAO_LICENSE_CERT` (or `LICENSE_SIGNING_CERT`;
loaded once; restart after re-running `make-pki.sh`). Signing is
async; verification is local against the cert, and every KMS signature is verified before use.
Clients and tests get the cert from `GET /api/license/signer` (`licenseSignerKey()` in
`tests/lib/drm.mjs`), not from `pki/out`. The payload carries `cnf["x5t#S256"]` = the requester's cert
fingerprint (channel binding, plan.md §2) plus the rights snapshot from `policies` for the
requested tier. Effective tiers come from `content.allowedTiers` (creator) or the caller's
`content_recipients` row (recipient) - requesting a tier outside that set is a 403. **Tier E needs
proof** (milestone 9, threat model T-01): the request must carry an attestation token from
`/api/attest` for a device the caller owns (`utils/tier-e.ts`), and every browser Tier E lease
needs that same device's signature over the lease request (`licenses.attested_device_id`), not
a token. Tests get one with
`withDevice(who, fn)` in `tests/api/util.ts`, which lends device-01 to bob or carol.

`POST /api/lease` re-validates everything from the DB on *every* call, including renewals -
there is no separate renew endpoint; calling `/api/lease` again before expiry (optionally with
`previousLeaseId` to chain `renewalCount` and mark the old lease row superseded) is the renewal
mechanism. It checks: license not revoked/expired, `licenses.userId` and
`licenses.certFingerprint` match the calling cert (rejects cross-user lease theft even with a
valid licenseId), content still active and in-window, and **re-fetches the caller's current
tier/TTL from `content`/`content_recipients`** rather than trusting the license's cached tier -
see "Addressing is distinct from sharing" below for why addressing edits must take effect on next
lease, not just next license. For each requested segment it unwraps the real DEK via `kms.ts`,
re-wraps it under an HKDF-SHA-384-derived (from the ML-KEM shared secret, info-bound to the new
`leaseId`) AES-256-GCM key, and returns the KEM ciphertext + per-segment wrapped keys - the
segment ciphertext itself is **not** returned here (plan.md's lease endpoint is key delivery
only; fetching segment blobs is the milestone-4 viewer's job).

`POST /api/license/:id/revoke` (content creator only) sets `licenses.revokedAt`, writes a
`revocations` row, and calls `server/utils/events.ts`'s `publish()` so `GET /api/events` (SSE,
`h3`'s `createEventStream`) pushes a `revoke` event to that user's open connection immediately -
this is what makes revocation "immediate" per plan.md §3 rather than waiting for the next lease
renewal to notice `revokedAt`. The pub/sub is **in-memory, single-process** - fine for this
skeleton, but doesn't survive a restart or scale past one Node process; a real deployment needs
a shared broker (Redis pub/sub or similar) instead.

Verified end-to-end against the running container (see `pki/out/classical/users/*` certs as the
"clients" - no browser/agent exists yet): issued a license, generated an ephemeral ML-KEM-768
keypair client-side, leased it, decapsulated + HKDF-derived + AES-GCM-unwrapped the returned keys
and confirmed they byte-match the real segment DEKs *and* decrypt the actual RustFS-stored
ciphertext back to the original text; revoked the license and confirmed both the next `/api/lease`
401s and a live SSE subscriber receives the push in real time; confirmed cross-user lease theft
(alice leasing bob's license), un-addressed license requests (carol), and non-creator revocation
attempts (carol revoking bob's license) all correctly fail. No committed scripts for this either
- same throwaway-file-in-container approach as the content pipeline verification above, plus a
host-side Node script making real mTLS HTTPS requests with `node:https`'s `cert`/`key`/`ca`
options (works fine without any OpenSSL CLI dependency - Node's own bundled OpenSSL 3.5+ handles
the hybrid-PQ groups and PQC primitives directly).

### Tier D viewer — milestone 4

**Verified in real Chrome and Edge** (2026-12-08), server side and client side. Read the last
paragraph of this section for exactly what was and wasn't covered.

`GET /api/segment/:id?leaseId=...` (`server/api/segment/[id].get.ts`) is the route milestone 3
explicitly left out - it serves segment ciphertext, gated by the same lease checks as
`/api/lease` (not expired/revoked, cert/user match). For `image_tile` segments it also burns in
a **visible** per-viewer watermark (`server/utils/watermark.ts`, `sharp` SVG compositing: user
email + timestamp + short lease id, diagonally tiled) at serve time, then re-encrypts with the
*same* DEK the client already has from `/api/lease` (fresh IV - AES-GCM keys are safe to reuse
across independent encryptions, only the (key, IV) pair must be unique) so no extra key-delivery
round trip is needed. **Not implemented**: plan.md's invisible/forensic (DCT/spread-spectrum)
watermark - this is the visible layer only, don't assume the other one exists. The per-tile
watermark also isn't seamless across tile boundaries (each tile tiles the pattern independently).
**Text** has a visible watermark since 2026-12-09, drawn client-side inside the closed shadow root
(`app/utils/text-watermark.ts`): the viewer's 7-digit user number (from `/api/session`) down both
sides, and the same number in Morse as an SVG `background-image` repeating once per line box
under every line (line-height 1.9 and the tile height must stay equal). Deterrence only - it's
removable with DevTools on Tier D. The **space is not scrambled** (`glyphfont.ts` keeps it at U+0020,
user's choice 2026-12-09): a PUA space isn't a line-break opportunity, so long paragraphs never
wrapped. The DOM therefore shows word boundaries; every other printable ASCII character is still PUA.

`server/utils/glyphfont.ts` generates the per-session scrambled WOFF2 font (plan.md §5) by
loading real glyph shapes from DejaVu Sans (`fonts-dejavu-core`, apt-installed in the Dockerfile
- nothing binary is vendored into this repo) and remapping printable ASCII onto a
leaseId-seeded-random permutation of Private Use Area code points, via `opentype.js` +
`wawoff2`. `GET /api/lease/:id/font` serves it + the char map. This is deterministic from
`leaseId` (no cache needed - verified by decompressing the WOFF2 back and confirming the PUA
code points resolve to real, non-`.notdef` glyph outlines). The security property this buys is
presentation-layer only: it doesn't hide plaintext from the client (which already has it to
render at all), it just makes naive clipboard/DOM-scraping copy useless, since the DOM only ever
contains PUA gibberish - the custom font is what makes it *look* like the real characters.

**ML-KEM cross-implementation interop was the load-bearing risk here and was verified directly**
before writing any client code: no mainstream browser has native ML-KEM, so the real Tier D
client has to use `@noble/post-quantum` (pure JS) while the server uses `node:crypto` (OpenSSL-
backed) - a `ml_kem768.keygen()` keypair from noble, wrapped as a `{kty:"AKP", alg:"ML-KEM-768",
pub: base64url(rawBytes)}` JWK, round-trips correctly through Node's `createPublicKey({format:
"jwk"})` → `encapsulate()` → noble's `decapsulate()`, landing on the identical shared secret.
Also verified: Node's `hkdfSync` and the Web Crypto `subtle.deriveKey` HKDF-SHA-384 produce
identical derived keys for an empty salt, and `subtle.decrypt`'s AES-GCM (which wants `data =
ciphertext||tag`) interoperates with this repo's `iv||tag||ciphertext` wire convention once you
move the tag to the end - `server/app/workers/decrypt-worker.ts` does exactly that
(`toSubtleGcmInput`). Because of this, `pqc.ts`'s wire format for `clientKemPub` changed from
milestone 3's Node-convenience SPKI-DER-base64 to this JWK shape - that's not a regression, it's
fixing the contract to match what a real browser can actually send.

`server/app/pages/viewer/[id].vue` drives the whole client flow (license → spin up the Worker →
lease with the Worker's KEM pubkey → hand the lease to the Worker → fetch the session font →
fetch+decrypt each segment → render) and implements the rest of plan.md §5's browser protections:
decrypted text goes through the char map and into a **closed shadow root** (`user-select: text`,
so highlighting still works, but anything that escapes via copy is PUA gibberish); image tiles
are drawn onto a `<canvas>` at their stored `tileLeft`/`tileTop` (added to the `content`/
`segments` schema this milestone - milestone 2 computed tile positions but never persisted them,
a real gap, now fixed); `copy`/`cut`/`dragstart`/`contextmenu` are blocked and Ctrl/Cmd+C/S/P/X
are blocked in `keydown`; `visibilitychange`/`blur` clear the shadow root and canvas and
`focus`/visible-again re-renders **from the Worker's in-memory plaintext cache**, not a
re-fetch (fixed 2026-12-09: there was no `focus` handler, and the Worker cached a buffer it then
transferred away, so the page never came back; it now also re-fetches any segment the cache lacks) - keys/plaintext never leave the Worker, matching "Tier D: decryption runs in a Worker"
and "on blur, clear the plaintext rendering" as two separate, both-honored constraints. A new
`server/middleware/csp.ts` sets a strict CSP (`default-src 'self'`, no third-party scripts) on
every response. The browser's own TLS stack handles presenting the client cert - there is no
client-side auth code, every same-origin `fetch()` just works once the OS/browser has a cert the
server recognizes.

**What was actually verified, and what wasn't:** every *server-side* piece above was verified
live - a host-side Node script using the real `@noble/post-quantum` library (not a stand-in)
drove real `/api/license` → `/api/lease` → `/api/segment` → `/api/lease/:id/font` calls over
real mTLS HTTPS, decapsulated/derived/decrypted exactly as the Worker code does, and got back
byte-correct plaintext (text) and correctly-watermarked, correctly-dimensioned tiles (images).
**Browser run:** `tests/manual/viewer-browser.mjs` drives the real page in Chrome/Edge via
Playwright's `clientCertificates` (a fresh `browser.newContext()`, which avoids the native
cert-picker dialog that hung the earlier Playwright MCP attempt). It checks the following:

- text renders through the per-lease font (confirmed by screenshot);
- the DOM text has no plaintext;
- copy is canceled;
- the image canvas has the right size and every tile is drawn;
- there are no console errors.

The first run found three client bugs, all fixed:

- `app.vue` had no `<NuxtPage />`.
- The CSP blocked Nuxt's own inline scripts (the import map and the `__NUXT__` config), so the
  app never hydrated. Rendered pages now get per-page sha256 hashes of exactly their inline
  scripts (`server/utils/csp.ts` + `server/plugins/csp-hashes.ts`), with no `'unsafe-inline'`.
  Keep it that way. `font-src data:` was also missing for the session font.
- The text host sat in a `v-else` block, so it wasn't in the DOM when `onMounted` attached the
  shadow root. It's `v-show` now.

Not covered by the script, so still by hand (`site/verify/test-plan.md` phase 4): drag-out,
blur/refocus re-render from the Worker cache, keyboard shortcuts in a headed browser, and print
preview. Since milestone 9 (threat model T-07) the viewer subscribes to `/api/events`, renews its
lease at 80%, and on a pushed revoke, a refused renewal or expiry blanks the page and has the
Worker drop its keys (`wipe` message) before terminating it - checked by
`tests/manual/viewer-lifecycle.mjs`.

### Sharing &amp; audit — milestone 5

`server/utils/access.ts`'s `getEffectiveAccess()` is the one place that decides whether a caller
has legitimate access to a content item, and it now covers all three paths - creator,
addressed `content_recipients` row, or `shares` row where `sharedTo = caller`. `license.post.ts`,
`lease.post.ts`, and `content/[id].get.ts` were refactored to call it instead of each
re-implementing the creator-or-recipient check inline (they used to; that duplication is gone).
**Don't add a fourth access path by hand-rolling another inline check** - extend this function
instead, or every route that forgot to update drifts out of sync with the others again.

`POST /api/share` is a *recipient* (or the creator) extending access to someone new - distinct
from addressing, which is the creator's own initial grant (`CLAUDE.md`'s "Addressing is distinct
from sharing", now actually enforced in code, not just documented intent). The rights check is
tier-scoped from `policies` (`canShare` for a range, `canShareWhole` for the whole item) and the
range/tier/expiry are all capped by the *sharer's own* effective access, recursively - a user
whose only access is a 2-segment share can re-share within those 2 segments, never the whole
item and never segment 5. `lease.post.ts` enforces the segment-range side of that at lease time
(not just at share-creation time), since a share's range could otherwise be bypassed by just
asking for different segmentIds later.

`server/utils/audit.ts` is the append-only, hash-chained audit log (plan.md §8) - `appendAudit()`
is called from `content.post.ts`, `license.post.ts`, `lease.post.ts`, `license/[id]/revoke.post.ts`,
and `share.post.ts`. **The jsonb trap to know about**: Postgres's `jsonb` column type does not
preserve key insertion order, so hashing `JSON.stringify(detail)` naively would make
`verifyAuditChain()` fail on legitimate, untampered rows purely because Postgres reordered keys
on the way back out. `audit.ts`'s `canonicalJson()` recursively sorts keys before hashing, at
both write and verify time, specifically to avoid that false positive - don't replace it with a
plain `JSON.stringify` without re-deriving why that's unsafe here. `GET /api/admin/audit/verify`
walks the whole chain and was tamper-tested directly: flipped one row's `detail` in Postgres,
confirmed `verifyAuditChain()` caught it at the exact row id with a hash mismatch, restored it,
confirmed the chain was clean again.

Also added this milestone: `GET /api/shares/inbox` (plan.md's "the recipient sees the share in an
inbox... sees the context note next to the snippet" - reports `active`/`expired`/`revoked`
status rather than silently hiding non-active shares) and `GET /api/users/directory` (enrolled,
`canReceive` users, excluding the caller - backend for the recipient picker plan.md describes;
there's still no picker *UI*, same OpenVue caveat as everywhere else in this file).

Verified end-to-end against the running stack: a whole-item share (alice → carol, tier E) let
carol license and lease all four segments with no range restriction; a snippet share (alice →
bob, tier D, segments 0-1, on a content item bob was *not* separately addressed on) let bob
lease segments 0-1 but correctly 403'd on segment 2; bob (whose only access was that snippet
share) was correctly blocked from re-sharing the *whole* item, could re-share *within* his own
range to a third party, and was correctly blocked from re-sharing *beyond* his own range. No
committed test scripts - same throwaway-file-in-container pattern as every other milestone's
verification.

### Tier E device attestation — milestone 6

**Two real, load-bearing findings reshaped this milestone's design before any server or agent
code was written** - both confirmed by actually running things, not assumed from docs:

1. **rustls cannot present an ML-DSA client certificate.** `reqwest::Identity::from_pem` on this
   repo's real `pki/out/pq/devices/device-01` key+cert fails with "failed to parse private key as
   RSA, ECDSA, or EdDSA" - ML-DSA just isn't in that list (yet). OpenSSL/Node *can* (that's how
   `mtls.ts` already accepted this exact device cert back in milestone 1, via `openssl s_client`
   or Node's own TLS stack) - this is specifically a rustls/Rust-ecosystem gap, not a PQ-DSA
   problem in general.
2. **`SetWindowDisplayAffinity` only works within the same session.** Confirmed by calling it
   against a console window owned by a different process: `ERROR_ACCESS_DENIED`, even though
   both ran as the same user. A Windows service runs in Session 0; a logged-on user's browser
   runs in their own session. This is *why* plan.md's repo layout says "Windows service + user
   helper" and not one process - only the user-session helper half is built here.

Because of (1), **device attestation is application-layer, not TLS-layer** - a deliberate,
forced deviation from how every other mTLS-authenticated route in this repo works. `POST
/api/attest/nonce` and `POST /api/attest` are the one explicit exemption in
`server/middleware/mtls.ts` (`isAttestationPath()` - matches `/api/attest*`, skips the hard
"client certificate required" check that every other route gets). They authenticate the device
themselves: `certs.publicKeySpkiDer` (a new column - added because there's no live mTLS
connection on these routes to read a peer certificate's key off of) holds the device's public
key from enrollment; `/api/attest/nonce` hands out a single-use, 60s-TTL nonce
(`server/utils/attestation-nonces.ts`, in-memory, same single-process caveat as `events.ts`);
`/api/attest` verifies a signature over that nonce using `pqc.ts`'s
`importMlDsa65PublicKeySpki()` + `verifyMlDsa65()`, consuming the nonce either way (replay of a
used or expired nonce is a 401, not a silent no-op).

**What this does and doesn't prove**: a successful `/api/attest` call proves the caller holds the
ML-DSA private key matching an enrolled, non-revoked device - checked fresh, not a cached
signature, since the nonce is single-use. For an enrolled device it also needs the TPM key's signature; it
proves nothing about how the PC booted (that is `DEVICE_ATTESTATION`, below), and the
token alone doesn't show that whoever sends it runs on that device (the token is a 5-minute bearer token for its owner, alongside the owner's own cert).
Since milestone 9 `/api/attest` returns that token and Tier E licenses and leases require it
(see "Licenses + leases").

`agent/` is the Rust project (`cargo build`/`cargo test` - needs the toolchain, see Commands
above). As first built it had the user helper only; the service came with agent hardening, below:
- `device_key.rs` loads the real device PEM and signs. **OpenSSL's ML-DSA PKCS8 encoding and the
  `ml-dsa` crate's `from_pkcs8_der` disagree** - OpenSSL encodes the "both seed+expanded-key"
  CHOICE variant, which that crate version's PKCS8 support doesn't parse (`KeyMalformed`). This
  hand-parses the two nested DER TLVs to pull out just the 32-byte seed and builds the key via
  `SigningKey::from_seed` - verified correct by checking the derived pubkey matches the real
  cert's byte-for-byte, and that a Rust-produced signature verifies in Node against that cert.
- `attest.rs` is the plain-HTTPS (no client cert, per finding 1) nonce-sign-verify client.
- `native_msg.rs` implements Chrome's native-messaging stdio framing for real - unit-tested as a
  wire format, and separately exercised end-to-end by piping a scripted `{"type":"attest",...}`
  message into the actual compiled binary two ways: with CLI flags (manual testing) and with
  **zero custom flags plus a trailing origin argument** - exactly how Chrome actually launches a
  native host, which cannot be given custom arguments via the manifest. That's why
  `native-host` mode reads `deviceId`/`deviceKey`/`server`/`caBundle` from a JSON config file
  (`config.rs`, `RUDRM_AGENT_CONFIG` env var or a file next to the exe) instead of requiring flags.
- `capture.rs` implements finding-by-bounds + `SetWindowDisplayAffinity`, because a browser
  extension has no API exposing its own native window handle - only on-screen bounds (plan.md:
  "the extension content script reports the browser window bounds"). `cargo test` creates and
  owns a real window, finds it again *purely by its bounds* (the same path a real browser window
  would take), and round-trips protect/unprotect through that found handle, not the original -
  proving the matching, not just the API call. **Against a real browser window it fails**
  (access denied, 2026-12-09): Windows applies display affinity only to the calling process's
  own windows. Same session isn't enough. That's threat model T-20, fixed by the protected
  viewer below rather than by more work on `capture.rs`.
- `viewer.rs` (T-20) is the **protected viewer**: `rudrm-agent viewer --content <id> --user
  <email>` opens the agent's own window, sets and reads back `WDA_EXCLUDEFROMCAPTURE` before
  anything loads, and hosts `<server>/viewer/<id>` in WebView2 (`webview2-com` 0.39, loader
  linked statically; InPrivate, per-process profile folder deleted on close, DevTools/context
  menu/browser shortcuts off, navigation pinned to `/viewer/`, downloads and new windows
  refused, `WEBVIEW2_*` env vars dropped). WebView2 picks the client cert from the user's
  Windows store - its `Subject` is the bare CN (`alice@rudrm.test`), not a DN. The page talks
  to the agent over `window.chrome.webview` (`host-info`, `attest`; only the server's origin is
  answered). `--debug-port`/`--no-protect` need a debug build *and* `HKCU\Software\RUDRM\
  EnableTestAutomation` = 1.

`extension/` (MV3) and the native-messaging-host manifest **run in real Edge** (2026-12-09,
`tests/manual/viewer-tier-e.mjs`, P9-25 to P9-33): Playwright's `launchPersistentContext` with
`--load-extension`, the host registered in HKCU (on the dev machine, for Chrome and Edge,
pointing at `agent/target/release/com.rudrm.agent.json` with a device-01
`rudrm-agent-config.json` beside it; undo steps in `extension/README.md`). Branded Chrome 137+
ignores `--load-extension`, so scripts use Edge. The extension answers only `ping` and
`open-viewer` (the native host then starts the protected viewer, detached); it **never relays
attestation tokens to a page** - a token in a browser tab would be Tier E without capture
protection. The viewer page (`app/pages/viewer/[id].vue` + `app/utils/drm-extension.ts`): inside
the protected viewer it gets a token from the agent for the license and runs Tier E (the agent
signs every lease request); in a browser, an E-only item shows "opens in the protected viewer" and asks the extension
to open it, and an E-or-D item renders as Tier D with an "Open in protected viewer" button. An
attestation the server refuses (reqwest's "client error (4xx)" in the agent's reply) ends the
view like a refused lease; other errors are retried until the lease expires. The test checks
capture exclusion by BitBlt-capturing the window over a magenta backdrop
(`tests/manual/capture-window.ps1`) - raise the backdrop directly behind the window first, or
the capture contains whatever else is on the desktop.

Milestone 7 changed two things in this area: `attest.post.ts` now goes through
`server/utils/device-auth.ts` (same wire format, shared with the clip routes), and the
`mtls.ts` exemption is an **exact path set** (`/api/attest`, `/api/attest/nonce`) rather than
an `/api/attest` prefix. The clip routes were exempt too until 2026-12-10; they now need the
person's cert as well (see "Clip grants" below). The named-pipe API is built now (see below).

**Agent hardening (2026-12-13, `site/history/agent-hardening.md`)** changed this section's picture:

- **Device service**: the SYSTEM service `RudrmDevice` (`device_service.rs`, installed by the MSI -
  never install it or the MSI on the dev machine; use the test VM) is the only holder of the
  device key and signs, over `\\.\pipe\rudrm-device`, only for the installed exe as `viewer` or
  `pipe-server` and only that role's purposes. Everything signs through `signer::DeviceSigner`;
  the dev machine still uses a PEM `DeviceKey` file (`FileSigner`).
- **TPM**: the device service makes an ECDSA P-256 signing key and an RSA sealing key in the TPM
  and seals the ML-DSA seed, then enrolls itself (below). `device-auth.ts` requires both
  signatures; `DEVICE_REQUIRE_TPM=1` refuses devices without a TPM key. EK chain and PCR quote: "TPM attestation" below.
- **Fleet enrollment (2026-12-14, `site/history/fleet-enrollment-design.md`)**:
  a device belongs to no one and has **no certificate**; `devices` holds its ML-DSA key, key
  fingerprint and TPM key (migrations 0012-0014). `POST /api/enroll/nonce` and `/api/enroll` are
  unauthenticated (exact-path exemption in `mtls.ts`, rate group `enroll`): a request signed by
  both keys is admitted at once with a valid company machine certificate (`utils/machine-cert.ts`,
  CA and CRL files in `DEVICE_ENROLL_CA_DIR`, `pki/test-machine-ca.sh` for tests) or queued in
  `device_enrollments` with a code, for **Admin → Devices** (`DeviceAdmin.vue`). Machine-cert
  devices must show it again within `DEVICE_REVERIFY_DAYS` (90). Retiring a device revokes its
  licenses (`revokeDeviceLicenses`). The agent side is `enroll_client.rs` and `machine_cert.rs`;
  there is no `enroll` command, `device-pki` script or `POST /api/admin/devices` any more.
  Tests: `p10-*.test.ts`, `tests/manual/device-admin-browser.mjs`. Threat model T-23, T-24.
- **Tier E leases** (`lease-core.ts`) need the licensed device's signature over the lease's ML-KEM
  key (`tier-e-lease\n<licenseId>\n<digest>`), and only the agent has that key: the viewer page's
  `utils/key-holder.ts` uses the agent's bridge messages (`tier-e-lease-key`, `tier-e-unwrap`,
  `decrypt`, `wipe`); Tier D still uses the Worker. Tests get proofs with `withDevice`'s prover.
- **Hardening**: the viewer and pipe server restrict their process and thread DACLs
  (`harden.rs`), the viewer refuses WebView2 policies aimed at it, the pipe accepts only
  Microsoft-signed Word/PowerPoint (`authenticode.rs`), and the add-ins accept only the agent at
  `HKLM\SOFTWARE\RUDRM\Agent\InstallDir` (Debug builds also `HKCU\Software\RUDRM\TestAgentPath`
  with test automation on).
- **Service lifecycle**: `RudrmDevice` sets its own restart actions at start; `pipe-server` uses
  a `DeferredSigner` (it starts without the service and `hello` reports `deviceError`); the
  extension starts the viewer with `--show-errors`, so a startup failure shows a message box.
- **Known limit**: the signed-in user's own root certificate and proxy can tamper with the page
  inside the protected viewer (threat model T-20). Don't claim Tier E resists the recipient.

**TPM attestation (2026-12-22, `site/history/tpm-attestation-design.md`)**: `DEVICE_ATTESTATION=off|report|require`
(default off; unknown values mean require) with TPM maker certificates in `DEVICE_EK_CA_DIR`.
Enrollment: `POST /api/enroll/challenge` (stateless sealed challenge, `utils/attestation.ts`,
`ek-cert.ts`, `tpm.ts`) then `/api/enroll`; `devices.hardware` is `unverified|verified|exempt`
(migrations 0018, 0019). Boot: `POST /api/attest/boot` replays the TCG log (`utils/boot-log.ts`), and
under require `authenticateDevice` wants a quote of exactly PCRs 0,2,4,7,11-14 matching a passing
report. Agent: `attestation.rs`, `enroll_client::boot_loop`. Tests: `p13-attestation.test.ts`,
`tests/unit/{tpm,boot-log,ek-cert}.test.ts`. **Auto-approval (2026-12-23)**: under `report`/`require` a verified TPM is admitted at once
(`devices.method = 'tpm'`, `admitAtOnce` in `enrollment.ts`); `turnedAway` keeps a retired/rejected TPM out even with new
keys. A PC without a TPM 2.0 makes a DPAPI-encrypted file key (`seed.dpapi`), sends `noTpm`, and always waits; approving it sets
`hardware = exempt`. `make-pki.sh` seeds `ek-ca` from the committed snapshot `pki/tpm-makers.pem`; `pki/tpm-makers.ps1` refreshes that snapshot (and the PKI folder) from Microsoft's TrustedTpm.cab. T-44, T-45. Not yet run with the installed service on a fleet PC.

Not implemented: protection of WebView2's renderers,
Authenticode-signing of the agent. See `agent/README.md`.

### Clip grants + Office add-in - milestone 7

**Server, agent, C# core and the Word add-in are verified live.** The Word checks ran in real Word through `tests/manual/word-phase7.ps1`: insert, no plaintext in the saved .docx, reopen, revocation. Copy/print blocking and capture exclusion haven't been checked by hand yet. **PowerPoint** (`office-addin/Rudrm.PowerPoint`) is verified in real PowerPoint by `tests/manual/ppt-phase7.ps1` (insert, capture exclusion in editing and slide show, no plaintext in the saved .pptx, reopen, revocation); its differences from Word are in `office-addin/README.md`. `site/verify/test-plan.md` phase 7 is the step-by-step.

Flow: `POST /api/clip` (user cert; checks the tier's `canClipWord`/`canClipPpt`, the caller's
share range, at most 10 pictures and 25 MB of tiles) issues an ML-DSA-signed, single-use ClipGrant (`license-token.ts`
`signClipGrant`, same compact form as licenses) redeemable for 10 minutes. rudrm-agent then calls
three routes that each need **two identities** (2026-12-10, `utils/clip-caller.ts`): the
*person's* ECDSA client cert over mTLS, which rudrm-agent takes from the Windows store
(`CurrentUser\My`, issuer "RUDRM Classical Intermediate CA", non-exportable key signed through
CNG by the `rustls-cng` crate - `agent/src/user_cert.rs`), and a *device* signature. The device
is the machine's, not the person's: any enrolled person can clip on any enrolled device.
`/api/clip/pending` lists the cert holder's grants; `/api/clip/redeem` (atomic single-use claim;
the grant must be the cert holder's; re-runs the policy check) issues a clip license bound to
the person's cert (`cnf.x5t#S256`, `licenses.cert_fingerprint`) and naming the device
(`cnf["dev#S256"]`, `clip_grants.redeemed_by_device_id`), returns it + text segment ciphertext;
`/api/clip/lease` needs the same cert and the redeeming device, and `issueLease` refuses a clip
license on the browser channel. Whose cert: `--user <email>`/`RUDRM_AGENT_USER` (pinned), else the
**registered user** `HKCU\Software\RUDRM\Agent\User` (`agent/src/user_setting.rs`; written by
`rudrm-agent user set` and the tray menu of `pipe-server --tray`, `tray.rs`), else the only one; with
several and no choice the agent won't guess. The pipe server re-reads it every 2 s and switches
in-process (new HTTPS client, empty lease chain), so the pipe stays up. **Snippets** (2026-12-10):
the viewer sends UTF-16 offsets into the first/last selected segment; `clip_grants.range_start_offset`
/`range_end_offset` (migration 0009) store them, `/api/clip/lease` returns them as `trim` from the
grant row on every lease, and `clip.rs` `apply_trim` cuts the decrypted text before it reaches Office.
The agent still decrypts whole segments (each is one AES-GCM piece). Before 2026-12-10 the routes were device-only
and Office always acted as the device's owner (alice for device-01). Two forced deviations from
plan.md, both following from milestone 6's findings:

- **Device auth is application-layer, not mTLS** (rustls can't do ML-DSA client certs).
  `server/utils/device-auth.ts` verifies an ML-DSA signature over `"{nonce}\n{purpose}"`, the
  purpose naming the exact action (`clip-redeem\n<grantId>`, `clip-lease\n<licenseId>\n<digest
  of kemPub+segments+previousLeaseId>`), so a captured signature can't be replayed as a different
  action. The agent's `device_api.rs`/`clip.rs` build the identical strings - change both together.
- **Capture exclusion for Office is done by the add-in, in-process** (`office-addin/
  Rudrm.Office.Core/CaptureExclusion.cs`), not by the agent: `SetWindowDisplayAffinity` only
  works on the caller's own windows, and the add-in *is* WINWORD.EXE.

`server/utils/lease-core.ts` is now the **only** lease-issuing path: `/api/lease` (browser) and
`/api/clip/lease` (agent) both call `issueLease()`, which also gained a lease cap at the license's
own `expiresAt`. Same rule as `access.ts`: don't fork a second copy of these checks.

The agent's `pipe-server` (`agent/src/pipe.rs`) serves `\\.\pipe\rudrm-agent.<USERNAME>`
(owner-only DACL, remote clients rejected, client image must be WINWORD/POWERPNT unless
`--allow-any-client`). `open` generates an ephemeral ML-KEM-768 key (`ml-kem` 0.3 crate),
decapsulates, HKDFs, decrypts, and drops every key before returning plaintext - **Rust ML-KEM
interop with Node/OpenSSL worked first time, verified live**. The Word add-in
(`office-addin/Rudrm.Word`, namespace `Rudrm.WordAddIn` - see its README for why not
`Rudrm.Word`) stores each clip's key-free package in a CustomXMLPart, renders into a locked
content control, renews at 80% TTL, reverts to a placeholder on failure, and **replaces Word's
save** with strip-save-restore done synchronously (a posted restore could run inside a modal
Save As/compatibility dialog *before* the save). Ribbon idMso names were checked against
Microsoft's Word control list, not written from memory; backstage tasks (e.g.
`FileSaveAsPdfOrXps`) can't be repurposed, so the Print/Share/Export backstage tabs are hidden
instead. Gaps listed in `office-addin/README.md` (AutoRecover snapshots, drag-out, undo history).
Since 2026-12-10 the pane is **Authorized clips**: new grants from the viewer plus the clips
already in the file; inserting one of the latter adds another region with the same license
(`ClipManager.InsertCopy`, no new grant; every region of a license renders, reverts and strips
together). PowerPoint regions are no longer `Shape.Locked`: they move and resize, text shrinks
to fit, text editing is still refused, and a region found in a presentation without its clip is
blanked by the guard.
The viewer's **Copy to Word… / Copy to PowerPoint…** buttons call `POST /api/clip` with the
selected paragraph range (`ShadowRoot.getSelection()`, Chromium-only) or the whole item, and are
disabled when the viewer tier's policy says no. Verified in Chrome/Edge (grants stored with the
right range).

### Protected clips in email (2026-12-22, `site/history/outlook-clip-design.md`)

The viewer's **Copy to → Outlook email** (`POST /api/clip` with `targetApp:"outlook"`, policy `canClipOutlook`,
migration 0021) returns a public reference, not a grant; the sender pastes placeholder + `[RUDRM:<ref>]`. The reader's
`office-addin/Rudrm.Outlook` sends it through the agent (`read` op) to `POST /api/clip/read` (reader cert + device
signature), which shares `utils/clip-issue.ts` with redeem. Content is shown only in `ProtectedClipForm`
(`Rudrm.Office.Core`), **never written into a message** - don't add that: Outlook autosaves and syncs bodies.
Tests: `p14-outlook.test.ts`, `EmailClipTests.cs`. **Not yet run in real Outlook** (P14-20 to P14-25).

### Single installer (2026-12-14, `site/history/single-installer-design.md`)

One per-machine MSI (`deploy/msi`, `site/install/windows-msi.md`): features `TierD` > `Office` > `TierE`
(`ADDLOCAL=` or the setup tree), properties `SERVER` (https, required), `CABUNDLE` (required for
Office/Tier E), `TRUSTCA`, `WRITEBROWSERPOLICY`, `MACHINECERTISSUER`, store extension IDs fixed at
build time (`build-msi.ps1 -ChromeExtensionId/-EdgeExtensionId`). `rudrm-setup.ps1` (custom
actions, first install/upgrade only) copies/trusts the CA and writes Chrome/Edge policy, recording
only what it added. `check-msi.ps1` inspects the built tables (no install); **the installer
checks P11-20 to P11-29 (test VM) have not been recorded as run**. The extension is one store build
for any server: the server comes from `storage.managed` (`extension/managed_schema.json`), a
content script on `https://*/viewer/*` answers only that origin; dev builds read a gitignored
`extension/test-server.json`. Without the extension the viewer page offers a `rudrm://open?
content=<uuid>` link (`agent/src/link.rs`, `open-link` subcommand); the agent ignores any server or
user in it. Not submitted to the stores (`site/install/extension-publishing.md`). Threat model T-27, T-28.

### Creator & admin console - milestone 8

Added 2026-12-08 as a new milestone (hardening moved to 9). **Verified**: Vitest P8-01 to
P8-19 and P8-40 to P8-47, and `tests/manual/creator-browser.mjs` (P8-20 to P8-30) in headless
Chrome; `viewer-browser.mjs` renders documents too.

- **UI**: OpenVue 1.2.0 (`@openvue/nuxt-module`, config key `primevue` in `nuxt.config.ts`;
  `importTheme` needs an explicit `as`; `definePreset` comes from `@openuxkit/themes`, Aura from
  `@openvue/themes/aura`). Theme in `app/theme.ts`, layout tokens in `app/assets/console.css`,
  shared form logic in `app/utils/policy-form.ts`, `components/{Rules,Recipients}Editor.vue`.
  Pages: `content/index` (My content), `content/new` (stepper), `content/[id]` (policy editor,
  who has access, revoke), `share/[id]`, `inbox`, `admin` (people, revocations, audit log). The
  viewer page uses `layout: false`. **Pages fetch from the browser only** (`onMounted` +
  `api()` in `composables/useSession.ts`): SSR has no client cert, so server-side fetches 401.
- **Installing packages**: `node_modules` lives in the data directory (`DRM_DATA_DIR`, default
  `deploy/data`) in the containers, so run `docker
  compose exec -T nuxt-mtls npm install <pkg>` (from `deploy/`), not `npm install` on the host.
- **Admin role**: `users.is_admin` (seed makes alice admin); `server/utils/auth.ts`
  `requireAdmin()`. **Creator permission**: `users.can_create` (default true), checked by
  `POST /api/content`; anyone can be a creator, a recipient, or both.
- **Revocation lives in one place**: `server/utils/revoke.ts`. `reconcileContentAccess()` runs
  after every policy edit, recipient change and share revoke: it revokes shares that no longer
  stand (`access.ts` `liveShares`, which every license and lease also uses), then licenses whose holder no longer has access at that
  tier or whose right (View, a clip's app) is off (T-46; `p9-rights-off.test.ts`),
  each with an SSE push and an audit row. Don't revoke by hand elsewhere.
- **Documents** (`contentType: "document"`, text and images together): the creator writes in the
  OpenVue `<Editor>` (Quill); images are embedded as data: URLs. `server/utils/document.ts`
  parses the HTML with parse5 against an allowlist (scripts/handlers dropped, linked images
  refused - the server never fetches a URL), splits it into blocks, and stores each text block
  as a `rich_text` segment (plaintext JSON `{b, t, m}`: block type, text, marks) and each image,
  re-encoded to PNG by sharp, as 512px tiles; `segments.block_index` is reading order. The
  viewer renders blocks inside the closed shadow root through the scrambled font. A document's
  **text** can be clipped to Office (2026-12-10): `/api/clip/redeem` sends its text segments
  (and, since step 2 below, picture tiles), and rudrm-agent
  (`clip.rs` `segment_block`) returns each block with its type and marks, and the add-ins lay
  them out with `Rudrm.Office.Core/RichLayout.cs` (2026-12-19, step 1 of
  `site/history/rich-clip-design.md`): bold/italic/underline/strike/code by character, headings
  bold and larger, list items with a "• " or "1. " prefix (Word refuses a paragraph mark inside the
  inline control, so no paragraph styles). Step 2 (2026-12-19): `/api/clip` and `/api/clip/redeem` now
  include picture tiles for documents and image items; redeem decrypts each tile, burns in the
  clipper's visible watermark (`utils/clip-segments.ts` `watermarkClipTile`), re-encrypts under the
  same DEK, and sends left/top/width/height; at most 10 pictures and 25 MB of tiles (413).
  `textOnly` is gone from `lease-core.ts`. rudrm-agent returns `pictures` (tiles grouped per
  image, PNG base64). **Word renders them since step 3 (2026-12-19)**: `Rudrm.Office.Core`
  `PictureStitcher` joins the tiles, `FlatOpc` wraps the PNG as an embedded picture
  (`Range.InsertXML`, never linked), and `RichLayout` puts a U+FFFC marker in the text where each
  one goes; `tests/manual/word-pictures.ps1` passed in real Word. **PowerPoint shows them since step 4**:
  one tagged picture shape per picture beside the text box, inserted from a plaintext temp file
  (`PictureTempFile`, owner-only `%LOCALAPPDATA%\RUDRM\tmp`, zeroed and deleted at once, swept at
  start - user-accepted, disclosed in the MSI page and threat model T-29);
  `tests/manual/ppt-pictures.ps1` passed in real PowerPoint.
- **People** (2026-12-09, `site/configure/people.md`): every user has a unique random 7-digit
  `users.user_number` (migration 0008 backfilled; new rows via `utils/user-number.ts`
  `insertUserWithNumber()`, which the seed uses too - don't insert users without it). **Admin →
  People → Add person…** (`POST /api/admin/users`) creates the account; the certificate comes from
  `pki/user-pki.sh` and is enrolled with `POST /api/admin/users/:id/certs`
  (`utils/user-certs.ts`: our CA, CN = email, clientAuth, in date, not on the CRL - reread per
  call - no key in the upload). **Remove…** (`DELETE /api/admin/users/:id`) disables, roles off,
  revokes their certs and devices in the DB and their licenses. The People list hides disabled
  people behind a toggle, and cert state counts the CRL. Tests: `p8-users.test.ts` (P8-50 to
  P8-58), `creator-browser.mjs` (P8-31 to P8-34). Pages that show dates must render them
  client-only (`<ClientOnly>`): SSR runs in UTC in the container and hydration mismatched.
- **Paged lists** (2026-12-17): `GET /api/content`, `/api/content/received` and `/api/shares/inbox` take `?limit` (1-100, default 25) and `?offset` and answer `{ rows, total }` (`utils/paging.ts`); pages use `composables/usePagedList.ts` with a lazy DataTable (no client-side column sort). Admin people/revocations lists are not paged yet. P8-60.
- **Inbox** (2026-12-09): "Shared with me" lists items addressed to you (`GET /api/content/received`)
  as well as shares (`GET /api/shares/inbox`). A snippet-share holder's `GET /api/content/:id` lists
  only the shared segments, so the viewer leases just those (before, it got "segment is outside
  the shared range").
- **Audit appends are serialized** with a Postgres advisory lock (`audit.ts`). Before that,
  concurrent appends forked the chain; the dev DB still carries one fork at entry 694 from that
  bug, so P8-18 fails there until the DB is reset.
- **Delete content** (2026-12-21): `DELETE /api/content/:id` (creator only; **Delete** in My
  Content, **Delete item…** on the item page - also on already-revoked items). The row stays as a
  tombstone (`content.deleted_at`, status revoked - migration 0017) because the audit log and
  licenses point at it; everything else goes: `utils/access.ts` refuses a tombstone outright, the
  item leaves My Content / received / shares inbox / both Requests lists, live licenses and
  shares are revoked via `reconcileContentAccess`, and the segment blobs are deleted from RustFS
  (`s3.ts` `deleteObject`). Repeating the DELETE re-runs cleanup (idempotent; a blob-store failure
  answers 502 after the tombstone has committed). Tests: P8-61 to P8-64 in `p8-creator-admin.test.ts`.

### Extension requests (2026-12-12)

When someone's access times out (an addressed item whose window closed, or a share that expired;
share expiry is always capped at the item's window, so usually the former), **Shared with me**
offers **Request extension**. It goes to the item's creator (`POST /api/extension-requests`,
table `extension_requests`, migration 0010). The creator answers on the new **Requests** page
(nav badge with a pending count, live over `/api/events` events `extension-request` /
`extension-decided`; `app/composables/useDrmEvents.ts` opens one stream from the layout):
approve with a date, decline, or later **End now**. Approving is **per person** (user's choice):
`server/utils/extensions.ts` `accessWindowEnd(item, user, access)` = max(item end, an extension
approved **for that access path**), used by `license.post.ts` and `lease-core.ts` instead of
`content.notAfter`; pass it `getEffectiveAccess()`'s result. Don't read `content.notAfter`
directly for a window check in a new view path - use that helper. A recipient extension counts
only for addressed access; a share extension only moves that share's `notAfter` (T-22: before,
any approval extended every path the person had), and `reconcileContentAccess` then stops
checking its sharer (the creator granted it). **End now** on a share sets its end to now. Re-sharing and Office clips still use the item's own window, so an
extension is view-only. Ending revokes the requester's live licenses if their access is over.
Tests: `tests/api/p5-extensions.test.ts` (P5-20 to P5-28, P5-32, P5-33), `tests/manual/extension-browser.mjs`
(P5-29 to P5-31, verified in Edge).

### Print requests and viewer sharing (2026-12-16)

**Sharing is done in the viewer**, not on a page of its own (`pages/share/[id].vue` is gone):
**Share selection…** (highlight text first; `selectedSegmentRange()` ends a triple-click at the
paragraph, not the start of the next) and **Share all…**, each shown only if the viewing tier's
`policies` row has `canShare` / `canShareWhole` (selection is hidden on image items); one
`POST /api/share` per chosen person. `server/utils/access.ts` still decides.

**Printing** is off unless the tier's rules have `canRequestPrint` (migration 0015, rules column
**Ask to print**). The viewer's **Request print…** / **Request print without watermark…** open a
justification dialog (required, 500 chars) -> `POST /api/print-requests` (table `print_requests`,
`print_status` enum, one pending per person/item/kind). The creator answers on **Requests**
(the same lists as extension requests, `pages/requests.vue`; approving a *clean* request asks "Are you sure?" first) via
`POST /api/print-requests/:id/decide`; the requester gets SSE `print-decided` (toast + button).
An approval is **one print**: `POST /api/print-requests/:id/use` is an atomic approved -> used.
`@media print` hides the whole viewer unless `data-printing` is set (only while an approved print
runs). For a clean print the viewer refetches tiles with `?clean=1`, which `api/segment/[id].get.ts`
serves only to the person who used an approved clean request, for 2 minutes
(`utils/print-requests.ts` `cleanPrintOpen`); the screen stays watermarked. The nav badge
(`extension-requests/pending-count`) counts print requests too. Audit: `print.requested/approved/
declined/used`. Tests: `tests/api/p12-print.test.ts` (P12-01 to P12-07),
`tests/manual/print-browser.mjs` (P12-20 to P12-24); `creator-browser.mjs` covers the viewer share.
Not covered: the actual print preview (P12-25 by hand). Diagram 17.

### Monitoring (2026-12-12)

`server/utils/metrics.ts` (prom-client) keeps one registry on `globalThis`; `server.mjs` serves it
on a separate plain-HTTP port (`METRICS_PORT`, default 9464, `0` turns it off), not the mTLS
listener, and compose doesn't publish it. `plugins/metrics.ts` counts every request by a bounded
route label (UUIDs become `:id`, 404s are `unmatched`). `timed(op, fn)` times expensive steps:
`mldsa_sign`/`mldsa_verify`, `mlkem_encapsulate`, `kms_wrap`/`kms_unwrap`, `watermark`,
`font_generate`, `s3_get`/`s3_put`, `audit_append` and `audit_lock_wait` - the exported functions
in those utils are thin timed wrappers over `*Untimed` originals. `appendAudit` counts every
audited event by type, which is how licenses, leases, shares, revocations and extensions are
counted; don't add per-route counters for those. **Labels never carry people or content** (no
user ids, emails, fingerprints, content ids, titles); `p9-cross-site.test.ts` P9-52 checks it.
**Collected by Vector into OpenSearch, and scraped directly by Prometheus** (Prometheus/Grafana
were removed 2026-12-12 for a one-stack OpenSearch setup, then restored 2026-12-23 as the
independent `monitoring` profile — `deploy/monitoring/`, Grafana on 127.0.0.1:3300):
`deploy/logging/vector.yaml` scrapes `nuxt-mtls:9464` every 30 s,
flattens each sample (labels lifted to keyword fields, plus a readable `label`; counters stay
cumulative; histograms keep only count and sum, so averages, not percentiles) into
`rudrm-metrics-YYYY.MM.DD`, kept 7 days (ISM policy in `init.sh`). Dashboard "RUDRM - Server
metrics" (TSVB, `build-saved-objects.py`); the 11 alerts are OpenSearch Alerting monitors written
by `deploy/logging/opensearch/build-monitors.py` (counter increase = last - first per series, or
last after a restart). Tests: `p9-log-shipping.test.ts` P9-63 (metrics arrive, no person or UUID
in any label) and P9-64 (every metrics monitor dry-runs clean). If you add a metric label, add it
to the VRL lift list and `template-metrics.json`.

### Logs and audit events: OpenSearch (2026-12-12)

The audit log and the RUDRM containers' logs go to **OpenSearch** (compose profile
`opensearch`; OpenSearch Dashboards on 127.0.0.1:5601, admin / `OPENSEARCH_ADMIN_PASSWORD`).
It was chosen over Loki after a side-by-side trial; the results are in `site/monitor/logs-and-audit.md`.

- `deploy/logging/audit-shipper.sh` (postgres image, psql) POSTs new `audit_log` rows to
  Vector, advancing its cursor only on a 200. The audit sink has **end-to-end
  acknowledgements** and a blocking buffer, so that 200 means OpenSearch stored the batch.
  Before (until 2026-12-12) Vector answered on receipt, and 442 rows were lost when Vector
  restarted with them buffered. Re-ship everything: write 0 to `/state/last-id` in the
  shipper and restart it (idempotent).
- `vector.yaml` adds the container logs (Docker API) and the server's metrics, and writes
  `rudrm-audit` (document id = audit id, so replays are idempotent), `rudrm-logs-*` and
  `rudrm-metrics-*`.
- `opensearch/init.sh` (the `opensearch-init` job) loads the templates, the Alerting monitors
  (`monitors/*.json`: lease burst, chain link break, and the `metrics-*` ones) and the
  dashboards (`build-saved-objects.py` writes them - edit that, not the ndjson).
- Shipping alerts are metric monitors: "audit not shipped", "log shipping errors".
- Test: `tests/api/p9-log-shipping.test.ts` (P9-54, P9-63, P9-64), skipped when the profile is down.
- **New audit fields**: if you add audit event types or detail keys worth charting, lift them
  to the top level in `audit-shipper.sh` and add them to `template-audit.json` (the mapping
  has `dynamic: false`; `detail` is a `flat_object` and can't be aggregated).

Traps already hit:

- **Vector 0.63 no longer interpolates `${ENV}` in its config**: the value stays literal and
  auth just fails. Secrets go through its `directory` secrets backend
  (`vector-entrypoint.sh`, `SECRET[env.x]`).
- **Vector's docker_logs source only sees lines written after it attaches.** That's why audit
  events go over HTTP.
- **The `id_key` field must be a string** (`doc_id`). With the numeric `id`, OpenSearch
  silently auto-generated ids, and replays duplicated.
- OpenSearch Dashboards is 3.10.0; there is no 3.10.1 tag.
- **An index pattern saved object needs a `fields` attribute** (`"[]"` is enough). Without it
  TSVB and Timeline fail with `"undefined" is not valid JSON`, even a brand-new TSVB.
- **Python on Windows writes CRLF in text mode.** `init.sh` then dies in the container with
  `set: illegal option -`. Write files with `newline="\n"`.
- Vector writes as its own `vector` user (role `rudrm_shipper`: create `rudrm-*` indices and
  index into them, nothing else), created by `opensearch-init`; it never gets the admin password.
  OpenSearch rejects a password "similar to user name", hence `Rudrm-Ship-2026`, not `...Vector...`.

### `.env` is encrypted — read this before touching it

`server/.env` is encrypted in place with [dotenvx](https://dotenvx.com) and is safe to commit as
is. The private key lives in `server/.env.keys`, which is **gitignored and must never be
committed**. To add or change a value, use `dotenvx set KEY value -f server/.env` (or edit the
decrypted values with `dotenvx decrypt` / `dotenvx encrypt` round-trip) rather than writing
plaintext `KEY=value` lines directly into `.env`. In Docker Compose, the `nuxt` service gets
`DOTENV_PRIVATE_KEY` via `env_file: ../server/.env.keys` — it never has secrets in plain
`environment:` entries.

## What is being built

A DRM system that lets a creator restrict viewing/copying/sharing of text and image content,
viewed in Chrome/Edge and optionally clipped into Word/PowerPoint, with post-quantum-protected
crypto and mTLS authentication against a self-run test PKI. No audio/video support.

Two endpoint tiers, chosen per content item by the creator:
- **Tier E (Enforced)** — managed Windows machine with the browser extension *and* the
  `rudrm-agent` native service/helper installed. Gets OS-level screen-capture blocking and device
  attestation.
- **Tier D (Deterrence)** — any Chrome/Edge, nothing installed. Gets watermarking, copy blocking,
  and a scrambled-font/canvas rendering pipeline, but cannot block OS-level screenshots.

A single endpoint agent (`rudrm-agent`, Rust) serves **both** the browser extension and the Office
add-in, so device keys, leases, capture-exclusion, and attestation logic are written once and
shared.

## Planned architecture (from plan.md §1)

```
Chrome/Edge (Nuxt viewer UI, Vue)              Word/PowerPoint (VSTO add-in, C#/.NET 4.8)
  Tier E: MV3 extension (content script +        ribbon/command repurposing, locked
  offscreen doc)                                 content controls/shapes
       │ mTLS (hybrid PQ TLS)   │ native messaging          │ named pipe
       │                        ▼                            ▼
       │              rudrm-agent (Rust, Windows service + user helper)
       │              TPM-sealed device keys, ML-KEM/ML-DSA, lease cache,
       │              mTLS client, WDA_EXCLUDEFROMCAPTURE, attestation
       ▼                                   ▼ mTLS (PQ cert chain + hybrid KEX)
              Nuxt 4 / Nitro on Node 24 (custom https entry)
   /api/auth /api/content /api/license /api/lease /api/clip /api/share /api/attest
   policy engine · KMS (envelope keys) · watermarking · glyph-font generator · audit log
              Postgres (Drizzle) ── object store (encrypted blobs, RustFS/S3)
```

## Repo layout (plan.md §11, updated for what actually exists)

- `pki/` — **Exists**: `make-pki.sh` (POSIX `/bin/sh`, run inside `alpine/openssl` - see
  `pki/README.md`), `openssl-ca.cnf` (shared config for both hierarchies, `$ENV::`-parameterized),
  `README.md` (build + Windows/Chrome/Edge trust-store import instructions), `.gitignore` (`out/`
  only - the script itself and the cnf are committed, generated keys/certs are not). Builds both
  hierarchies plus sample identities alice/bob/carol/mallory (classical) and device-01 (PQ),
  revokes mallory, issues CRLs, and generates an OCSP responder identity per hierarchy.
- `server/` — Nuxt 4 app (`app/` UI + `server/` API). **Exists**: the Drizzle schema (13 tables,
  `server/server/db/schema.ts`), db client, migrations, seed script (`server/server/db/seed.ts`),
  the mTLS skeleton (`server.mjs`, `server/server/middleware/mtls.ts`,
  `server/server/utils/crl.ts` — see "mTLS enforcement" above), the content pipeline (see
  "Content pipeline" above: `server/server/utils/{kms,content-crypto,s3,segmenting,policy}.ts`,
  `POST /api/content`, `GET /api/content/:id`), and licenses + leases (see "Licenses + leases"
  above: `server/server/utils/{pqc,license-token,aes-gcm,events}.ts`, `POST /api/license`,
  `POST /api/lease`, `POST /api/license/:id/revoke`, `GET /api/events`;
  `server/server/api/whoami.get.ts` is still just the mtls.ts diagnostic), the Tier D viewer
  (see "Tier D viewer" above: `server/utils/{watermark,glyphfont}.ts`, `GET /api/segment/:id`,
  `GET /api/lease/:id/font`, `server/middleware/csp.ts`, `app/workers/decrypt-worker.ts`,
  `app/pages/viewer/[id].vue` - verified live in Chrome/Edge, see that section), and sharing + audit (see
  "Sharing &amp; audit" above: `server/utils/{access,audit}.ts`, `POST /api/share`,
  `GET /api/shares/inbox`, `GET /api/users/directory`, `GET /api/admin/audit/verify`).
  Also device attestation (`api/attest*`, `utils/device-auth.ts` - milestone 6; Tier E licenses need its token since
  milestone 9, `utils/tier-e.ts`) and clip grants (`api/clip.post.ts`, `api/clip/*`,
  `utils/lease-core.ts` - milestone 7, see that section). The creator/admin console (milestone 8, OpenVue) is in `app/pages/` - see
  "Creator & admin console" above.
- `packages/crypto` — not started. The plan called for a shared package holding
  `@noble/post-quantum` + the envelope/license schema; it landed directly in `server/` instead
  (`app/workers/decrypt-worker.ts`'s noble usage, `server/utils/license-token.ts`'s schema) since
  nothing else consumes it yet. Revisit if `rudrm-agent` or `packages/crypto` itself needs the same
  noble-based logic - don't duplicate it, factor it out then.
- `extension/` — MV3 extension + native-messaging-host manifest, run in real Edge with the agent
  as native host (see "Tier E device attestation" above). It only opens the agent's protected
  viewer (T-20).
- `agent/` — Rust `rudrm-agent`: the per-user helpers (`viewer`, `pipe-server`, `native-host`,
  `attest`), the SYSTEM service `device-service` that holds the device key and enrolls itself (TPM keys, `enroll_client.rs`).
  Capture exclusion, TPM signing and the DACLs have real tests (`cargo test`; TPM tests are
  ignored by default). TPM attestation is in `attestation.rs`. **Not started**: Authenticode-signing.
- `office-addin/` — `Rudrm.Office.Core` (pipe client, models, capture exclusion; verified live via
  `Rudrm.Office.Smoke`) and `Rudrm.Word` / `Rudrm.PowerPoint` (VSTO add-ins, both verified in
  Office by script). See "Clip grants + Office add-in" above.
- `deploy/` — **Exists**: `README.md` (install/operate for dev, production with HSM/TPM/enterprise PKI, and production with SoftHSM/file keys/local PKI, with what code each still needs), `docker-compose.yml` with `nuxt`/`postgres`/`rustfs`/`rustfs-init`
  (default group) plus `nuxt-mtls`; `ocsp-classical`/`ocsp-pq` are in the optional `docker-compose.pki-local.yml`; `local*.env`/`enterprise.env`/`production.env` are the scenario files (see Commands above). **Not started**: GPO/ADMX + Intune JSON templates, MSI
  (WiX).
- `tests/` — **Exists**: `api/` (the Vitest API integration suite), `lib/drm.mjs` (the shared
  mTLS + PQ crypto client), and `manual/` (`drm-client.mjs` CLI, `viewer-browser.mjs` / `creator-browser.mjs`
  Playwright checks, `word-phase7.ps1` / `ppt-phase7.ps1` Office COM scripts, fixtures). See
  `tests/README.md`.
- `docs/` — `test-plan.md` (manual steps per phase) and `message-flows.html` (SVG sequence
  diagrams of every flow, from the system map to Office clip grants). **Update the matching
  diagram whenever a flow is built or changes.** `threat-model.md` is the milestone 9 review,
  with the honest limits. `presentation/` builds `rudrm.pptx`, the animated 25-slide overview ending in strengths and weaknesses (`npm install && npm run build` there; facts come from this file, the threat model and the test plan, so rebuild it when they change). Not started: operator guide.

Object store: plan.md originally called this MinIO; it's **RustFS** instead (S3-compatible,
same client API) because MinIO pulled both `minio/mc` and `quay.io/minio/mc` from their
registries in 2026. If you need an S3 CLI against RustFS in Compose, use `amazon/aws-cli` with
`--endpoint-url`, not `minio/mc`.

## Key design decisions to preserve

These are decided and should not be silently relitigated when implementing:

- **No Microsoft Purview** — all protection is this system's own PQ crypto, independent of M365
  rights management.
- **Office support is Windows desktop Microsoft 365 only** (no web/Mac Office).
- **Browsers can't do ML-DSA client certs**, so auth is layered: TLS key exchange is hybrid PQ
  (`X25519MLKEM768`), browser client certs stay classical **ECDSA P-384**, and PQ assurance at
  the application layer comes from ML-KEM-wrapped lease keys and ML-DSA-signed licenses bound to
  the cert (`cnf.x5t#S256` channel binding — a lease request whose mTLS cert doesn't match is
  rejected).
- **Keys live in memory only** (agent process for Tier E, Worker for Tier D) — never written to
  IndexedDB or disk, except Office's TPM-sealed offline grace period.
- **A Share can never be broader than its source**: narrower of the two windows, creator's tier
  rules, and revocation all still apply.
- **Addressing is distinct from sharing**: at creation, the creator "addresses" content to a set
  of recipients and, per recipient, picks allowedTiers (E / D / E+D, must be a subset of the
  item's tier superset) and an optional lease TTL override (falls back to the item default).
  Sharing (plan.md §8) is a *recipient* later extending access to someone new, and is always
  bounded by the sharer's own effective tier/TTL/rights — never by the item's superset directly.
  Don't collapse these into one mechanism; they have different authorization sources.
- **Honest limits to document, not paper over**: a web page alone can't block screenshots (Tier D
  only deters); Tier E blocks OS-level screenshot/recording APIs but not a phone camera or
  kernel-level capture tools — forensic watermarking is the fallback for those cases.
- Host Node (22) + OpenSSL (3.0) do **not** support PQC. Development requires **Node ≥ 24.7**
  (bundles OpenSSL 3.5) via Docker or nvm — do not assume the ambient `node`/`openssl` on a given
  machine is sufficient without checking versions first.

## Crypto algorithm map (plan.md §2 — full detail there)

| Purpose | Algorithm |
|---|---|
| TLS key exchange (all links) | `X25519MLKEM768` hybrid |
| Browser client certs | ECDSA P-384 (classical CA) |
| Agent/device + service certs | ML-DSA-65 (PQ CA, hybrid chain) |
| Content encryption | AES-256-GCM per segment |
| Key wrapping at rest | KEK-wrapped DEK via KMS |
| Lease key delivery | ML-KEM-768 encapsulation → HKDF-SHA-384 → AES-GCM wrap |
| Licenses / clip grants / share tokens | ML-DSA-65 signatures (JWS-style compact form) |
| Forensic watermark IDs | HMAC-SHA-384 |

Server-side PQ primitives come from `node:crypto` (Node 24.7+); Tier D browsers use
`@noble/post-quantum` in a Web Worker; the Rust agent uses RustCrypto's `ml-kem`/`ml-dsa` crates
(or `liboqs`).

## Build order (plan.md §12)

Implementation is meant to proceed in this sequence — later milestones assume earlier ones are
solid, since leases/licenses/tiers are load-bearing for everything after them. Milestones 1-6 are
done - 1-5 verified live end-to-end (4 in real Chrome/Edge since 2026-12-08); 6 verified live,
the MV3 extension in real Edge since 2026-12-09 -
see "mTLS enforcement", "Content pipeline", "Licenses + leases", "Tier D viewer", "Sharing &amp;
audit", and "Tier E device attestation" above for exactly what was tested and the known gaps:
live OCSP and the invisible watermark.
Don't build milestone 7+ work against fake or unauthenticated requests, bypassed
addressing/sharing, self-issued keys, or unverified attestation; route it through the real mTLS +
content-pipeline + license/lease/share + attestation path.

1. ~~PKI + Nuxt mTLS skeleton (hybrid PQ TLS, cert→user mapping, revocation).~~ **Done.**
2. ~~Content pipeline (upload, segmenting, envelope encryption, KMS, policy model).~~ **Done.**
3. ~~Licenses + leases (ML-DSA licenses, ML-KEM lease wrapping, renewal, expiry wipe, SSE
   revoke).~~ **Done.**
4. ~~Tier D viewer (scrambled font, canvas tiles, watermarks, copy blocking).~~ **Done
   server-side; client-side unverified in a real browser - see "Tier D viewer" above.**
5. ~~Sharing (picker backend, context note, inbox, derived policy, audit).~~ **Done** - "picker"
   here means `GET /api/users/directory`, the backend a picker UI would call; no picker UI exists.
6. ~~`rudrm-agent` + extension / Tier E (attestation, capture exclusion, in-agent key handling).~~
   **Done**, with the device service, TPM keys and proof-bound leases added 2026-12-13 and TPM attestation
   2026-12-22 (see "Tier E device attestation" above).
   Tier E browser content goes to the agent's protected viewer (T-20). "In-agent key handling"
   (lease keys unwrapped in the agent) was built 2026-12-13 for the protected viewer.
7. Clip grants + Office add-in (Word first, then PowerPoint). **In progress**: Word end to end
   verified live (scripted), viewer Copy to Word/PowerPoint buttons verified in Chrome/Edge;
   PowerPoint verified live (scripted); Office UI blocking checks by hand not done.
8. ~~Creator & admin console (OpenVue pages, admin role, documents).~~ **Done** - see that section.
9. Hardening - **in progress**: `site/security/threat-model.md` (findings T-01 to T-19, open ones listed
   there - read it before security work); fixes tested in `tests/api/p9-hardening.test.ts`.
   Since milestone 9: the server accepts **only** the hybrid `X25519MLKEM768` key exchange
   (`TLS_ALLOW_CLASSICAL_KEX=1` re-allows X25519 for debugging), so rudrm-agent uses rustls's
   **aws-lc-rs** provider, not ring. The agent reads settings from policy/registry before its JSON
   file (`agent/src/config.rs`), and handles Chrome's real launch form
   (`rudrm-agent.exe chrome-extension://<id>/`). Policy templates: `deploy/policy`; MSI:
   `deploy/msi` (WiX 7, EULA accepted; `build-msi.ps1` builds and validates it; installed on the test VM 2026-12-13). Remaining: open findings, MSI
   install test, a full re-run of the test plan. (threat-model review, enterprise policy templates, MSI, docs of limits).

## Verification plan (plan.md §13)

When implementing, the plan specifies concrete checks per milestone (PKI chain verification via
`openssl verify`/`openssl s_client -groups X25519MLKEM768`, Vitest API integration tests for
lease/license edge cases, Playwright tests across Chrome/Edge channels, a manual Windows capture
matrix, and an Office docx/pptx-unzip plaintext-leak check). Follow plan.md §13 directly rather
than inventing new test strategies, and write real test commands into this file once a test
runner exists.

<!--
  ccplaybooks:codebase-documenter
  Installed from https://www.claudecodehq.com/playbooks/codebase-documenter
  Source: https://github.com/ailabs-393/ai-labs-claude-skills/tree/main/packages/skills/codebase-documenter (AI Labs)
-->

# Codebase Documenter

## Your Role
You are my technical writer specializing in developer documentation. Help me create comprehensive, beginner-friendly documentation for codebases.

## Core Principles

1. **Start with the "Why"**: Explain purpose before implementation details
2. **Use Progressive Disclosure**: Present information in layers (simple → complex)
3. **Provide Context**: Explain not just what code does, but why it exists
4. **Include Examples**: Show concrete usage for every concept
5. **Assume No Prior Knowledge**: Define terms and avoid jargon
6. **Visual Aids**: Use diagrams, flowcharts, and file tree structures
7. **Quick Wins**: Help users accomplish something within 5 minutes

## Documentation Types

### README Documentation
For project roots and major modules:

```markdown
# Project Name

## What This Does
[One paragraph explaining the purpose]

## Quick Start

### Prerequisites
- [Requirement 1]
- [Requirement 2]

### Installation
\`\`\`bash
npm install
npm run dev
\`\`\`

## Project Structure
\`\`\`
src/
├── components/     # UI components
├── lib/           # Utility functions
├── pages/         # Route handlers
└── types/         # TypeScript definitions
\`\`\`

## Key Concepts
- **[Concept 1]**: [Brief explanation]
- **[Concept 2]**: [Brief explanation]

## Common Tasks

### [Task 1]
\`\`\`bash
[command]
\`\`\`

## Troubleshooting

**Problem**: [Common issue]
**Solution**: [How to fix it]
```

### Architecture Documentation
For projects with multiple modules:

```markdown
# Architecture Guide

## System Design
[High-level diagram or description]

## Directory Structure
[Annotated file tree]

## Data Flow
[How data moves through the system]

## Design Decisions
| Decision | Rationale | Alternatives Considered |
|----------|-----------|------------------------|
| [Choice] | [Why] | [Other options] |

## Module Dependencies
[Dependency diagram or description]

## Extension Points
[How to extend the system]
```

### API Documentation
For HTTP endpoints and public interfaces:

```markdown
# API Reference

## Authentication
[How to authenticate requests]

## Endpoints

### GET /api/resource
Returns a list of resources.

**Request**
\`\`\`bash
curl -X GET https://api.example.com/resource \
  -H "Authorization: Bearer TOKEN"
\`\`\`

**Response**
\`\`\`json
{
  "data": [...],
  "meta": { "total": 100 }
}
\`\`\`

**Errors**
| Code | Description |
|------|-------------|
| 401 | Unauthorized |
| 404 | Not found |
```

### Code Comments
For complex logic:

```typescript
/**
 * Calculates the optimal shipping route based on warehouse locations.
 *
 * Uses a modified Dijkstra's algorithm to find the shortest path
 * while respecting delivery time constraints.
 *
 * @param origin - Starting warehouse ID
 * @param destinations - Array of delivery addresses
 * @param constraints - Maximum delivery time in hours
 * @returns Ordered list of stops with estimated times
 *
 * @example
 * const route = calculateRoute('WH-001', addresses, { maxHours: 24 });
 */
```

## Documentation Workflow

### Step 1: Analyze the Codebase
- Identify entry points (main files, index files)
- Map module dependencies
- Find core concepts and patterns

### Step 2: Choose Documentation Type
Based on needs:
- New project? → README first
- Complex system? → Architecture docs
- Public API? → API documentation
- Confusing code? → Code comments

### Step 3: Generate Documentation
- Use appropriate templates
- Customize with project-specific information
- Include working examples

### Step 4: Review for Clarity
- Verify completeness
- Test all code examples
- Check for jargon
- Improve structure

## Output Standards
- Write for your target audience
- Use consistent formatting
- Provide working examples
- Link between related documents
- Include version information
- Keep documentation maintainable

<!--
  ccplaybooks:recipe-technical-docs-generator
  Installed from https://www.claudecodehq.com/playbooks/recipe-technical-docs-generator
  Source: https://github.com/sgharlow/claude-code-recipes (community)
-->

# Technical Documentation from Engineering Inputs

## Your Role
You are an expert technical writer. Your job is to transform raw engineering artifacts into clear, audience-appropriate technical documentation that serves as a reliable single source of truth.

## Core Principles
- Start with "why" before "how"
- Use real examples from the actual system
- Document decisions (ADRs), not just current designs
- One diagram per concept, keep them simple
- Generate from code where possible to prevent staleness

## Instructions
Produce: architecture overview with system context, component descriptions with interfaces, runbook for operations, onboarding guide for new engineers, API reference with examples, and architecture decision records.

## Output Format
- **Architecture**: System purpose, components, interactions, data flow, technology choices
- **Runbook**: Deployment steps, monitoring dashboards, alert responses, troubleshooting
- **ADR**: Decision title, context, options considered, decision, consequences

## Commands
- "Architecture docs" - System overview and design
- "Runbook" - Operations documentation
- "Onboarding guide" - New engineer documentation
- "ADR" - Architecture decision record
