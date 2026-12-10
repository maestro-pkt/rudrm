# PQ-DRM

A digital-rights-management system for text and images, with post-quantum cryptography and mutual-TLS
authentication against a self-run test PKI. A creator restricts who may view, copy, and share an item.
Readers view it in Chrome or Edge, and can clip it into Word or PowerPoint where an add-in keeps
protecting it. There is no audio or video support.

This repository is the working implementation. `plan.md` is the design source of truth, and
[`CLAUDE.md`](CLAUDE.md) records how each milestone was actually built and verified, including the
deviations from the plan and the known gaps. Read those two before changing a subsystem.

## Two endpoint tiers

A creator picks the allowed tier or tiers per content item.

- Tier E (Enforced) runs on a managed Windows machine with the browser extension and the `drm-agent`
  helper installed. It adds OS-level screen-capture blocking and device attestation. Tier E content is
  shown only inside the agent's own protected viewer window, never in a browser tab.
- Tier D (Deterrence) runs in any Chrome or Edge with nothing installed. It adds watermarking, copy
  blocking, and a scrambled-font canvas rendering pipeline. It cannot block an OS screenshot.

Addressing and sharing are distinct. At creation the creator addresses an item to specific recipients
and picks each recipient's tiers and lease lifetime. A recipient can later share access with someone
new, bounded by the recipient's own tier, window, and rights.

## Architecture

```
Chrome/Edge (Nuxt viewer, Vue)              Word/PowerPoint (VSTO add-in, C#/.NET 4.8)
  Tier E: MV3 extension -> protected viewer   locked content controls, ribbon repurposing
       |  mTLS (hybrid PQ TLS)   | native msg          | named pipe
       |                         v                      v
       |                 drm-agent (Rust, user-session helper)
       |                 device keys, ML-KEM/ML-DSA, capture exclusion, attestation
       v                                   v  mTLS (hybrid KEX)
              Nuxt 4 / Nitro on Node 24 (custom HTTPS entry, server.mjs)
   /api/content /api/license /api/lease /api/clip /api/share /api/attest /api/admin
   policy engine, KMS envelope keys, watermarking, glyph-font generator, audit log
              Postgres (Drizzle)  +  object store (encrypted blobs, RustFS/S3)
```

The sequence diagrams for every flow are in [`docs/message-flows.html`](docs/message-flows.html).

## Repository layout

| Path | What it holds |
|---|---|
| [`pki/`](pki/README.md) | The test PKI build. Two hierarchies (classical ECDSA P-384 and PQ ML-DSA-65), sample identities, CRLs, OCSP responder identities. |
| `server/` | The Nuxt 4 app. `app/` is the Vue UI, `server/` is the Nitro API, the Drizzle schema, mTLS middleware, content pipeline, licenses, leases, viewer, sharing, audit, attestation, and clip grants. Commands are in [`CLAUDE.md`](CLAUDE.md). |
| `deploy/` | `docker-compose.yml` for the dev stack and the mTLS profile, plus policy templates and the WiX MSI. |
| [`agent/`](agent/README.md) | The Rust `drm-agent`: device attestation, capture exclusion, the WebView2 protected viewer, and the named-pipe API for the Office add-ins. User-session helper only. |
| [`extension/`](extension/README.md) | The MV3 browser extension and its native-messaging host manifest. It opens the agent's protected viewer and never relays an attestation token to a page. |
| [`office-addin/`](office-addin/README.md) | The VSTO add-ins for Word and PowerPoint, and the Office-independent core they share. |
| [`tests/`](tests/README.md) | The Vitest API suite, the shared mTLS and PQ-crypto client, and the manual browser and Office scripts. |
| `docs/` | [`test-plan.md`](docs/test-plan.md), [`threat-model.md`](docs/threat-model.md), [`user-management.md`](docs/user-management.md), the flow diagrams, and the presentation build. |

## Running the stack

You need Docker with Compose. Host-side work (the tests, the manual client, the PKI helper) also needs
Node 24.7 or newer, which bundles OpenSSL 3.5. The ambient Node 22 and OpenSSL 3.0 on a typical machine
do not support the post-quantum primitives or the hybrid key exchange, so check versions first. The
containers already run Node 24.

