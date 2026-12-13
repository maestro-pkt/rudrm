# Security Audit Report: RUDRM

**Date:** 2026-12-09
**Auditor:** Claude Security Auditor (default mode: SAST inventory + manual OWASP review + secrets + deps)
**Scope:** `server/` (every API route, middleware, util, `server.mjs`, `nuxt.config.ts`), `deploy/docker-compose.yml`,
`extension/`, `agent/src/{main,viewer,pipe,native_msg}.rs`, client sinks in `server/app/`, `tests/manual/word-phase7.ps1`
(as evidence). Read against `docs/threat-model.md`: findings already tracked there (T-01 to T-20) are **not** repeated.
**Risk Rating:** Medium overall. One High finding is in the local stack's deployment config, not in the application logic.

## Executive Summary

The application-layer access control is solid. Every API route checks its caller in the handler, and every route that
grants access goes through `getEffectiveAccess` or `issueLease`. License, lease, segment and font routes all check
channel binding, and device-signed requests are bound to their purpose. I found no injection, SSRF or XSS path. The
biggest risk is outside the code: the compose stack publishes Postgres and RustFS on every interface with fixed
credentials, and DB write access bypasses all of the mTLS and policy logic. Second, the Office clip protections can be
bypassed through Word's own COM object model. The repo's own test script reads clip plaintext that way.

## Findings

### HIGH: Postgres and RustFS published on all interfaces with hardcoded credentials
- **Fingerprint:** `deploy/docker-compose.yml:services.postgres+rustfs:exposed-datastore-default-creds`
- **Location:** `deploy/docker-compose.yml:25-33` (postgres), `:43-58` (rustfs); `server/.env.example:6-11`
- **Source:** manual review, confirmed at runtime (`docker compose ps`: `0.0.0.0:5432`, `0.0.0.0:9000-9001`)
- **Category:** OWASP A05 (Security Misconfiguration) / A01 (Broken Access Control)
- **Triage:** reality=`real`, confidence=`high`
- **Description:** `drm/drm` (Postgres) and `drm-rustfs/drm-rustfs-secret` (RustFS) are fixed in the compose file and
  the env template. Both services publish their ports to `0.0.0.0`, and the RustFS console also sets
  `RUSTFS_CONSOLE_CORS_ALLOWED_ORIGINS: "*"`.
- **Impact:** Anyone who can reach the host gets DB read and write, with no client cert. With that they can:
  - insert `content_recipients` or `shares` rows. Any enrolled user (e.g. carol) then gets full plaintext of any item
    through the normal API.
  - set `users.is_admin` or `status`. That re-enables a disabled user or locks people out.
  - replace a device's `certs.public_key_spki_der` with their own ML-DSA key and attest as that device (defeats T-01).
  - rewrite the audit chain, which isn't keyed (see L-2).
  - delete or replace ciphertext in RustFS. GCM detects tampering, so this is denial of service, not forgery.
- **Remediation:**
  ```diff
   postgres:
  -    ports:
  -      - "5432:5432"
  +    ports:
  +      - "127.0.0.1:5432:5432"   # host tools only; the app uses the compose network
   rustfs:
  -      RUSTFS_CONSOLE_CORS_ALLOWED_ORIGINS: "*"
  +      RUSTFS_CONSOLE_ENABLE: "false"
       ports:
  -      - "9000:9000"
  -      - "9001:9001"
  +      - "127.0.0.1:9000:9000"
  ```
  Then move the credentials into the dotenvx-encrypted `.env`, with `${POSTGRES_PASSWORD}` interpolation in compose, and
  generate them per environment. Add a line to `threat-model.md` that a production deployment must never publish the
  datastores.
- **Effort:** Low
- **Status (2026-12-12): partly fixed.** `deploy/docker-compose.yml` no longer publishes Postgres or RustFS at all. Only
  3000, 8443 and OpenSearch Dashboards (127.0.0.1:5601, opensearch profile) are published (Grafana removed 2026-12-12). `docker-compose.debug.yml` publishes the datastores on
  127.0.0.1 for manual checks only. Still open: the fixed credentials, and the RustFS console CORS `*` (the console is
  now reachable from the compose network only).