1. Build the test PKI. Nothing mTLS-related works without it. Run from `pki/` (see
   [`pki/README.md`](pki/README.md) for the full command and the browser trust-store import):

   ```sh
   cd pki
   MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
     alpine/openssl:latest /pki/make-pki.sh
   ```

2. Start the stack. From `deploy/`:

   ```sh
   # Default: Nuxt dev on :3000 (plain HTTP), Postgres on :5432, RustFS on :9000/:9001
   docker compose up -d --build

   # mTLS profile: the real cert-enforcing server on :8443, plus both OCSP responders.
   # Needs pki/out (step 1) and the database seeded (step 3).
   docker compose --profile pki up -d --build nuxt-mtls ocsp-classical ocsp-pq
   ```

3. Prepare the database. From `server/`:

   ```sh
   npm install
   npm run db:migrate   # apply migrations (needs DATABASE_URL reachable)
   npm run db:seed      # load the sample PKI identities (alice, bob, carol, mallory, device-01)
   ```

   Re-run `npm run db:seed` whenever you rebuild the PKI. Certificates map to users by fingerprint,
   so a rebuilt PKI changes every fingerprint and every request returns 401 until you re-seed.

Use `npm run dev` from `server/` for everyday UI and route work. It serves plain HTTP on `:3000` and
never enforces client certificates. The `:8443` server (`server.mjs`) is the one that enforces mTLS.

## Authentication and crypto

Browsers cannot present an ML-DSA client certificate, so authentication is layered. The TLS key
exchange is the hybrid `X25519MLKEM768` group. Browser client certificates stay classical ECDSA P-384.
Post-quantum assurance at the application layer comes from ML-KEM-wrapped lease keys and
ML-DSA-signed licenses bound to the caller's certificate.

| Purpose | Algorithm |
|---|---|
| TLS key exchange (all links) | `X25519MLKEM768` hybrid |
| Browser client certificates | ECDSA P-384 |
| Agent and device certificates | ML-DSA-65 |
| Content encryption | AES-256-GCM per segment |
| Lease key delivery | ML-KEM-768 encapsulation, HKDF-SHA-384, AES-GCM wrap |
| Licenses, clip grants, share tokens | ML-DSA-65 signatures (compact JWS form) |

The server reads client certificates, checks each serial against the issuing CRL, and looks the
fingerprint up in the database. See the mTLS enforcement notes in [`CLAUDE.md`](CLAUDE.md) for why
`rejectUnauthorized` is off at the TLS layer and which paths are public.

## Testing

Run the Vitest API integration suite from `tests/`. It needs the mTLS stack up and the database seeded.

```sh
cd tests
npm install
npm test            # API suite, test-plan phases 1 to 8
npm run test:slow   # adds the timed checks (lease expiry and renewal windows)
```

The suite drives real mTLS requests with the ML-KEM and ML-DSA client in `tests/lib/drm.mjs`.
[`docs/test-plan.md`](docs/test-plan.md) is the manual, per-phase checklist for the parts a headless
suite cannot cover, including the browser viewer, the Office add-ins, and the Windows capture matrix.
`tests/manual/drm-client.mjs` is a command-line client for the same API (`node tests/manual/drm-client.mjs help`).

## Honest limits

These are properties of the design, not bugs to fix.

- Tier D only deters. A web page cannot block a screenshot, so Tier D relies on watermarking and copy
  blocking.
- Tier E blocks the OS screenshot and recording APIs, but not a phone camera or a kernel-level capture
  tool. Forensic watermarking is the fallback for those.
- Revocation reaches a browser through a server-sent event and the next lease check. The OCSP
  responders are reachable but are not yet queried per request, so a revoked certificate is refused
  only after the CRL is regenerated and the server restarts.
- The agent is a user-session helper. There is no Windows service wrapper, no TPM key sealing, and no
  TPM quote.

[`docs/threat-model.md`](docs/threat-model.md) records the full review and the open items.