### MEDIUM: Office clip plaintext is readable through Word's COM object model
- **Fingerprint:** `office-addin/Rudrm.Word:content-control-render:com-object-model-read`
- **Location:** design of `office-addin/Rudrm.Word` (renders plaintext into a locked content control); evidence in
  `tests/manual/word-phase7.ps1:43,58,63`
- **Source:** manual review
- **Category:** OWASP A04 (Insecure Design), threat-model actor "Recipient wants a copy that outlives revocation"
- **Triage:** reality=`real`, confidence=`high`. The project's own test proves it: `New-Object -ComObject
  Word.Application` … `$doc.Content.Text.Contains($Secret)`.
- **Description:** A locked content control blocks editing, not reading. Any process running as the user can read the
  clip's text through `Word.Application` or `PowerPoint.Application` COM: a PowerShell one-liner, a VBA macro, or
  another add-in. That bypasses the add-in's copy blocking, its save strip/restore, and capture exclusion. It isn't in
  T-18, which lists AutoRecover, drag-out and undo only.
- **Impact:** A recipient whose policy allows Clip to Word or PowerPoint can dump the clip's exact plaintext to disk.
  It's not watermarked, and it outlives revocation.
- **Remediation:** This can't be fully fixed inside Office. The options, best first:
  1. Render clips as a picture (an `InlineShape` / PowerPoint picture generated by the agent) instead of text. The COM
     model then exposes only pixels, which can carry the per-viewer visible watermark.
  2. Keep the text, but enforce *Trust Center → disable VBA* and AMSI through the GPO templates in `deploy/policy`.
     This doesn't stop out-of-process COM.
  3. Track it as a new threat-model finding (T-21), with this residual risk stated.
- **Effort:** Medium (option 1) / Low (option 3)

### LOW: The pipe server accepts any process named WINWORD.EXE or POWERPNT.EXE
- **Fingerprint:** `agent/src/pipe.rs:handle_client:client-image-basename-check`
- **Location:** `agent/src/pipe.rs:79-81`
- **Source:** manual review
- **Category:** OWASP A07 (Identification & Authentication Failures)
- **Triage:** reality=`real`, confidence=`high`. Severity is Low because the same user can already get the plaintext
  through the MEDIUM finding above, and same-user code can read process memory anyway.
- **Description:** `exe = image.rsplit('\\').next()…to_ascii_lowercase()` compares the basename only. Copy
  `rudrm-agent.exe` to `%TEMP%\x\WINWORD.EXE`, run `pipe-call '{"op":"open",…}'`, and the agent returns decrypted clip
  plaintext. The threat model lists this image check as trust boundary 3.
- **Remediation:** Require the full path to sit under the Office install root (`HKLM\SOFTWARE\Microsoft\Office\
  ClickToRun\Configuration\InstallationPath` or the `App Paths\WINWORD.EXE` key), and check the Authenticode signer
  with `WinVerifyTrust` (signer: Microsoft Corporation). Update trust boundary 3 to say it filters out mistakes, not a
  hostile process running as the same user.
- **Effort:** Low

### LOW: The CSP adds a hash for every inline script in the rendered page, injected ones included
- **Fingerprint:** `server/server/plugins/csp-hashes.ts:render:response:hash-all-inline-scripts`
- **Location:** `server/server/plugins/csp-hashes.ts:6-13`, `server/server/utils/csp.ts:27-41`
- **Source:** manual review
- **Category:** OWASP A05 / A03 (defence in depth against XSS)
- **Triage:** reality=`real` (as a design weakness), confidence=`high`. I found no HTML-injection sink today: no
  `v-html` or `innerHTML` with data, and pages fetch client-side.
- **Description:** `inlineScriptHashes(response.body)` allows *whatever* inline `<script>` the SSR output contains. If
  any future change reflects attacker data into SSR HTML as markup, the injected `<script>` gets hashed and runs. So
  the CSP offers no XSS protection for SSR output.
- **Remediation:** Hash only the scripts Nuxt emits: the import map and the `window.__NUXT__` config script, matched by
  a known prefix or `id`. Or switch to a per-request nonce (`nuxt-security`'s nonce mode). Refuse to emit the page if
  any other inline script is present.
- **Effort:** Low

### LOW: The audit chain isn't keyed and doesn't cover `id` or `createdAt`
- **Fingerprint:** `server/server/utils/audit.ts:rowHash:unkeyed-chain`
- **Location:** `server/server/utils/audit.ts:34-42,80-100`
- **Category:** OWASP A09 (Logging & Monitoring)
- **Triage:** reality=`real`, confidence=`high`
- **Description:** The row hash is plain SHA-256 over `{eventType, actorUserId, contentId, detail, prevHash}`. Anyone
  with DB write (see the HIGH finding) can recompute the whole chain after an edit. Cutting off the last N rows is
  never detected, and timestamps can be changed freely.
- **Remediation:** Add `id` and `createdAt` to the hashed fields. Periodically sign the head hash with the existing
  ML-DSA license key (`signCompact("DRM-AUDIT-CHECKPOINT", {id, hash})`) and store or export the checkpoints outside
  Postgres. `verifyAuditChain` then checks the latest checkpoint as well.
- **Effort:** Medium

### LOW: Share chains are re-checked by tier only, not by range
- **Fingerprint:** `server/server/utils/revoke.ts:reconcileContentAccess:share-range-not-rechecked`
- **Location:** `server/server/utils/revoke.ts:80-87`, `server/server/utils/access.ts:52-77` (the newest share wins)
- **Category:** OWASP A01
- **Triage:** reality=`real`, confidence=`medium` (needs the creator to give the same person two live shares)
- **Description:** Alice shares segments 0-5 to bob, and bob re-shares 0-5 to carol. Alice then shares 0-1 to bob, and
  the newest share wins, so bob is now limited to 0-1. Carol's 0-5 share is still live, because reconcile only checks
  that the sharer still holds the tier, and `issueLease` checks carol's own share range, not her sharer's.
- **Remediation:** Record `shares.parentShareId`. In reconcile, revoke a share whose range or `notAfter` is no longer
  within its sharer's current access. Alternatively, have `getEffectiveAccess` merge a user's live shares instead of
  letting the newest win.
- **Effort:** Medium

### LOW: The share range isn't validated before the rights checks
- **Fingerprint:** `server/server/api/share.post.ts:handler:range-shape-unvalidated`
- **Location:** `server/server/api/share.post.ts:68-102`
- **Category:** OWASP A04 / input validation
- **Triage:** reality=`real`, confidence=`high`. No escalation, because the DB enum and integer columns reject the row
  (the result is a 500).
- **Description:** `range.kind` is never checked against `whole|range`. A value like `"x"` skips both the
  `canShareWhole` and the `canShare` checks, and the sharer-range cap, before the insert fails. `startIndex` and
  `endIndex` aren't checked to be integers. `clip.post.ts:43-49` does this correctly.
- **Remediation:** Copy the range validation from `clip.post.ts:42-49` before the policy checks, and return 400 on a
  bad shape.
- **Effort:** Low

### LOW: Dependency advisories (`npm audit`)
- **Location:** `server/package-lock.json`, `docs/presentation/package-lock.json`
- **Triage:** None of these can be reached at runtime in this app. Fix them on the next dependency bump.

| Package | Version | Advisory | Severity | Reachable here? | Fix |
|---|---|---|---|---|---|
| drizzle-orm | 0.44.7 | SQL injection via improperly escaped identifiers | High | No: no `sql.identifier` or `sql.raw`, and every column is static | 0.45.4 (breaking change in 0.x) |
| tar | 7.5.24 | many advisories (symlink escape, PAX header injection, DoS) | High | No: build-time only (`nitropack → @vercel/nft → node-pre-gyp`) | `npm audit fix` |
| quill | 2.0.3 | XSS via HTML export | Low | Self-XSS at most: the server re-parses through the parse5 allowlist and never serves HTML | wait for 2.0.4+ |
| nuxt / nitropack / archiver / minimatch / readdir-glob | 4.7.1 / 2.14.0 / … | moderate (glob DoS) | Moderate | Build tooling | `npm audit fix` |
| image-size (via pptxgenjs) | ≤2.0.2 | infinite-loop DoS | High | No: deck build tool only, on your own inputs | pptxgenjs 4.0.0 |

### INFO: AES-GCM tag length isn't pinned
- **Location:** `server/server/utils/aes-gcm.ts:20`, `server/server/utils/kms.ts:43-44`
- **Description:** `createDecipheriv` without `{ authTagLength: 16 }` accepts truncated tags (4 to 16 bytes). Today's
  inputs are stored by the server, but pass `{ authTagLength: 16 }` and reject blobs shorter than 28 bytes anyway.

### INFO: Tier D is extractable byte for byte by its own recipient (by design)
- A recipient's own cert plus the public API gives exact plaintext. `tests/manual/drm-client.mjs` does exactly this.
  Text has no watermark (T-14). This is covered by "Honest limits", but that section says *transcribe*. An exact,
  automated, unwatermarked copy is a bigger gap and is worth stating directly.

## False positives / checked and sound

- **The Vite dev server leaking `.kms/kek.bin` or `.env.keys` on `:3000`.** Tested against the running `nuxt` container:
  every `@fs`, `/_nuxt/@fs` and traversal path returns 404 or the SSR HTML fallback, never file bytes.
- **The `/_nuxt/` public prefix as an auth bypass.** Every `/api` handler enforces `mtls.ownerType === "user"` (or
  device auth) itself, so a path that skips the middleware check still gets a 401.
- **SVG injection through the watermark label.** The label is XML-escaped and only ever placed in element text.
- **Stored XSS through documents.** parse5 allowlist on input. The viewer uses no `innerHTML` or `v-html` with data
  (only `shadow.innerHTML = ""`).
- **The drizzle SQL injection advisory.** No dynamic identifiers anywhere in `server/`.
- **The extension and native host.** `externally_connectable` is pinned to the viewer origins and the host's
  `allowed_origins` to the fixed extension ID. The agent's viewer validates the UUID and user name before building its
  command line. `--debug-port` and `--no-protect` are compiled out of release builds and need `EnableTestAutomation`.
  WebView2 navigation is limited to `/viewer/`, and web messages are checked by origin.
- **Pipe squatting.** `first_pipe_instance(true)`, an owner+SYSTEM DACL and `reject_remote_clients` are all set.
- **Secrets.** `server/.env` is dotenvx-encrypted. `.env.keys`, `.kms/`, `pki/out/` and `extension/.signing/` are all
  gitignored. The private-key scan only hit `extension/.signing/extension-key.pem`, which is ignored. This isn't a git
  repo, so there's no history to scan.

## Positive Observations

- Access decisions live in one place each (`access.ts`, `lease-core.ts`, `revoke.ts`), so routes can't drift apart.
- Channel binding (`cnf.x5t#S256`) is checked on lease, segment and font fetches.
- Device signatures are bound to their purpose, nonces are burned even when the signature fails, and clip grants are
  claimed single-use with a conditional UPDATE.
- Body size limits, nonce caps, hardening headers and a hybrid-PQ-only TLS group are all in place.
- Image inputs are re-encoded by sharp with pixel limits, and documents never trigger a server-side fetch.

## Recommendations (Priority Order)

1. **Now:** bind Postgres and RustFS to 127.0.0.1, turn off the RustFS console, and move the datastore credentials into
   the encrypted `.env` (HIGH).
2. **This sprint:** add T-21 (COM object model read) to the threat model and decide on picture rendering for clips.
   Fix share range validation (a quick fix). Pin the GCM tag length.
3. **This quarter:** sign audit checkpoints, re-check share chains by range, restrict the CSP hashes to Nuxt's own
   scripts, and check the pipe client's signature.
4. **Ongoing:** install `cargo-audit`, `semgrep` and `gitleaks` so this audit can run its SAST phase, and run
   `npm audit` when dependencies change.

## Tools and Out of Scope

- **Tools not installed:** semgrep, bandit, gitleaks, pip-audit, cargo-audit, trivy. The SAST phase was replaced by a
  full manual read of `server/server/**` (about 4,200 lines). **Not scanned for CVEs:** the agent's 195 Rust crates
  (`cargo install cargo-audit`) and the add-ins' NuGet packages.
- **Not reviewed in depth:** `office-addin/` C# beyond the COM-read evidence, `deploy/msi` and `deploy/policy`, the PKI
  scripts, `agent/src/{clip,attest,device_api,capture,config}.rs`.
- **Already tracked in `docs/threat-model.md`:** T-08 (no live OCSP), T-11 (file KEK), T-12 (single process), T-13
  (audit not in the same transaction), T-14 (no text watermark), T-15 (PEM device key), T-16 (no rate limits), T-20.
