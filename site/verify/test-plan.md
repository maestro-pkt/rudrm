# Manual test plan

Step-by-step instructions to set up RUDRM and test each phase of the build, on **Windows** and
**Linux**. Do Phase 0 first; the later phases assume it. The automated `npm test` suite covers the
scriptable rows; this plan is for the rest and for a full manual pass. Every check has an ID (`P3-08`), exact commands, and the result to
expect. Record what you actually saw in the [results sheet](#results-sheet).

This plan follows plan.md §13 ("Verification"). Where the code doesn't yet do what plan.md
describes, the expected result says so and the test is marked **(known gap)**. Record what
happens, but don't file it as a new bug.

## Contents

- [Status by phase](#status-by-phase)
- [Conventions](#conventions)
- [Phase 0 - Environment setup](#phase-0---environment-setup)
- [Phase 1 - PKI + mTLS](#phase-1---pki--mtls)
- [Phase 2 - Content pipeline](#phase-2---content-pipeline)
- [Phase 3 - Licenses + leases](#phase-3---licenses--leases)
- [Phase 4 - Tier D viewer (browser)](#phase-4---tier-d-viewer-browser)
- [Phase 5 - Sharing + audit](#phase-5---sharing--audit)
- [Phase 6 - rudrm-agent + extension (Tier E)](#phase-6---rudrm-agent--extension-tier-e)
- [Phase 7 - Clip grants + Office add-in (Word, PowerPoint)](#phase-7---clip-grants--office-add-in-word-powerpoint)
- [Phase 8 - Creator & admin console (browser)](#phase-8---creator--admin-console-browser)
- [Phase 9 - Hardening (in progress)](#phase-9---hardening-in-progress)
- [Known issues found while writing this plan](#known-issues-found-while-writing-this-plan)
- [Phase 10 - Fleet enrollment](#phase-10---fleet-enrollment)
- [Phase 11 - Single installer](#phase-11---single-installer)
- [Reset and cleanup](#reset-and-cleanup)
- [Results sheet](#results-sheet)

## Status by phase

| Phase | Milestone                   | Built?                                                                                                                       | How it's tested here                                                                                                                       | Dry run 2026-12-08 (Windows)                                                                                                                                                                                                                                                           |
| ----- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | PKI + mTLS skeleton         | Yes                                                                                                                          | CLI helper, openssl, browser                                                                                                               | All CLI checks passed                                                                                                                                                                                                                                                                  |
| 2     | Content pipeline            | Yes                                                                                                                          | CLI helper, S3 CLI                                                                                                                         | All passed                                                                                                                                                                                                                                                                             |
| 3     | Licenses + leases           | Yes                                                                                                                          | CLI helper                                                                                                                                 | All passed, including the timed P3-13 (lease expiry) and P3-14 (window close)                                                                                                                                                                                                          |
| 4     | Tier D viewer               | Yes                                                                                                                          | Browser: scripted (`tests/manual/viewer-browser.mjs`) and by hand                                                                          | Scripted run in headless Chrome and Edge passed: text renders through the session font with no plaintext in the DOM, copy is canceled, image tiles assemble (P4-11), an unaddressed user gets an error (P4-13). The by-hand rows (P4-03 to P4-07, P4-09, P4-12, P4-14, P4-15) not run |
| 5     | Sharing + audit             | Yes (no UI)                                                                                                                  | CLI helper, psql                                                                                                                           | All passed. Two access-control issues noted                                                                                                                                                                                                                                            |
| 6     | rudrm-agent + extension     | Yes (TPM attestation: phase 13)                                                                                              | Rust, CLI helper, browser and protected viewer (`viewer-tier-e.mjs`)                                                                       | Attestation + native host passed. Extension run in Edge 2026-12-09; capture blocking for Tier E works in the agent's protected viewer (P9-29), not for browser windows (P6-11, by design now)                                                                                          |
| 7     | Clip grants + Office add-in | Word and PowerPoint: yes, including the viewer's Copy to Word/PowerPoint buttons                                             | CLI helper, agent `pipe-call`, C# smoke                                                                                                    | API + pipe checks passed (P7-01 to P7-17). In Word, scripted P7-20/23/25/27 passed; P7-21/22/24/26/28/29 (UI and capture) not run. In PowerPoint, scripted P7-40/43/44/45/47 passed; P7-41/42/46/48 (UI) not run                                                                       |
| 8     | Creator & admin console     | Yes, including documents (text and images together), the Can create permission, user numbers, and adding and removing people | Vitest (P8-01 to P8-19, P8-40 to P8-58), `creator-browser.mjs` (P8-20 to P8-34)                                                            | All passed in headless Chrome (P8-31 to P8-34 and P8-50 to P8-58 on 2026-12-09). One audit-chain fork found (entry 694, two concurrent appends); fixed with an advisory lock (P8-19)                                                                                                   |
| 9     | Hardening                   | In progress: threat model written, 15 of 20 findings fixed, policy templates and MSI written                                 | Vitest (T-01 to T-10, P9-40 to P9-43), `viewer-lifecycle.mjs` (P9-20 to P9-24), `viewer-tier-e.mjs` (P9-25 to P9-33), agent checks by hand | Passed. MSI built and ICE-validated, not installed                                                                                                                                                                                                                                     |

The "dry run" column records a full pass of phases 1-3, 5, and the CLI half of 6 on the
maintainer's Windows machine while writing this plan. Linux commands were written to match but
haven't been run end to end.

## Conventions

- **Automated rows.** Most API-level rows now run as Vitest tests: `cd tests && npm test` (and
  `npm run test:slow` for the timed P3-13, P3-14, P6-04). Each test is named after its row ID;
  see `tests/README.md`. Automated: P1-01 to P1-09, the server side of P1-14/P1-15, P2-01 to
  P2-09, P2-11, P2-12, P3-01 to P3-17, P4-10, P4-17, P5-01 to P5-14, P5-20 to P5-28, P5-32, P5-33, P9-50, P9-52, P9-54, P9-63 and P9-64 (with the opensearch profile), P9-56 and P9-57 (with the proxy profile), P9-58, P9-59 to P9-62 (with the kms or openbao profile and `KMS_PROVIDER` set to match), P6-01 to P6-04, P7-01 to P7-10 (plus
  P7-12/P7-13: purpose replay, `/api/clip` still cert-gated), P8-01 to P8-19 and P8-40 to P8-47. Still by hand: P1-10 (OCSP),
  browser rows (P1-11 to P1-15 and phase 4, partly scripted in `viewer-browser.mjs`), P2-10
  (RustFS console), P6-05 onward (agent build, native host, extension), and phase 7's
  agent-pipe and in-Office rows (`word-phase7.ps1`, `ppt-phase7.ps1`). Use the steps below to
  understand what a failing test checks, or to run one by hand.

- **Shell.** Unless a step says _PowerShell_ or _psql_, run commands in **Git Bash** on Windows or
  **bash** on Linux, from the **repo root**. That keeps one set of commands for both OSes.
- **Windows path quirk.** Git Bash rewrites arguments that start with `/` into Windows paths, so
  API paths in this plan are written without the leading slash (`api/whoami`). The helper
  accepts both. For Docker commands that mount paths, the plan sets `MSYS_NO_PATHCONV=1` once
  in [0.4](#04-shell-setup). Linux ignores it.
- **The helper.** `tests/manual/drm-client.mjs` makes real mTLS requests as the test identities.
  It does the same client-side crypto as the viewer: ML-KEM-768 decapsulation, then
  HKDF-SHA-384, then AES-256-GCM. Run `$c help` for the full command list. `<who>` is
  `alice`, `bob`, `carol`, `mallory`, `device-01`, or `none` (no client certificate).
- **IDs.** Commands that create things print UUIDs. Copy them into the shell variables the
  steps name (`CONTENT=...`). Variables only last for the current terminal.
- **Identities** (from [Build the test PKI](/install/pki)): **alice** creates content; **bob** is addressed on it;
  **carol** has a valid cert but no rights; **mallory**'s cert is revoked; **device-01** is a
  `rudrm-agent` device.

---

## Phase 0 - Environment setup

### 0.1 Install prerequisites

| Tool               | Needed for                       | Windows                                                                              | Linux                                                                                              |
| ------------------ | -------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Docker             | everything                       | Docker Desktop (WSL 2 backend)                                                       | Docker Engine + Compose plugin; add yourself to the `docker` group                                 |
| Git                | checkout; Git Bash on Windows    | Git for Windows (includes Git Bash)                                                  | distro package                                                                                     |
| **Node ≥ 24.7**    | the test helper (ML-KEM/ML-DSA)  | nodejs.org installer or `winget install OpenJS.NodeJS`                               | `nvm install 24`, or the Docker alternative in [0.4](#04-shell-setup)                              |
| Chrome and/or Edge | phases 1 and 4                   | normal install                                                                       | `google-chrome-stable` / `microsoft-edge-stable` (not Snap/Flatpak, which complicates cert import) |
| NSS tools          | importing certs into the browser | -                                                                                    | `libnss3-tools` (Debian/Ubuntu) or `nss-tools` (Fedora)                                            |
| Rust + MSVC linker | phase 6 only                     | `winget install Rustlang.Rustup`, plus VS Build Tools "Desktop development with C++" | not applicable (Tier E is Windows-only)                                                            |

Check: `node -v` prints `v24.7.0` or later. `docker compose version` prints a version.

### 0.2 Get the repo and the env key

1. Clone or copy the repo.
2. Prepare `server/.env` and `server/.env.keys`: either the maintainer's key, or your own as in
   [Quick start, step 3](/install/quick-start#_3-configure-the-server). The `.env` in git is
   encrypted (dotenvx) and the containers can't read it without its key. `.env.keys` is
   gitignored, so it never comes with a clone. Never commit it.

### 0.3 Build the PKI and start the stack

1. **Build the test PKI.** Follow [Build the test PKI](/install/pki) → "Build it" (Windows and Linux commands are
   both there). Expect `== done: /pki/out ==` at the end.
2. **Start the stack:**

   ```sh
   cd deploy
   docker compose up -d --build nuxt-mtls ocsp-classical ocsp-pq
   ```

   The first start runs `npm ci` and a Nuxt build inside the container, which takes a few
   minutes. Wait until `docker compose logs nuxt-mtls` shows `RUDRM listening on https://0.0.0.0:8443`.

3. **Create the tables and load the test identities** (still in `deploy/`):

   ```sh
   docker compose exec nuxt-mtls npm run db:migrate
   docker compose exec nuxt-mtls npm run db:seed
   cd ..
   ```

   The seed prints one `seeded user ...` line per identity and one for `device-01`.

### 0.4 Shell setup

Run once in each new terminal, from the repo root:

```sh
export MSYS_NO_PATHCONV=1                   # Windows Git Bash; harmless on Linux
c="node tests/manual/drm-client.mjs"
F=tests/manual/fixtures
$c help                                      # prints the command list
```

**Linux without Node 24.7:** run the helper in a container instead. `--network host` lets it
reach `localhost:8443`:

```sh
c="docker run --rm -i --network host -v $PWD:/repo -w /repo node:24 node tests/manual/drm-client.mjs"
```

### 0.5 Browser setup (phases 1 and 4 only)

Follow [Use the test certificates](/install/pki-clients) sections 1-3, on Windows or Linux:
the hosts entry, trusting the classical root, and importing **bob.p12** (plus **alice.p12** and
**carol.p12** for the negative tests). Restart the browser fully afterwards.

To keep the test certificates off your own browser, use a disposable machine instead
(`tests/vm/README.md`): `.\tests\vm\linux-browser.ps1 -User bob` gives a Debian + Chromium
container with all three steps done (one person per container), and `windows-vm.ps1` does the
same in a Windows 11 VirtualBox VM from your ISO.

---

## Phase 1 - PKI + mTLS

**What it proves:** both certificate chains are valid, the TLS key exchange is hybrid
post-quantum, and the server maps each certificate to the right user, or rejects it.

| ID    | Steps                                                                                                                                                                                                                                                                              | Expected result                                                                                                                                 |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| P1-01 | Classical chain: `docker run --rm -v "$PWD/pki/out:/p:ro" alpine/openssl:latest verify -CAfile /p/classical/ca/root.crt -untrusted /p/classical/intermediate/intermediate.crt /p/classical/server/server.crt /p/classical/users/alice.crt`                                         | `server.crt: OK` and `alice.crt: OK`                                                                                                            |
| P1-02 | PQ chain: same command with `pq/ca/root.crt`, `pq/intermediate/intermediate.crt`, `pq/devices/device-01.crt`, `pq/license/license-signing.crt`                                                                                                                                     | both `OK`                                                                                                                                       |
| P1-03 | Revocation in the CRL: `docker run --rm -v "$PWD/pki/out:/p:ro" alpine/openssl:latest verify -crl_check -CRLfile /p/classical/intermediate/intermediate.crl -CAfile /p/classical/ca/root.crt -untrusted /p/classical/intermediate/intermediate.crt /p/classical/users/mallory.crt` | `error 23 ... certificate revoked`                                                                                                              |
| P1-04 | `$c call alice GET api/whoami`                                                                                                                                                                                                                                                     | HTTP 200, `TLS group: X25519MLKEM768`, `"ownerType": "user"`                                                                                    |
| P1-05 | `$c call carol GET api/whoami`                                                                                                                                                                                                                                                     | HTTP 200. Carol's cert is valid; she just has no rights yet                                                                                     |
| P1-06 | `$c call mallory GET api/whoami`                                                                                                                                                                                                                                                   | HTTP 401 `client certificate revoked`                                                                                                           |
| P1-07 | `$c call none GET api/whoami`                                                                                                                                                                                                                                                      | HTTP 401 `client certificate required` (a proper 401, not a dropped connection)                                                                 |
| P1-08 | `$c call device-01 GET api/whoami`                                                                                                                                                                                                                                                 | HTTP 200, `"hierarchy": "pq"`, `"ownerType": "device"`. **Note the `deviceId`** for phase 6                                                     |
| P1-09 | Handshake with only the hybrid group allowed: the `openssl s_client` command in [Use the test certificates](/install/pki-clients#using-the-certs-from-the-command-line) (Windows and Linux variants)                                                                                                   | `X25519MLKEM768` negotiated; `Verification: OK`                                                                                                 |
| P1-10 | OCSP: [OCSP and CRL](/maintain/revocation-crl) manual check, for `mallory.crt`, then again for `alice.crt`                                                                                                                                                                         | mallory `revoked`, alice `good`                                                                                                                 |
| P1-11 | Browser (Chrome, then Edge): open <https://drm.local:8443/api/whoami> and pick **bob** in the certificate prompt                                                                                                                                                                   | bob's JSON. No certificate warning                                                                                                              |
| P1-12 | Same tab: DevTools → Security                                                                                                                                                                                                                                                      | Key exchange shows `X25519MLKEM768`                                                                                                             |
| P1-13 | New Incognito/InPrivate window, open the same URL, **cancel** the certificate prompt                                                                                                                                                                                               | 401 `client certificate required`                                                                                                               |
| P1-14 | New Incognito/InPrivate window, open <https://drm.local:8443/> and **cancel** the certificate prompt                                                                                                                                                                               | The sign-in page loads ("Sign in to open a protected document"), says why (client certificate required), and shows no product pitch |
| P1-15 | Open <https://drm.local:8443/> and pick **bob**                                                                                                                                                                                                                                    | "Signed in as Bob …". Pasting a content ID and choosing **Open** goes to the viewer. A made-up path such as `/nope` shows a 404 page, not a 500 |

---

## Phase 2 - Content pipeline

**What it proves:** content is validated before anything is stored, split into segments, and
stored only as ciphertext. Only the creator and addressed recipients can see its metadata.

| ID    | Steps                                                                                                                                                                                                                                                                                         | Expected result                                                                                                         |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| P2-01 | `$c call alice POST api/content @$F/text-basic.json`                                                                                                                                                                                                                                          | HTTP 200, `"status": "active"`, **4** segments of kind `text_paragraph`. Set `CONTENT=<id>` and `SEG0=<segments[0].id>` |
| P2-02 | `$c call device-01 POST api/content @$F/text-basic.json`                                                                                                                                                                                                                                      | HTTP 401 `a user client certificate is required to create content`                                                      |
| P2-03 | `$c call alice POST api/content @$F/bad-recipient-tier.json`                                                                                                                                                                                                                                  | HTTP 400 `recipient bob@rudrm.test: tier E is not in the item's allowedTiers`                                           |
| P2-04 | `$c call alice POST api/content @$F/bad-window.json`                                                                                                                                                                                                                                          | HTTP 400 `notAfter must be after notBefore`                                                                             |
| P2-05 | `$c call alice POST api/content @$F/bad-ttl.json`                                                                                                                                                                                                                                             | HTTP 400 `leaseTtlDefaultSeconds must be between 60 and 3600 ...`                                                       |
| P2-06 | `$c call alice GET api/content/$CONTENT`                                                                                                                                                                                                                                                      | 200, `"accessVia": "creator"`, `recipients` listed                                                                      |
| P2-07 | `$c call bob GET api/content/$CONTENT`                                                                                                                                                                                                                                                        | 200, `"accessVia": "recipient"`, `"yourAllowedTiers": ["D"]`, no `recipients`                                           |
| P2-08 | `$c call carol GET api/content/$CONTENT`                                                                                                                                                                                                                                                      | 403 `not addressed on this content`                                                                                     |
| P2-09 | Ciphertext at rest: `docker run --rm --network drm_default -e AWS_ACCESS_KEY_ID=drm-rustfs -e AWS_SECRET_ACCESS_KEY=drm-rustfs-secret -e AWS_DEFAULT_REGION=us-east-1 amazon/aws-cli --endpoint-url http://rustfs:9000 s3 cp s3://drm-content/content/$CONTENT/segments/0 - \| od -c \| head` | Random-looking bytes. No `Paragraph one` text anywhere                                                                  |
| P2-10 | Same check in the RustFS console. Its port isn't published by default: start compose with `-f docker-compose.yml -f docker-compose.debug.yml`, then open <http://127.0.0.1:9001>, log in `drm-rustfs` / `drm-rustfs-secret`, browse `drm-content/content/<id>/segments/`                      | 4 objects, none readable as text                                                                                        |
| P2-11 | Image: `$c make-image $F/test-image.png`, then `$c call alice POST api/content @$F/image-basic.json`                                                                                                                                                                                          | 200, **6** `image_tile` segments (1200×800 split on a 512px grid). Set `IMAGE=<id>`                                     |
| P2-12 | `$c call bob GET api/content/$IMAGE`                                                                                                                                                                                                                                                          | Tile sizes 512×512 ×2, 176×512, 512×288 ×2, 176×288. Positions at 0/512/1024 × 0/512                                    |

---

## Phase 3 - Licenses + leases

**What it proves:** licenses are ML-DSA-signed and bound to the requester's certificate. Lease
keys are delivered via ML-KEM-768. Every lease re-checks access, and revocation and expiry
take effect.

| ID    | Steps                                                                                                                                                             | Expected result                                                                                                                                                                                                            |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P3-01 | `$c license bob $CONTENT D`                                                                                                                                       | `signature valid ... YES`, `tampered copy ... NO (correct)`. Header `"alg": "ML-DSA-65"`                                                                                                                                   |
| P3-02 | Compare `payload.cnf["x5t#S256"]` from P3-01 with `fingerprint` from `$c call bob GET api/whoami`                                                                 | Identical. The license is bound to bob's cert                                                                                                                                                                              |
| P3-03 | `$c license bob $CONTENT E`                                                                                                                                       | 403 `tier E is not available to you for this content`                                                                                                                                                                      |
| P3-04 | `$c license carol $CONTENT D`                                                                                                                                     | 403 `not addressed on this content`                                                                                                                                                                                        |
| P3-05 | `$c view bob $CONTENT`                                                                                                                                            | 4 text segments, matching `text-basic.json` word for word. Lease `expires` is **≤ 5 min** away: Tier D leases are capped at 300 s even though the item says 600 s (plan.md §5)                                             |
| P3-06 | `$c view bob $CONTENT --renew`                                                                                                                                    | `renewed: new lease ... (previous ... superseded)`                                                                                                                                                                         |
| P3-07 | Cross-user theft. Get a bob license: `$c license bob $CONTENT D` → set `LIC=<licenseId>`. Then `$c lease alice $LIC $SEG0`                                        | 403 `license does not belong to you`                                                                                                                                                                                       |
| P3-08 | `$c lease bob $LIC $SEG0` (control)                                                                                                                               | `lease ... granted`                                                                                                                                                                                                        |
| P3-09 | `$c lease bob $LIC 00000000-0000-0000-0000-000000000000`                                                                                                          | 400 `one or more segmentIds do not belong to this content`                                                                                                                                                                 |
| P3-10 | Live revocation. **Terminal A:** `$c events bob` (leave running). **Terminal B:** `$c call carol POST api/license/$LIC/revoke`                                    | Terminal B: 403 `only the content creator or an admin can revoke this license`. Terminal A: nothing                                                                                                                        |
| P3-11 | **Terminal B:** `$c call alice POST api/license/$LIC/revoke`                                                                                                      | Terminal B: 200. Terminal A **immediately** prints `event: revoke` with this `licenseId`                                                                                                                                   |
| P3-12 | `$c lease bob $LIC $SEG0`                                                                                                                                         | 401 `license revoked`                                                                                                                                                                                                      |
| P3-13 | Lease expiry: `$c call alice POST api/content @$F/text-short-ttl.json` → set `SHORT=<id>`, then `$c view bob $SHORT --wait 70`                                    | First fetch shows both paragraphs. After 70 s: `HTTP 401 lease expired` for both segments, then `new lease after waiting: granted` (the license is still good)                                                             |
| P3-14 | Access window: `$c call alice POST api/content @$F/text-closing-window.json` → set `CLOSING=<id>`. Run `$c license bob $CLOSING D` at once, then again after 95 s | First: valid license. Second: 403 `content is outside its access window`                                                                                                                                                   |
| P3-15 | Tier E only: `$c call alice POST api/content @$F/text-e-only.json` → set `EONLY=<id>`. Run `$c view bob $EONLY`, then `$c view bob $EONLY --tier E`               | Tier D: 403 `tier D is not available to you`. Tier E: 403 `tier E needs a managed device`. As alice (owner of device-01) `$c view alice $EONLY --tier E` attests device-01 first and shows the content (threat model T-01) |
| P3-16 | Image + watermark: `$c view bob $IMAGE --save tiles-bob` and open the PNGs in `tiles-bob/`                                                                        | 6 PNGs with the sizes from P2-12. Each tile shows the test gradient and grid, overlaid with a diagonal red watermark: `bob@rudrm.test · <timestamp> · lease:<8 chars>`                                                     |
| P3-17 | Same as P3-16 as **alice** (`--save tiles-alice`)                                                                                                                 | Watermark shows `alice@rudrm.test` instead. Watermarks are per viewer                                                                                                                                                      |

---

## Phase 4 - Tier D viewer (browser)

**What it proves:** plan.md §5's browser protections - the scrambled font, canvas tiles,
watermarks, copy blocking, and clearing the view on blur. Run every test in **Chrome and
Edge**, on each OS you support. This phase has **never been run**. Everything below is a first
run, so note anything unexpected.

### P4-00 Check: viewer route renders and its scripts load

Two bugs used to stop the viewer from loading. Both were fixed on 2026-12-08:

- `server/app/app.vue` had no `<NuxtPage />`, so `/viewer/<id>` showed a static skeleton page.
- Nitro's `node-listener` preset doesn't serve `.output/public`, so every `/_nuxt/*.js` chunk
  (including the decrypt worker) 404'd. `server/nuxt.config.ts` now sets `nitro.serveStatic: true`.

Two more turned up in the first real browser run (also 2026-12-08, fixed):

- The CSP's `script-src 'self'` blocked Nuxt's own inline scripts (the import map and the
  `window.__NUXT__` config), so the app never hydrated and stayed on "Loading…". Rendered pages
  now get a CSP that lists the sha256 of exactly the inline scripts they contain
  (`server/utils/csp.ts`, `server/plugins/csp-hashes.ts`). There's still no `'unsafe-inline'`.
- The text host was inside a `v-else` block, so it didn't exist yet when `onMounted` attached
  the shadow root, and no text rendered. It's `v-show` now.

Scripted check, in a real Chrome or Edge with a test-PKI client cert (Playwright's
`clientCertificates`, so no cert picker). It needs the `playwright` package installed in some
folder with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, and `PLAYWRIGHT_HOME` pointing at that folder:

```sh
$c call bob POST api/content @$F/text-clip-d.json        # text, addressed to alice
node tests/manual/viewer-browser.mjs <id> --who alice [--channel msedge]
node tests/manual/viewer-browser.mjs $IMAGE --who bob     # image tiles
```

Check both before running phase 4 (use any content ID bob can see):

```sh
$c call bob GET viewer/<contentId> | grep -c viewer-root     # expect 1
docker compose -f deploy/docker-compose.yml logs nuxt-mtls | grep -c VUE_ROUTER_R0004   # expect 0 after the page loads in a browser
```

If either fails, record P4-01 to P4-12 as **blocked** and skip to phase 5.

### Setup

- Browser set up as in [0.5](#05-browser-setup-phases-1-and-4-only), with bob's cert.
- Use `$CONTENT` (text, P2-01), `$IMAGE` (P2-11), `$EONLY` (P3-15), and `$SHORT` (P3-13) from
  earlier phases. Revoking in P3-11 only affected that one license; the viewer gets a new one.
- Keep DevTools open on the **Network** and **Console** tabs. Any console error is worth
  recording.

| ID    | Steps                                                                                                                                                                                              | Expected result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P4-01 | Open `https://drm.local:8443/viewer/<CONTENT>`, pick **bob**                                                                                                                                       | The 4 paragraphs render readably. No `Error:` line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| P4-02 | Network tab: look at `/api/license`, `/api/lease`, `/api/lease/<id>/font`, `/api/segment/...`                                                                                                      | Segment responses are `application/octet-stream` (binary). No response body contains the paragraph text in plain form                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| P4-03 | Select some text with the mouse                                                                                                                                                                    | Highlighting works                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| P4-04 | With text selected, press Ctrl+C (Cmd+C on a Mac keyboard), then paste into Notepad / a text editor                                                                                                | Nothing pasted, or meaningless characters. Never the real text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| P4-05 | Drag selected text into a text editor                                                                                                                                                              | Blocked (nothing drops)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| P4-06 | Right-click on the content                                                                                                                                                                         | No context menu. **(known gap)** plan.md's _custom_ menu isn't implemented; the expected result for now is just "no browser menu"                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| P4-07 | Ctrl+S, Ctrl+P                                                                                                                                                                                     | Nothing happens. Also try the browser menu → Print: that **can't** be blocked by a web page, so record what the print preview shows (probably the scrambled or cleared view)                                                                                                                                                                                                                                                                                                                                                                                              |
| P4-08 | DevTools → Elements, press Ctrl+F, search `Paragraph`                                                                                                                                              | No match. The text lives in a closed shadow root as private-use characters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| P4-09 | Click into another window (or Alt+Tab), look at the page, then click back. Then switch to another tab and back                                                                                     | Content goes blank, with "Paused while this window isn't in front", while the page isn't focused or its tab is hidden, and comes back by itself on focus or when the tab shows again. The Network tab shows **no** new `/api/segment` requests on re-appear (it re-renders from the Worker's memory; it fetches again only for a segment the Worker doesn't hold). Scripted by `viewer-browser.mjs`. **Fixed 2026-12-09:** before, the page never came back: nothing handled `focus`, and the Worker cached a buffer it had just transferred away, so its cache was empty |
| P4-10 | Response headers of the page (Network → the document request)                                                                                                                                      | `content-security-policy` includes `default-src 'self'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| P4-11 | Open `/viewer/<IMAGE>`                                                                                                                                                                             | One assembled image: 6 tiles placed seamlessly (grid lines continue across tile edges), with bob's email in the watermark. Seams _in the watermark pattern_ at tile edges are expected                                                                                                                                                                                                                                                                                                                                                                                    |
| P4-12 | Open `/viewer/<EONLY>`                                                                                                                                                                             | `Error:` saying tier D is not available. The viewer always requests tier D                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| P4-13 | New Incognito/InPrivate window, open `/viewer/<CONTENT>`, pick **carol**                                                                                                                           | `Error:` ... not addressed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| P4-14 | Open `/viewer/<SHORT>` and leave it for 6+ minutes (its lease is ≤ 60 s)                                                                                                                           | Content stays visible: the viewer renews its lease at 80% of its life (DevTools Network shows `/api/lease` repeating). If the item's window closes while open, the page changes to "This item is closed". Scripted: P9-22, P9-23                                                                                                                                                                                                                                                                                                                                          |
| P4-16 | Open `/viewer/<CONTENT>` (and a document) as bob and look at the text                                                                                                                              | bob's 7-digit user number (Admin → People, or `/api/session`) runs vertically down both sides of the text, and a lighter dotted line under every text line spells it in Morse (1 `.----`, 2 `..---` … 0 `-----`; 3 units between digits, 7 between repeats). Long paragraphs wrap between words (the space is the one character the session font leaves unscrambled; P4-17). The diagonal label also shows the number                                                                                                                                                     |
| P4-17 | Network → `/api/lease/<id>/font` response                                                                                                                                                          | `charMap[" "]` is 32 (a real space, so lines wrap between words); the other 94 characters map to distinct private-use code points (U+E000–U+F8FF). Scripted (Vitest)                                                                                                                                                                                                                                                                                                                                                                                                      |
| P4-15 | Open `/viewer/<CONTENT>` as bob. As alice in a terminal, revoke bob's _viewer_ license (find its id in the `/api/license` response in DevTools), with `$c call alice POST api/license/<id>/revoke` | Within a second or two the page changes to "This item is closed" with "The sender revoked your access". Switching away and back doesn't bring the content back. Scripted: P9-20, P9-21                                                                                                                                                                                                                                                                                                                                                                                    |

---

## Phase 5 - Sharing + audit

**What it proves:** a share can never be broader than the sharer's own access (tier, range, or
whole item). The recipient sees the share in an inbox with its note. The audit log is
tamper-evident.

`text-basic.json` gives Tier D `canShare` (ranges) but **not** `canShareWhole`, and addresses
bob for Tier D only. Use the `$CONTENT` item from P2-01.

| ID    | Steps                                                                                                                                                                                                                                                                            | Expected result                                                                                                                                                                                                                                                                     |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P5-01 | `$c call bob GET api/users/directory`                                                                                                                                                                                                                                            | alice, carol, mallory (never bob himself)                                                                                                                                                                                                                                           |
| P5-02 | Bob tries to share the whole item: `$c call bob POST api/share "{\"contentId\":\"$CONTENT\",\"sharedToEmail\":\"carol@rudrm.test\",\"tier\":\"D\",\"range\":{\"kind\":\"whole\"}}"`                                                                                              | 403 `sharing the whole item is not permitted for this tier`                                                                                                                                                                                                                         |
| P5-03 | Bob shares at a tier he doesn't have: same as P5-02 with `"tier":"E"` and `"range":{"kind":"range","startIndex":0,"endIndex":1}`                                                                                                                                                 | 403 `tier E is not available to you for this content`                                                                                                                                                                                                                               |
| P5-04 | Bob shares paragraphs 0-1 with a note: `$c call bob POST api/share "{\"contentId\":\"$CONTENT\",\"sharedToEmail\":\"carol@rudrm.test\",\"tier\":\"D\",\"contextNote\":\"Carol - see the first two paragraphs\",\"range\":{\"kind\":\"range\",\"startIndex\":0,\"endIndex\":1}}"` | 200                                                                                                                                                                                                                                                                                 |
| P5-05 | `$c call carol GET api/shares/inbox`                                                                                                                                                                                                                                             | An entry for this content: `"status": "active"`, range 0-1, the context note                                                                                                                                                                                                        |
| P5-06 | `$c view carol $CONTENT --segments 0,1`                                                                                                                                                                                                                                          | Access `via share`; paragraphs one and two                                                                                                                                                                                                                                          |
| P5-07 | `$c view carol $CONTENT` (all four)                                                                                                                                                                                                                                              | 403 `segment is outside the shared range`. Enforced at lease time, not just when the share was made                                                                                                                                                                                 |
| P5-08 | Carol re-shares beyond her range (0-2) to alice                                                                                                                                                                                                                                  | 403 `you can't re-share outside the range you were given`                                                                                                                                                                                                                           |
| P5-09 | Carol re-shares inside her range (1-1) to alice                                                                                                                                                                                                                                  | 200                                                                                                                                                                                                                                                                                 |
| P5-10 | `$c call alice GET api/admin/audit/verify`                                                                                                                                                                                                                                       | 200 `{"ok": true, "rowsChecked": N}`                                                                                                                                                                                                                                                |
| P5-11 | Tamper test (psql, from `deploy/`): `docker compose exec postgres psql -U drm -d drm -c "update audit_log set detail = detail \|\| '{\"tampered\": true}' where id = (select min(id) from audit_log where event_type='share.created')"`, then repeat P5-10                       | `"ok": false`, `"brokenAtId"` = that row's id, `"reason": "hash mismatch"`. **Note:** still HTTP **200** - read the body, not the status                                                                                                                                            |
| P5-12 | Undo: same psql command with `set detail = detail - 'tampered'`, then repeat P5-10                                                                                                                                                                                               | `"ok": true` again                                                                                                                                                                                                                                                                  |
| P5-13 | As carol, open an item bob shared with her as a snippet (paragraphs 2-3)                                                                                                                                                                                                         | Only those paragraphs render; no "segment is outside the shared range". `GET /api/content/<id>` as carol lists only the shared segments. Scripted (Vitest). **Fixed 2026-12-09:** the viewer used to lease every segment and was refused                                            |
| P5-14 | As bob, open **Shared with me**                                                                                                                                                                                                                                                  | "Sent to you" lists the items alice addressed to him (from whom, which tiers, viewable dates, state) with **Open**; "Shared with you" lists shares (each list has a **Refresh** button). Scripted (Vitest). **Fixed 2026-12-09:** before, addressed items opened only from their ID |

### Extension requests (added 2026-12-12)

Someone whose access timed out asks the item's creator for more time; approving extends that one
person only (`server/utils/extensions.ts`, diagram 14 in `message-flows.html`). P5-20 to P5-28
are scripted in `tests/api/p5-extensions.test.ts`; they close the window by moving dates in
Postgres. P5-29 to P5-31 are scripted in the browser: `PLAYWRIGHT_HOME=<dir> node
tests/manual/extension-browser.mjs [--channel msedge]`.

| ID    | Do                                                                                                             | Expect                                                                                                                                                                                                                          |
| ----- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P5-20 | Ask while access is still live (bob on an addressed item, carol on a live share), or as the creator            | 409 `hasn't timed out`; the creator gets 400 `you made this item`                                                                                                                                                               |
| P5-21 | Close the item's window; bob asks with a message while alice listens on `/api/events`                          | bob's license 403 `outside its access window`; inbox row `closed`, `canRequestExtension: true`; request 200; alice gets an `extension-request` event and her pending count goes up by one; a second request 409 `already asked` |
| P5-22 | `GET /api/extension-requests` as alice, bob, carol; bob or carol tries to decide                               | alice's `incoming` has both requests (share requests name the sharer and range); bob sees his in `outgoing`; deciding as anyone but the creator is 404; approve without `until`, or with a past `until`, is 400                 |
| P5-23 | alice approves bob's request for an hour                                                                       | bob gets `extension-decided`; his license is 200 and expires at the chosen time; leases work; inbox row `active`. carol (not extended) still 403                                                                                |
| P5-24 | During the extension, bob re-shares or asks for a Word clip                                                    | 403 `outside its access window`: an extension is for viewing                                                                                                                                                                    |
| P5-25 | alice approves carol's share request                                                                           | carol can license and lease her shared segments again, not the others; her share shows `active`                                                                                                                                 |
| P5-26 | alice ends bob's extension (`decision: "end"`)                                                                 | `revokedLicenses` non-empty; bob's next license 403; deciding it again 409                                                                                                                                                      |
| P5-27 | bob asks again; alice declines                                                                                 | Nothing granted; inbox shows `declined` and offers the button again; audit has `extension.requested/approved/ended/declined`                                                                                                    |
| P5-28 | Revoke carol's share, then she asks                                                                            | 403 `revoked`                                                                                                                                                                                                                   |
| P5-29 | Browser: as bob, **Shared with me** → a closed item → **Request extension**, add a message, **Send request**   | Notice "Asked Alice … for more time"; the row says "Extension requested"                                                                                                                                                        |
| P5-30 | Browser: alice's page already open                                                                             | A badge "1" appears on **Requests** without a reload                                                                                                                                                                            |
| P5-31 | Browser: alice → **Requests** → **Approve…** → **Approve**                                                     | The request moves to Answered as approved and the badge goes; bob's inbox row shows **Open** and "extended for you to …" without a reload; the viewer renders the item                                                          |
| P5-32 | Vitest: carol's share times out while the item's window is open; alice approves an extension, then **End now** | The share's end is now, not the item's end; carol's next license is 403                                                                                                                                                         |
| P5-33 | Vitest: bob is addressed on an item and also holds a share of it; both have timed out                          | bob's share-kind request is 409 "addressed to you"; an approved share extension on record doesn't reopen his addressed access (403), a recipient extension does (200)                                                           |

The plan.md §13 Playwright check "the share flow reaches bob's inbox with the context note"
can't run in a browser yet: there's no inbox or picker UI. P5-04/P5-05 cover the same flow at
the API level.

---

## Phase 6 - rudrm-agent + extension (Tier E)

**What it proves today:** a device holding an enrolled ML-DSA key can prove that against a
fresh single-use nonce, the agent speaks Chrome's native-messaging protocol, and the agent can
exclude its _own_ windows from screen capture. It can't exclude a browser window (P6-11), so
Tier E content opens in rudrm-agent's protected viewer instead of a browser tab (threat model
T-20). The scripted end-to-end checks for that are in phase 9, P9-25 to P9-33.

The device service and TPM keys are tested in phase 9 (P9-65 to P9-79, on the test VM). TPM key attestation and the boot
quote are in phase 13.

Set `DEVICE=<deviceId>` from P1-08.

### API-level attestation (Windows and Linux)

| ID    | Steps                                                                  | Expected result                                                                                              |
| ----- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| P6-01 | `$c attest $DEVICE --replay`                                           | First: 200 `"attested": true`. Replay of the same nonce + signature: 401 `invalid, expired, or reused nonce` |
| P6-02 | `$c attest $DEVICE --wrong-key`                                        | 401 `signature does not verify`                                                                              |
| P6-03 | `$c attest 00000000-0000-0000-0000-000000000000`                       | 404 `device not enrolled`                                                                                    |
| P6-04 | `$c attest $DEVICE --delay 65` (signs after the nonce's 60 s lifetime) | 401 `invalid, expired, or reused nonce`                                                                      |

### rudrm-agent (Windows only)

Run in `agent/`:

| ID    | Steps                                                                                                                                                                                                                                                                                                                                                                                                 | Expected result                                                                                     |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| P6-05 | `cargo build --release`                                                                                                                                                                                                                                                                                                                                                                               | Builds `target/release/rudrm-agent.exe`                                                             |
| P6-06 | `cargo test`                                                                                                                                                                                                                                                                                                                                                                                          | All tests pass, including the real `SetWindowDisplayAffinity` round-trip (a window briefly appears) |
| P6-07 | `cargo run --release -- attest --device-id $DEVICE --device-key ../pki/out/pq/devices/device-01.key --server https://localhost:8443 --ca-bundle ../pki/out/classical/ca-bundle.pem`                                                                                                                                                                                                                   | JSON with `"attested": true`                                                                        |
| P6-08 | Native-messaging mode. Create `agent/target/release/rudrm-agent-config.json`: `{"deviceId":"<DEVICE>","deviceKey":"<repo>/pki/out/pq/devices/device-01.key","server":"https://localhost:8443","caBundle":"<repo>/pki/out/classical/ca-bundle.pem"}` (absolute paths, forward slashes). Then from the repo root: `$c native agent/target/release/rudrm-agent.exe '{"type":"attest","requestId":"t1"}'` | `reply (...): {... "ok":true, "type":"attest-result" ...}`, then `rudrm-agent exited with 0`        |
| P6-09 | `$c native agent/target/release/rudrm-agent.exe '{"type":"protect-window","requestId":"t2","bounds":{"x":0,"y":0,"width":10,"height":10}}'`                                                                                                                                                                                                                                                           | `"ok":false`, `"error":"no window matched those bounds"`                                            |

### Extension and capture (Windows only)

| ID    | Steps                                                                                                                                                                                                                                             | Expected result                                                                                                                                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P6-10 | Load the extension: follow `extension/README.md` → "Install" steps 1-4 (Chrome, then Edge). Steps 2-4 set up the native-host manifest, registry key, and config file                                                                              | `chrome://extensions` shows the extension with **no errors**. Its service worker console (Inspect views) shows no errors                                                                                                                                                                                       |
| P6-11 | In the viewer tab's DevTools console, run `JSON.stringify({x:screenX,y:screenY,width:outerWidth,height:outerHeight})`. Use those bounds in P6-09's `native` command (Windows display scaling at 100%, or the numbers won't match physical pixels) | `"ok":false` with `Access is denied. (0x80070005)` (or "no window matched those bounds" if the bounds are off). Expected: `SetWindowDisplayAffinity` works only on windows the calling process owns, and the browser window belongs to the browser. This result is why Tier E uses the protected viewer (T-20) |
| P6-12 | Capture matrix: open an E-only item from the browser so the protected viewer opens, then try Print Screen, Snipping Tool (Win+Shift+S), Greenshot or OBS region/window capture, and Teams screen share                                            | The protected viewer's window is missing from every capture (what's behind it shows instead); the browser tab shows "This item opens in the protected viewer" and no content. Scripted for BitBlt-style capture: P9-29. A Tier D view in a browser is still captured normally                                  |

**Linux:** P6-01 to P6-04 apply; the rest is Windows-only by design (Tier E targets managed
Windows machines).

---

## Phase 7 - Clip grants + Office add-in (Word, PowerPoint)

**What it proves today:** a user can clip a range into Word only when their tier's policy
allows it. The grant is ML-DSA-signed and single-use, and only a device enrolled to the _same_
user can redeem it. The clip license is bound to that device cert, so the user's own browser
cert can't lease it. Clip leases go through the same re-checks as browser leases, plus the
clipped range. Revocation stops the next renewal. The Rust agent decrypts what the Node server
encrypted (ML-KEM-768 + HKDF-SHA-384 + AES-GCM), and the pipe refuses non-Office clients.

**In Word:** the scripted checks P7-20, P7-23, P7-25 and P7-27 passed on 2026-12-08. The checks
that go through Word's UI (P7-21/22/24/26) and the capture and no-add-in checks (P7-28/29)
still need a person. PowerPoint isn't built.

Set `DEVICE=<deviceId>` from P1-08 (device-01 belongs to **alice**). Create the item as
**bob**, so alice is a recipient rather than the creator:
`$c call bob POST api/content @$F/text-clip.json` → set `CLIP=<id>`.

### API level (Windows and Linux)

| ID    | Steps                                                                                                                                                                                                      | Expected result                                                                                                                                                                                                                                                                        |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P7-01 | `$c clip alice $CLIP word --tier D`                                                                                                                                                                        | 403 `tier D policy does not allow clipping to word`                                                                                                                                                                                                                                    |
| P7-02 | `$c clip carol $CLIP word --tier E`                                                                                                                                                                        | 403 `tier E is not available to you for this content` (carol is D-only)                                                                                                                                                                                                                |
| P7-03 | `$c clip alice $CLIP word --range 0-1` → set `G=<grantId>`                                                                                                                                                 | `grant signature valid (ML-DSA-65): YES`. Payload has `targetApp: word`, `range 0-1`, a `nonce`, `cnf.x5t#S256`, `expiresAt` ≤ 10 min away                                                                                                                                             |
| P7-04 | `$c pending $DEVICE word` (as alice, the default `--who`)                                                                                                                                                  | Lists `G` with its title and range. The clip routes take the person from the client cert and the machine from the device signature                                                                                                                                                     |
| P7-05 | `$c redeem $DEVICE $G --wrong-key`                                                                                                                                                                         | 401 `signature does not verify` (the grant is **not** used up)                                                                                                                                                                                                                         |
| P7-06 | `$c redeem $DEVICE $G --replay --lease-outside` → set `CLIPLIC=<clip license>`                                                                                                                             | License bound to alice's cert (`cnf.x5t#S256`) and naming the device (`cnf.dev#S256`). Segments 0-1 come back as ciphertext and decrypt to the first two paragraphs. Second redeem: 409 `already redeemed or expired`. Lease for segment 2: 403 `segment is outside the clipped range` |
| P7-07 | `$c pending $DEVICE word`                                                                                                                                                                                  | `G` is gone                                                                                                                                                                                                                                                                            |
| P7-08 | `$c clip bob $CLIP word`, set `G2` from the output, then `$c redeem $DEVICE $G2`                                                                                                                           | 403 `clip grant belongs to a different user` (alice's cert, bob's grant)                                                                                                                                                                                                               |
| P7-09 | `$c lease alice $CLIPLIC <segment-0-id>`, then `$c clip-lease $DEVICE $CLIPLIC <segment-0-id> --who bob`                                                                                                   | 403 `a clip license can only be leased by rudrm-agent on the device that redeemed it` (alice's _browser_ can't use the clip license), then 403 `license does not belong to you`                                                                                                        |
| P7-10 | `$c call bob POST api/license/$CLIPLIC/revoke`, then `$c clip-lease $DEVICE $CLIPLIC <segment-0-id>`                                                                                                       | Revoke 200. Clip lease: 401 `license revoked`                                                                                                                                                                                                                                          |
| P7-60 | `$c redeem $DEVICE $G2 --who bob` (G2 from P7-08)                                                                                                                                                          | The device is the machine's: bob redeems his own grant on device-01 (alice's) with his cert; the license names bob's cert and the device, and decrypts                                                                                                                                 |
| P7-61 | `$c call none POST api/clip/redeem '{}'`                                                                                                                                                                   | 401 `client certificate required`: the device signature alone isn't enough (Vitest also checks the device's own cert: 401 `a user client certificate is required`)                                                                                                                     |
| P7-62 | `$c call alice POST api/clip '{"contentId":"'$CLIP'","tier":"E","targetApp":"word","range":{"kind":"range","startIndex":0,"endIndex":1,"startOffset":6,"endOffset":12}}'`, then redeem it and `clip-lease` | A snippet: the grant's `range` carries both offsets; every clip lease (renewals too) returns `trim: {startIndex:0, startOffset:6, endIndex:1, endOffset:12}`; one offset alone is a 400                                                                                                |
| P7-11 | `$c attest $DEVICE --replay` and `$c view bob <any text item>`                                                                                                                                             | Unchanged from P6-01 / P3-05: attest and browser leases still work after the refactor that moved them onto shared code                                                                                                                                                                 |

### Agent pipe (Windows)

Write a `rudrm-agent-config.json` (see `extension/README.md` step 4), then start
`agent/target/debug/rudrm-agent.exe pipe-server --config <it> --allow-any-client --user alice@rudrm.test`
in its own terminal. The agent acts for the person whose RUDRM certificate it takes from the
Windows store: `--user` (or `RUDRM_AGENT_USER`) pins one for the run; otherwise the _registered
user_ (`rudrm-agent user set <email>`, or the tray menu with `--tray`), otherwise the only one.
With several and no choice, `hello` reports `user: null` and a `userError` listing them. Make a fresh grant with `$c clip alice $CLIP word` before P7-13.

| ID    | Steps                                                                                                                                                  | Expected result                                                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P7-12 | `rudrm-agent pipe-call '{"op":"hello"}'`                                                                                                               | `ok: true`, your deviceId                                                                                                                                                                                                      |
| P7-13 | `pipe-call '{"op":"pending","targetApp":"word"}'`, then `redeem` that grantId, then `open` with `{"op":"open","package":<redeem result>}` twice        | Redeem result has `segments[].ciphertext` and no keys. `open` returns the plaintext paragraphs and `renewAfterMs` ≈ 80% of the lease. In Postgres the first lease is superseded and the second has `renewal_count = 1`         |
| P7-14 | Revoke that clip license as bob, then `open` again                                                                                                     | `ok: false`, `/api/clip/lease: HTTP 401 license revoked`                                                                                                                                                                       |
| P7-15 | `office-addin/Rudrm.Office.Smoke/bin/Debug/net48/Rudrm.Office.Smoke.exe word` (after `dotnet build office-addin/Rudrm.Office.Smoke` and a fresh grant) | Same flow from C#: the package JSON contains no key, both opens succeed                                                                                                                                                        |
| P7-16 | Restart `pipe-server` **without** `--allow-any-client`, then `pipe-call '{"op":"hello"}'`                                                              | `client process rudrm-agent.exe is not allowed`                                                                                                                                                                                |
| P7-17 | Start a second `pipe-server` while one is running                                                                                                      | Exits: `... already running, or squatted?`                                                                                                                                                                                     |
| P7-18 | `rudrm-agent user list`, `user set bob@rudrm.test`, then `pipe-call '{"op":"hello"}'` within 3 s; `user set alice@rudrm.test`                          | `list` marks the current one with `*`; the running server's `hello` says bob, then alice, without restarting                                                                                                                   |
| P7-19 | Start `pipe-server --tray`; click the shield icon by the clock                                                                                         | Menu: "acting for &lt;email&gt;", the server, one entry per RUDRM certificate (current one checked), Quit. Picking another switches within a second (tooltip and P7-18's `hello` follow); with `--user` the entries are grayed |
| P7-35 | In the viewer select part of a paragraph (or from mid-paragraph into the next), **Copy to Word…**, insert it from **Authorized clips**                 | The message says "the selected text"; the pane lists it as "selected text"; Word shows only the highlighted characters, not whole paragraphs                                                                                   |
| P7-36 | Open **Authorized clips** in Word and PowerPoint, then switch user in the tray and click **Refresh**                                                   | A read-only "Signed in as" box shows the agent's person; after the switch it shows the new one and lists their grants                                                                                                          |

### In Word

Needs the signed, registered add-in (`office-addin/README.md`) and `pipe-server` running
**without** `--allow-any-client`.

P7-20, P7-23, P7-25 and P7-27 are scripted: `pwsh tests/manual/word-phase7.ps1 -ContentId $CLIP`.
It drives Word over COM through a test-only automation object, which exists only in Debug builds
and only when `HKCU\Software\RUDRM\EnableTestAutomation` = 1. The script header has the
setup. The rest go through Word's UI, which COM calls bypass, so they still need a person.

| ID    | Steps                                                                                                                                       | Expected result                                                                                                                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P7-20 | Make a grant, then in Word: **RUDRM → Authorized clips → Insert at cursor**                                                                 | Placeholder, then the plaintext in a locked content control. Typing inside it does nothing                                                                                                                                                                                 |
| P7-21 | Select across the region and press Ctrl+C, then Ctrl+X                                                                                      | Both blocked with a RUDRM message. Copying text outside the region still works                                                                                                                                                                                             |
| P7-22 | Ctrl+P, **File → Print**, **File → Export**, **File → Share**                                                                               | Print is blocked. The Print, Share and Export backstage tabs are hidden                                                                                                                                                                                                    |
| P7-23 | Save as `.docx`, then unzip it and run `grep -r "Saved documents must never" word/ customXml/`                                              | No match. `customXml/` holds the clip package (ciphertext + license)                                                                                                                                                                                                       |
| P7-24 | **File → Save As → PDF**                                                                                                                    | The PDF shows the placeholder, not the plaintext                                                                                                                                                                                                                           |
| P7-25 | Close and reopen the document                                                                                                               | Placeholder, then plaintext once the lease comes back                                                                                                                                                                                                                      |
| P7-26 | Close Word, stop `pipe-server`, reopen the document                                                                                         | The placeholder stays, with a "rudrm-agent is not running" reason                                                                                                                                                                                                          |
| P7-27 | Revoke the clip license as bob and wait for the renewal (≤ 80% of the lease TTL), or click **Re-validate**                                  | The region reverts to the placeholder with `license revoked`                                                                                                                                                                                                               |
| P7-28 | With plaintext showing: Print Screen, Snipping Tool, OBS window capture                                                                     | The Word window captures as black                                                                                                                                                                                                                                          |
| P7-29 | Open the saved `.docx` on a machine without the add-in                                                                                      | Placeholder only                                                                                                                                                                                                                                                           |
| P7-31 | Click a clip in **Protected regions in this document** with the cursor elsewhere at the start of a long document                                 | The document scrolls to that region and selects (highlights) it                                                                                                                                                                                                              |
| P7-34 | **Authorized clips**: choose the "In this file: …" entry with the cursor elsewhere and insert                                               | A second locked region with the same text, no new grant needed; the list shows "(2 copies)". Both revert on revocation and both are stripped on save                                                                                                                       |
| P7-30 | In the viewer (`text-clip-d.json`, as alice), select inside paragraph 1 and click **Copy to Word…**, then click again with nothing selected | "Ready to insert paragraphs 1-1", then "the whole item". The grants appear in Word's Pending pane. **Copy to PowerPoint…** is disabled because tier D's `canClipPpt` is false. Scripted in `viewer-browser.mjs` (passed in Chrome and Edge). The Word pane part is by hand |

**Pictures in Word** (2026-12-19, step 3 of `site/history/rich-clip-design.md`). Make a document with a picture (`node tests/manual/make-picture-doc.mjs`), then `pwsh tests/manual/word-pictures.ps1 -ContentId <id>` runs P7-80 to P7-84 (passed in real Word 2026-12-19). P7-85 is by hand.

| ID    | Do                                                                                 | Expect                                                                                                                                                          |
| ----- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P7-80 | Insert the grant from **Authorized clips**                                         | The picture sits between the text blocks, inside the locked region. `InlineShape.Type` is 3 (picture), never 4 (linked); no file, clipboard or link is involved |
| P7-81 | Look at the picture                                                                | The visible watermark (person, time, short license id) is burned into the pixels; the picture is not wider than the page                                        |
| P7-82 | Save as `.docx`, unzip it                                                          | `word/media/` is empty or absent and `grep -r "Saved documents must never" .` finds nothing; after the save the picture is still shown                          |
| P7-83 | Close and reopen                                                                   | Placeholder, then the picture again once the lease comes back                                                                                                   |
| P7-84 | Revoke the clip license as the creator and click **Re-validate**                   | The picture and text are gone, the placeholder shows                                                                                                            |
| P7-85 | Right-click the picture, and press Ctrl+C / Ctrl+X on a selection that includes it | No context menu at all on a protected picture (so no Save as Picture, Copy or Edit Alt Text); the keyboard copy and cut are blocked as for text                 |

**Pictures in PowerPoint** (2026-12-19, step 4). `pwsh tests/manual/ppt-pictures.ps1 -ContentId <id>` (same document as above) runs P7-70 to P7-73; passed in real PowerPoint 2026-12-19. PowerPoint cannot take a picture from memory, so each picture goes through a plaintext file in `%LOCALAPPDATA%\RUDRM\tmp` (owner-only folder) for a few milliseconds; the file is overwritten with zeros and deleted at once, and the folder is swept when the add-in starts.

| ID | Step | Expected |
|---|---|---|
| P7-70 | Insert the grant | A text region plus one picture shape per picture, embedded (`Shape.Type` 13, never linked 11); `%LOCALAPPDATA%\RUDRM\tmp` is empty afterwards |
| P7-71 | Save as `.pptx`, unzip | `ppt/media/` has no image and no plaintext; the picture is still shown after the save |
| P7-72 | Close and reopen | Gray placeholder box, then the picture again |
| P7-73 | Revoke and Re-validate | Only the placeholder box is left |
| P7-74 | By hand: kill PowerPoint while a picture is being inserted (hard to time), start it again | The tmp folder is empty after start-up (the sweep). Right-click, copy and drag-out on a picture: not checked |

### In PowerPoint

Same setup as Word. Start PowerPoint once by hand and choose **Install** at the VSTO prompt.
Grants: `$c clip alice $CLIP ppt`. Scripted rows: `pwsh tests/manual/ppt-phase7.ps1 -ContentId $CLIP`.

| ID    | Steps                                                                                                         | Expected result                                                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| P7-40 | **RUDRM → Authorized clips → Insert on current slide**                                                        | A text box with the placeholder, then the plaintext (scripted)                                                                          |
| P7-41 | Click into the region's text and type                                                                         | The text selection is dropped. Edits don't stick: the guard rewrites the region within 1 s                                              |
| P7-42 | Select the region (or its slide thumbnail) and press Ctrl+C / Ctrl+X                                          | Blocked with a RUDRM message                                                                                                            |
| P7-43 | Save, then unzip the `.pptx` and grep for the clip text                                                       | No match. The clip package is in `customXml/` (scripted)                                                                                |
| P7-44 | With plaintext showing, Print Screen in editing view, then start the slide show and again with presenter view | Black every time. The script checks every PowerPoint window's display affinity, editing and slide show                                  |
| P7-45 | Close and reopen                                                                                              | Plaintext comes back (scripted)                                                                                                         |
| P7-46 | F12 (Save As), and File → Save As                                                                             | F12 opens the add-in's own save dialog. The backstage Save As tab is hidden                                                             |
| P7-47 | Revoke the clip license as bob, then **Re-validate**                                                          | The placeholder, with "license revoked". Capture exclusion is released (scripted)                                                       |
| P7-48 | Ctrl+P, File → Print / Export / Share                                                                         | Print blocked; those tabs hidden                                                                                                        |
| P7-49 | Drag the region to another place on the slide and resize it by a corner handle                                | It moves and resizes; the text wraps and shrinks to fit. Its text still can't be edited (P7-41)                                         |
| P7-50 | **Authorized clips**: choose the "In this file: …" entry and insert it on another slide                       | A second region with the same text, no new grant needed; the list shows "(2 copies)". Revoke: both revert together. Save: both stripped |
| P7-51 | With two presentations open, drag a region from one into the other                                            | In the other presentation it turns into the placeholder within a second                                                                 |
| P7-52 | Click a clip in **Protected regions in this presentation** from a different slide                               | PowerPoint goes to that slide and selects (highlights) the region's shapes                                                            |

## Phase 8 - Creator & admin console (browser)

The console is the Nuxt pages at `/content`, `/content/new`, `/content/<id>`,
`/inbox` and `/admin`, built with OpenVue. Sign in as **alice** (creator and the only admin)
unless a row says otherwise. Admin rights come from `users.is_admin`, set by `npm run db:seed`.

### API level (automated: `tests/api/p8-creator-admin.test.ts`, `p8-documents.test.ts`)

| ID    | Check                                                                                                                                                                                                                                                 |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P8-01 | `GET /api/content` lists the caller's own items with counts, and only theirs                                                                                                                                                                          |
| P8-02 | The creator sees recipients with email and key lifetime; a recipient doesn't                                                                                                                                                                          |
| P8-03 | Only the creator can edit (`PATCH /api/content/<id>`); bad requests are 400                                                                                                                                                                           |
| P8-04 | The merged state is validated like creation                                                                                                                                                                                                           |
| P8-05 | Window, key lifetime and rights edits are saved; the next lease uses the new lifetime                                                                                                                                                                 |
| P8-06 | Narrowing a recipient's tiers revokes their license for the dropped tier only                                                                                                                                                                         |
| P8-07 | Removing a recipient revokes their licenses, the shares they made, and those holders' licenses                                                                                                                                                        |
| P8-08 | Dropping a tier from the item removes its rights row and its licenses                                                                                                                                                                                 |
| P8-09 | Revoking the item revokes everything, blocks new licenses, and is final                                                                                                                                                                               |
| P8-10 | The access list shows licenses (viewer or clip) and shares with their state                                                                                                                                                                           |
| P8-11 | A share can be revoked by its sharer, not its recipient; its holder's license goes too                                                                                                                                                                |
| P8-12 | A revoked share doesn't hide a newer live one to the same person                                                                                                                                                                                      |
| P8-13 | An admin can revoke a license on someone else's item; other users can't                                                                                                                                                                               |
| P8-14 | Admin routes need the admin role (403 for bob)                                                                                                                                                                                                        |
| P8-15 | The user list carries certs and devices                                                                                                                                                                                                               |
| P8-16 | Disabling a user locks their cert out and revokes their licenses; re-enabling restores access                                                                                                                                                         |
| P8-17 | An admin can't disable or demote themselves; bad bodies are 400                                                                                                                                                                                       |
| P8-18 | The audit log pages newest-first, and the chain verifies intact                                                                                                                                                                                       |
| P8-19 | 25 concurrent audit appends don't fork the chain                                                                                                                                                                                                      |
| P8-40 | A document (text and images together) is stored as blocks in order: one `rich_text` segment per text block, an image as tiles sharing one block index                                                                                                 |
| P8-41 | Text blocks decrypt to block type, text and marks; `<script>` and event handlers are gone                                                                                                                                                             |
| P8-42 | Image tiles are watermarked PNGs of the right size                                                                                                                                                                                                    |
| P8-43 | Nothing of the HTML is stored in the clear                                                                                                                                                                                                            |
| P8-44 | Linked images (`https:`, `file:`) are refused; the server never fetches them                                                                                                                                                                          |
| P8-45 | Empty documents, unreadable images and more than 30 images are refused before anything is stored                                                                                                                                                      |
| P8-46 | A document's text can be clipped to Office: the grant follows the tier's policy, a range covering only an image is refused ("no text to clip"), redeem hands out the text blocks only, in order, and the clip license can't lease an image tile's key |
| P8-48 | An image item clips to Office as watermarked tiles; the browser lease route still refuses its clip license |
| P8-47 | Anyone can create by default; an admin turning **Can create** off stops it (403), and `/api/session` says so                                                                                                                                          |

People (`tests/api/p8-users.test.ts`; certificates issued for real by `pki/user-pki.sh` in Docker,
see [people and devices guide](/configure/people)):

| ID    | Check                                                                                                                                                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P8-50 | Every user has a unique 7-digit user number; the database refuses any other shape                                                                                                                                              |
| P8-51 | An admin adds a person (email lowercased, name trimmed) and gets a fresh number and the CA command; a non-admin gets 403                                                                                                       |
| P8-52 | Bad emails, an empty name, unknown fields and a duplicate email are refused                                                                                                                                                    |
| P8-53 | A person with no certificate gets 401 and isn't in the recipient directory                                                                                                                                                     |
| P8-54 | Enrollment refuses a key in the upload, someone else's certificate, the device (PQ) certificate, a CA certificate and junk                                                                                                      |
| P8-55 | A certificate revoked at the CA (`user-pki.sh remove`) can't be enrolled                                                                                                                                                       |
| P8-56 | The right certificate enrolls once (409 the second time); the person signs in, is in the directory with their number, and can be addressed                                                                                      |
| P8-57 | Removing a person: 403 for non-admins, 400 for yourself; disables with roles off, revokes their certificate (audit and revocation rows) and licenses; 401 on the next request; gone from the directory; enrollment then refused |
| P8-58 | Removing a person revokes their devices                                                                                                                                                                                        |

### In the browser (scripted: `tests/manual/creator-browser.mjs`)

```sh
PLAYWRIGHT_HOME=<playwright browsers dir> node tests/manual/creator-browser.mjs --out <screenshot dir>
```

| ID    | Step                                                                                                                                 | Expected                                                                                                                                                           |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P8-20 | alice opens **My content**                                                                                                           | Her items are listed; the nav shows **Admin**                                                                                                                      |
| P8-21 | **New item**: type three paragraphs (one with bold), add an image with the image button, set rules, add bob, **Encrypt and create**  | The item page says "Document: 3 paragraphs and 1 image"; the server holds 3 `rich_text` segments plus image tiles, addressed to bob                                |
| P8-22 | Change the key lifetime and tick **Share a part** for Tier D, **Save changes**                                                       | Saved; the page reloads with the new values                                                                                                                        |
| P8-23 | bob opens the item in the viewer                                                                                                     | He gets a license; it shows under **Who has access now**                                                                                                           |
| P8-24 | alice clicks **Revoke** on bob's license                                                                                             | It shows as revoked                                                                                                                                                |
| P8-25 | bob opens the item in the viewer, highlights paragraph 2, **Share selection…**, picks carol, adds a note                             | **Share selection…** is shown (the item allows parts), **Share all…** is not (it doesn't allow the whole item); the dialog names paragraph 2; the share is created |
| P8-26 | bob looks at the nav and opens `/admin`                                                                                              | No Admin link; the page refuses                                                                                                                                    |
| P8-27 | carol opens **Shared with me**                                                                                                       | The share, "part 2", its note, state active                                                                                                                        |
| P8-28 | alice opens **Admin**: People, Revocations, Audit log, **Check the chain**                                                           | Each tab loads; the chain check gives a verdict                                                                                                                    |
| P8-29 | alice **Revoke item…**                                                                                                               | The item and carol's share are revoked                                                                                                                             |
| P8-31 | alice **Admin → People → Add person…**, fills in a new email                                                                         | The enroll dialog shows the user number and `.\pki\user-pki.ps1 add <email>`                                                                                        |
| P8-32 | The script issues the cert (in Docker); alice chooses the `.crt` and **Enroll certificate**; the new person opens the console with it | "Certificate enrolled"; the row says "Classical, valid"; the person gets **My content**                                                                            |
| P8-33 | alice **New item** → step 3 **People**, searches the picker by the new user number                                                   | The new person is offered                                                                                                                                          |
| P8-34 | alice **Remove…** on the new person                                                                                                  | A banner shows the counts and `.\pki\user-pki.ps1 remove <email>`; the person leaves the directory                                                                 |
| P8-30 | Whole run                                                                                                                            | No console errors, CSP violations or HTTP errors                                                                                                                   |

The viewer check (`viewer-browser.mjs <id>`) also accepts a document: it confirms the page
renders, has no plaintext in the DOM, and keeps the Copy to Word/PowerPoint buttons off.

By hand: in **Admin → People**, turn bob's **Can create** off, sign in as bob, and confirm
**New item** is gone from the nav and creating is refused; turn it back on.

By hand (delete): in **My content**, **Delete** on one of alice's items (or **Delete item…** on
its page — also offered on an already-revoked item) and confirm. The item leaves alice's list
and bob's **Shared with me**, bob's open copy blanks, and the item's URL reports not found. A
record of the deletion stays in the audit log. Scripted as P8-61 to P8-64.

## Phase 9 - Hardening (in progress)

The threat-model review is [threat model](/security/threat-model). Fixed findings have a test named after their ID
in `tests/api/p9-hardening.test.ts` (automated):

| ID   | Check                                                                                                                                                                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T-01 | Tier E license: refused with no token, a junk token, a forged one, or another person's; accepted with the caller's own token and recorded against the device. Its leases need a token too, from the same device, and a revoked device's token stops working |
| T-02 | A tier with View off gets no license; turning View off stops the next lease                                                                                                                                                                                 |
| T-03 | A 2 MB body to an ordinary route is refused (413) before it's buffered; a chunked body is refused (411); `POST /api/content` allows up to 48 MB                                                                                                             |
| T-04 | Nine nonces for one device: the first is dropped and no longer attests; a fresh one does                                                                                                                                                                    |
| T-05 | A device whose owner is disabled can't attest (401); re-enabled, it can                                                                                                                                                                                     |
| T-06 | mallory (cert on the CRL) isn't in the directory and can't be addressed or shared with; someone with Can receive off can't be addressed at creation                                                                                                         |
| T-09 | HSTS, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP and the CSP's `frame-ancestors` are on every response                                                                                                                                        |
| T-10 | A client offering only classical X25519 can't connect; the hybrid `X25519MLKEM768` works                                                                                                                                                                    |

Viewer lease life (T-07), scripted in Chrome by `node tests/manual/viewer-lifecycle.mjs` (about
2.5 minutes; same setup as `viewer-browser.mjs`):

| ID    | Check                                                                                                     |
| ----- | --------------------------------------------------------------------------------------------------------- |
| P9-20 | bob has an item open; alice revokes his license; the page changes to "This item is closed" within seconds |
| P9-21 | After that, refocusing the page re-renders nothing and sends no requests                                  |
| P9-22 | With a 60 s lease, the page renews by itself (a second lease row, `renewal_count` 1) and stays open       |
| P9-23 | When the item's window closes, the page closes itself ("has expired"), with no page errors                |
| P9-24 | alice turns View off for tier D (no revoke is pushed); the next renewal is refused and the page closes    |

Tier E end to end (T-17, T-19, T-20), scripted by `node tests/manual/viewer-tier-e.mjs` (about
3 minutes, headed: windows open on the desktop, and a full-screen magenta backdrop flashes up for
the capture check). Beyond `viewer-browser.mjs`'s setup it needs rudrm-agent built in debug and
release, each with a `rudrm-agent-config.json` for device-01 beside it, the release one registered
as the native host in HKCU (`extension/README.md`), alice's client cert in her Windows store,
and `HKCU\Software\RUDRM\EnableTestAutomation` = 1 (the debug build's `--debug-port` lets
Playwright drive the protected viewer over CDP). It runs as alice, who owns device-01 after a
seed. Edge, because branded Chrome 137+ ignores `--load-extension`:

| ID    | Check                                                                                                                                                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P9-25 | The unpacked extension loads with its fixed ID `jhkemedbachcidmohmgpdjemkocgofnk`                                                                                                |
| P9-26 | In Edge, an E-only item isn't shown ("This item opens in the protected viewer"), the browser gets no Tier D license, and the extension has rudrm-agent open its protected viewer |
| P9-27 | In Edge, an item allowing E and D renders as Tier D, with an "Open in protected viewer" button                                                                                   |
| P9-28 | In the protected viewer, the E-only item renders as Tier E with capture "protected"; its license is tier E and records device-01                                                 |
| P9-29 | A screen capture (BitBlt) of the protected viewer's rectangle shows only the magenta backdrop behind it. Control: the same window with `--no-protect` shows the page             |
| P9-30 | A 60 s Tier E lease renews in the protected viewer, with a fresh token from the agent                                                                                            |
| P9-31 | device-01 is revoked mid-view: the next attestation is refused and the view closes ("couldn't prove it's managed"), with no page errors                                          |
| P9-32 | Navigating the protected viewer away from the item is refused                                                                                                                    |
| P9-33 | The release build refuses `--debug-port` (test switches need a debug build and the registry switch)                                                                              |

Also checked by hand this phase:

- rudrm-agent attests, and the Office smoke test redeems, leases and renews a clip, over the
  hybrid-only server.
- `viewer-browser.mjs` on an E-only item as bob shows "This item needs a managed device" and
  requests no license.
- rudrm-agent launched exactly as Chrome launches a native host (`rudrm-agent.exe
chrome-extension://<id>/ --parent-window=0`, a framed `attest` message on stdin) returns an
  attestation token.

Hardening checks added 2026-12-09 (Vitest, scripted):

| ID    | Check                                                                                                                                                                                                             |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P9-40 | A certificate revoked at the CA (`user-pki.sh remove`: new CRL, person still active in the database) is refused within seconds, with no restart; others are unaffected and Admin → People shows it revoked (T-08) |
| P9-41 | 80 quick share requests from one certificate get 429 with `Retry-After` after the burst of 60; another certificate, and the same one on another route group, aren't limited (T-16)                                |
| P9-42 | A temporary trigger makes one audit insert fail: the person it would have recorded isn't created; once the trigger is gone the same request works and is audited (T-13)                                           |
| P9-43 | A share whose range is malformed (unknown kind, fractional, string, negative or missing index, not an object) is a 400 before any rights check; a well-formed range still works                                   |

Cross-site requests, monitoring and the log store, added 2026-12-12 (T-21; P9-50 and P9-52 in
Vitest, `p9-cross-site.test.ts`; P9-54, P9-63 and P9-64 in `p9-log-shipping.test.ts`; P9-56 and P9-57 in `p9-proxy.test.ts`; P9-58 to P9-62 in `p9-kms.test.ts`; P9-51 in a real browser: `PLAYWRIGHT_HOME=<dir> node
tests/manual/csrf-browser.mjs [--channel msedge]`):

| ID    | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P9-50 | State-changing requests from another site are refused: form-encoded with `Sec-Fetch-Site: cross-site` (403), a foreign or `null` `Origin` (403), `same-site` (403), a form or `text/plain` body without browser headers (415); no share is created. Same-origin fetches, JSON without browser headers (rudrm-agent, scripts), `Sec-Fetch-Site: none` and GETs still work                                                                                                                                                          |
| P9-51 | Browser: a page on `http://127.0.0.1:<port>` auto-submits a form to `POST /api/share` while bob's certificate is available. Expect 403 and no share. **Before the fix this returned 200 and shared a whole Tier E item with carol**                                                                                                                                                                                                                                                                                               |
| P9-52 | The server's metrics (`:9464/metrics` inside the container, not published) count requests by route and status, cross-site refusals, certificate refusals, operation timings and audit events; they contain no UUIDs, emails or titles; any other path is 404                                                                                                                                                                                                                                                                      |
| P9-53 | Monitoring (by hand): `docker compose --profile opensearch up -d`, sign in at http://127.0.0.1:5601 (admin / `OPENSEARCH_ADMIN_PASSWORD`, default `Rudrm-Dev-2026`). Dashboards → **RUDRM - Server metrics** has data in every panel after running the API suite; Alerting lists the 13 `RUDRM - ...` monitors, and after `p9-cross-site.test.ts` **cross-site attempts** goes to Triggered within 5 minutes. (Grafana and Prometheus were removed 2026-12-12, then restored 2026-12-23 as the optional `monitoring` profile; see P9-98.)                                                     |
| P9-54 | Audit rows reach OpenSearch (automated when the `opensearch` profile is running): a new item's `content.created` row appears in `rudrm-audit` within seconds. Its document id is the audit id, it carries the actor's email and user number and `chain_ok: true`, and the count up to it equals Postgres's                                                                                                                                                                                                                        |
| P9-55 | OpenSearch (by hand): `docker compose --profile opensearch up -d`, then sign in at http://127.0.0.1:5601 (admin / `OPENSEARCH_ADMIN_PASSWORD`). "RUDRM - Audit & logs (OpenSearch)" draws every panel, with "Audited events" equal to `select count(*) from audit_log`. Alerting lists "lease burst" and "audit chain link break". Clearing the `audit_shipper_state` directory under `DRM_DATA_DIR` and restarting `audit-shipper` leaves `rudrm-audit/_count` unchanged. A forced server error (P9-42) is one log entry, not one per line |
| P9-56 | Passthrough proxy (automated when the `proxy` profile is running): requests without a client certificate are rate limited per real client behind the proxy. One client using up its allowance through the proxy is also limited when it connects directly, while another client through the same proxy is not. Also by hand: `DRM_SERVER=https://localhost:443 npm test` passes in full, and `drm-client.mjs` through it reports `TLS group: X25519MLKEM768`                                                                      |
| P9-57 | The proxy-protocol port (8445) accepts only the proxy: a connection from anywhere else is closed before TLS, even with a well-formed `PROXY` line naming another address                                                                                                                                                                                                                                                                                                                                                          |
| P9-63 | Server metrics reach OpenSearch (automated when the `opensearch` profile is running): the newest `rudrm_*` sample in `rudrm-metrics-*` is under 90 s old, and no `label` contains an email address or a UUID                                                                                                                                                                                                                                                                                                                      |
| P9-64 | Every metrics monitor is loaded (11 over `rudrm-metrics-*`) and a dry run of each has no input or trigger error                                                                                                                                                                                                                                                                                                                                                                                                                   |

Key backend, added 2026-12-12 (T-11; `p9-kms.test.ts`). P9-58 runs with any backend; P9-59 to
P9-62 need a key server, `$env:KMS_PROVIDER="kmip"; docker compose --profile kms up
-d` (Eviden KMS) or `$env:KMS_PROVIDER="openbao"; docker compose --profile openbao
up -d` (OpenBao), from `deploy/`, and test whichever one the server uses; they're skipped
otherwise. Run them once with each:

| ID    | Check                                                                                                                                                                                                                                                                                                                                                                                              |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P9-58 | `GET /api/license/signer` returns an ML-DSA-65 certificate issued by the PQ intermediate, in date, and a fresh license verifies against it; without a client certificate it's a 401                                                                                                                                                                                                                |
| P9-59 | Every new segment's `wrapped_dek` is `kmip:rudrm-kek:...` (or `openbao:rudrm-kek:vault:v1:...`), and the item opens end to end (license signed by the key server, lease, decrypt)                                                                                                                                                                                                                  |
| P9-60 | Eviden KMS refuses to export `rudrm-kek` or the private `rudrm-license` key, even to their owner (`Sensitive`); alice's certificate, from the same CA, can't encrypt with the KEK or sign with the license key. OpenBao: the server's token can encrypt but gets 403 on exporting either key, reading the KEK or making it exportable; alice's certificate can't log in to the `rudrm-server` role |
| P9-61 | Unwrap follows the stored format: a DEK wrapped by the file KEK still opens under `kmip`; a KMS-wrapped DEK with one bit flipped, or naming a key id the KMS doesn't have, fails                                                                                                                                                                                                                   |
| P9-62 | `npm run kms:rewrap -- --content <id>` with `KMS_PROVIDER=file` moves an item's DEKs to the file KEK, and with the key server's provider back again; it opens with the same text after each move                                                                                                                                                                                                   |

Device service, added 2026-12-13 (manual, on a machine installed from the MSI and enrolled as in
P9-79: `tests/manual/agent-service.ps1 -ContentId <tier E item>` in an elevated PowerShell in the
test VM). The signing rules themselves are `cargo test` (`device_service.rs`, `service_signer.rs`).

| ID    | Check                                                                                        |
| ----- | -------------------------------------------------------------------------------------------- |
| P9-65 | The `RudrmDevice` service is running as LocalSystem                                          |
| P9-66 | The test user, not elevated, can't list `C:\ProgramData\RUDRM\device`                        |
| P9-67 | `rudrm-agent attest` from a user shell is refused: "this program may not use the device key" |
| P9-68 | The protected viewer still opens a Tier E item                                               |
| P9-69 | With the service stopped, the viewer exits with "rudrm-agent device service isn't running"   |

TPM-backed device keys, added 2026-12-13 (`p9-device-tpm.test.ts`):

| ID    | Check                                                                                                                                                      |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P9-70 | With a TPM key on the device row, a request with both signatures attests; the token and the `device.attested` audit row say `keyStorage: tpm`              |
| P9-71 | The ML-DSA signature alone: 401 "TPM signature required"                                                                                                   |
| P9-72 | A TPM signature over something else, or from another key: 401 "TPM signature does not verify"; the clip routes require it too                              |
| P9-73 | A device without a TPM key still attests, with `keyStorage: software`                                                                                      |
| P9-74 | (By hand) `$env:DEVICE_REQUIRE_TPM="1"; docker compose up -d nuxt-mtls`: device-01 gets 401 "device has no TPM key". Unset it and `up` again |

Device enrollment, added 2026-12-13 (`p9-device-enroll.test.ts`):

| ID    | Check                                                                                                                                                                                                                                                              |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P9-75 | An admin enrolls a certificate from `pki/device-pki.sh` with a TPM key; attesting with both keys works, as `keyStorage: tpm`, and `device.enrolled` is audited                                                                                                      |
| P9-76 | Someone who isn't an admin gets 403                                                                                                                                                                                                                                |
| P9-77 | A certificate from the user CA, for another device name, or with a private key, is refused; so is a TPM key that isn't ECDSA P-256                                                                                                                                 |
| P9-78 | The same certificate again: 409                                                                                                                                                                                                                                    |
| P9-79 | (By hand, test VM with the MSI) `rudrm-agent enroll`, `device-pki.ps1`, `POST /api/admin/devices`, `enroll --set-device-id`, restart the service ([people and devices guide](/configure/people)): a Tier E view works and `device.attested` says `keyStorage: tpm` |

Tier E lease proofs, added 2026-12-13 (`p9-tier-e-lease.test.ts`):

| ID    | Check                                                                                                                                                                 |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P9-80 | A browser Tier E lease with the licensed device's signature over `tier-e-lease`, the license, KEM key, segments and previous lease: 200                               |
| P9-81 | An attestation token alone: 403 "tier E lease needs a device proof"                                                                                                   |
| P9-82 | A proof signed for another KEM key: 401                                                                                                                               |
| P9-83 | A renewal whose proof leaves out `previousLeaseId`: 401; with it: 200                                                                                                 |
| P9-84 | The same proof twice: 401, nonce reused                                                                                                                               |
| P9-85 | A device other than the one the license was issued to: 403                                                                                                            |
| P9-86 | `viewer-tier-e.mjs`: in the protected viewer a Tier E item renders with the lease keys held by rudrm-agent (`data-key-holder="agent"`); the page constructs no Worker |
| P9-87 | `viewer-tier-e.mjs`: after the lease renews at 80 %, the agent decrypts a segment under the new lease                                                                 |
| P9-88 | `viewer-tier-e.mjs`: a pushed revoke blanks the page, and a later `decrypt` gets "no key for segment"                                                                 |

Viewer process lock-down, added 2026-12-13 (`cargo test harden` covers the rest):

| ID    | Check                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P9-89 | (By hand) `New-Item -Force HKCU:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments \| New-ItemProperty -Name rudrm-agent.exe -Value "--remote-debugging-port=9222"`, then `rudrm-agent viewer --content <id>`: it refuses with "WebView2 policy AdditionalBrowserArguments is set for rudrm-agent.exe; the protected viewer won't open", and no window loads. Afterwards `Remove-ItemProperty` the value |

The add-in checks the agent, added 2026-12-13 (`office-addin/Rudrm.Office.Smoke`):

| ID    | Check                                                                                                                                                                                                                                                                              |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P9-90 | With no agent running, `Rudrm.Office.Smoke --squat-test` takes the pipe name itself: the client throws "the process serving the RUDRM pipe is not rudrm-agent" and the squatter receives nothing                                                                                   |
| P9-91 | With `HKCU\Software\RUDRM` `EnableTestAutomation` = 1 and `TestAgentPath` = the debug `rudrm-agent.exe`, and that agent's `pipe-server --allow-any-client` running, the smoke test's `hello` succeeds (Debug builds only; an installed add-in accepts only the MSI's `InstallDir`) |
| P9-92 | (Test VM) `sc.exe qfailure RudrmDevice` shows three restart actions; after `Stop-Process -Id <service pid> -Force` the service is running again within 15 s                                                                                                                        |
| P9-93 | `cargo test`: `clients_that_hang_up_do_not_stop_the_service` (4000 connect-and-hang-up clients, then `hello` still answers)                                                                                                                                                        |
| P9-94 | On a machine with no device service, `rudrm-agent pipe-server` keeps running; `pipe-call '{"op":"hello"}'` reports `deviceError`, and other ops fail with it                                                                                                                       |
| P9-95 | On such a machine, `rudrm-agent viewer --content <id> --show-errors` (how the extension starts it) shows a message box titled "RUDRM" with the reason                                                                                                                              |
| P9-96 | `logs.localhost` reaches OpenSearch Dashboards only when the front door is bound to 127.0.0.1; with `PROXY_BIND=0.0.0.0` nginx sends that name to the app (automated, `p9-proxy.test.ts`) |
| P9-97 | `db:seed` with `SEED_ADMIN_CERT` adds that administrator and none of the sample people (automated, `p9-proxy.test.ts`) |
| P9-98 | Monitoring profile restored (automated when it runs, `p9-monitoring.test.ts`; skipped otherwise): `docker compose --profile monitoring up -d` — Prometheus targets `rudrm` and `postgres` are up, its `rudrm` alert rules are loaded, a PromQL query over `rudrm_process_resident_memory_bytes` returns data, and Grafana (127.0.0.1:3300) lists the four provisioned RUDRM dashboards with the Prometheus datasource. By hand: the Overview dashboard has data in every panel after running the API suite, and a p95 lease panel shows percentiles the OpenSearch dashboard cannot |
| P9-108 | Turn off **Copy to Word**: the Word clip is revoked; a PowerPoint clip and an open view are not (automated, `p9-rights-off.test.ts`) |
| P9-109 | The clip lease refuses on the policy alone, without a revocation (automated, `p9-rights-off.test.ts`) |
| P9-110 | Turn sharing off: recipients' shares of that kind and their licenses end; the creator's own shares stay (automated, `p9-rights-off.test.ts`) |
| P9-111 | Turn View off: the live license is revoked and the open viewer gets the push (automated, `p9-rights-off.test.ts`) |
| P9-112 | A sharer cut back to a snippet loses their wider share; a share inside the snippet stays (automated, `p9-rights-off.test.ts`) |
| P9-113 | An edit that removes no right revokes nothing (automated, `p9-rights-off.test.ts`) |
| P9-114 | Two people who share with each other both lose access when the source is removed (automated, `p9-rights-off.test.ts`) |
| P9-115 | A newer, narrower share to a sharer doesn't end what their wider one allows (automated, `p9-rights-off.test.ts`) |
| P9-116 | A share made while an edit is being saved waits for it and follows the new rules (automated, `p9-rights-off.test.ts`) |

**Known flaky check: T-03.** About 1 run in 3, the 2 MB upload in T-03 gets no answer and the test
times out after 30 s. Reproduced with a plain Node client, with and without a client
certificate: the server sometimes never sends its early 413 for a body it hasn't read, and logs
nothing. It predates the 2026-12-09 changes; reading and discarding the body before answering
didn't fix it. Not yet diagnosed. A re-run passes.

Still to come in this phase: the open findings in the threat model, the installer checks
P11-20 to P11-29 (`deploy/msi`), and a full re-run of this plan.

---

## Known issues found while writing this plan

These were found during the 2026-12-08 dry run. None were fixed as part of writing this plan.

| #   | Issue                                                                                                                                                             | Where                                         | Effect                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **Fixed 2026-12-08.** `app.vue` had no `<NuxtPage />`, and `/_nuxt/*.js` chunks weren't served (`node-listener` has no static handler)                            | `server/app/app.vue`, `server/nuxt.config.ts` | Blocked phase 4 until fixed ([P4-00](#p4-00-check-viewer-route-renders-and-its-scripts-load))                                        |
| 2   | **Fixed 2026-12-08** (admin role, P8-14). `GET /api/admin/audit/verify` had no admin check: any enrolled user (bob, carol) can call it                            | `server/server/api/admin/audit/verify.get.ts` | Exposes audit chain status to every user. Low impact now (no row contents returned), but the "admin" path name is misleading         |
| 3   | Audit verify returns HTTP 200 when the chain is broken                                                                                                            | same                                          | Monitoring that checks only the status code won't notice tampering                                                                   |
| 4   | mallory (revoked cert) is listed in `/api/users/directory` and can be sent shares                                                                                 | `users/directory.get.ts`, `share.post.ts`     | Revocation is cert-level only; the user stays `active` and `canReceive`. Harmless while she has no other cert, but worth deciding on |
| 5   | ~~The viewer never renews its lease, doesn't subscribe to `/api/events`, and doesn't clear content on lease expiry~~ **Fixed** in milestone 9 (threat model T-07) | `server/app/pages/viewer/[id].vue`            | Checked by `tests/manual/viewer-lifecycle.mjs`                                                                                       |
| 6   | The PKI guide said Git Bash's curl is OpenSSL-based; on the test machine it's Schannel                                                                | [PKI guide](/install/pki)                     | Corrected in the README; this plan uses the Node helper instead of curl                                                              |

---

## Phase 10 - Fleet enrollment

Design: `docs/superpowers/specs/2026-12-14-fleet-enrollment-design.md`. A device belongs to no one
and has no certificate; it is admitted by a company machine certificate or by an administrator.
Automated rows run with `npm test` (`tests/api/p10-*.test.ts`); the machine-certificate test CA is
`pki/test-machine-ca.sh` (`init` runs inside the tests).

| ID               | Check                                                                                                                                                                                                                                                                                                                                                                                                                 | How                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| P10-01           | Bob and carol use the same device for Tier E; the license names the device, not a person                                                                                                                                                                                                                                                                                                                              | `p10-device-owners`                                                          |
| P10-02           | A retired device is refused at attestation (401 "device is not active")                                                                                                                                                                                                                                                                                                                                               | `p10-device-owners`                                                          |
| P10-03           | Removing a person leaves devices alone                                                                                                                                                                                                                                                                                                                                                                                | `p8-users`                                                                   |
| P10-04           | A disabled person gets nothing from an enrolled device                                                                                                                                                                                                                                                                                                                                                                | `p10-device-owners`                                                          |
| P10-05           | The binding is the device key: the attestation token's `cnf` is the key fingerprint on the device row                                                                                                                                                                                                                                                                                                                 | `p10-device-owners`                                                          |
| P10-10 to P10-15 | A new machine is queued with a code; asking again keeps one request; both signatures required; a rejected key stays rejected; requests expire after 30 days; the queue is capped                                                                                                                                                                                                                                      | `p10-enroll`                                                                  |
| P10-16 | A waiting machine that asks again gets the reason for this request, not the first one's (automated) |
| P10-17 | A PC without a TPM 2.0, or with only a TPM 1.2, waits with that reason and works once approved (automated) |
| P10-18 | What the PC says about its own TPM is shown on one line and cut short (automated) |
| P10-20 to P10-26 | A good company certificate enrolls at once (ECDSA and RSA); a certificate with no DNS name, the wrong purpose, expired, from another CA, revoked, or against an expired CRL, or no CA configured, queues with a reason (P10-22); a bad signature is a 401 and changes nothing; re-imaging retires the old device; a device must show its certificate again after 90 days; a queued machine that later shows one enrolls | `p10-machine-cert`                                                           |
| P10-30 to P10-34 | Only an admin; approve admits; deciding twice is 409; reject keeps out; retire revokes licenses                                                                                                                                                                                                                                                                                                                       | `p10-device-admin`                                                           |
| P10-35           | Admin → Devices in a real browser: a queued machine shows its code, is approved with the tick box, moves to Enrolled devices                                                                                                                                                                                                                                                                                          | `tests/manual/device-admin-browser.mjs` (Chrome, 2026-12-14: PASS)           |
| P10-40           | **On the test VM, with the MSI:** with `MachineCertIssuer` set and a test certificate in `LocalMachine\My`, the service enrolls within a minute with nothing run by hand; a Tier E item opens                                                                                                                                                                                                                          | **Not run** (see results below)                                              |
| P10-41           | **On the test VM:** with no issuer, a code appears in the tray, matches the console, and approving it enrolls within 5 minutes                                                                                                                                                                                                                                                                                         | **Not run**                                                                  |
| P10-42           | **On the test VM:** the machine-certificate signature (ECDSA via CNG, RSA-PSS) verifies on the server                                                                                                                                                                                                                                                                                                                 | **Not run**. The unit tests cover certificate selection and status text only |

**Results, 2026-12-14.** P10-01 to P10-35 pass (full API suite at the end of task 4: 188 passed, 11
skipped, no failures; the three failures present before this work also pass now). The VM rows P10-40 to P10-42
were **not run**: they need the MSI rebuilt, a stopped test VM started and a certificate imported
into `LocalMachine\My`, which couldn't be scripted here (`VBoxManage guestcontrol` hangs on that
VM). Until they are run, the agent's side of the machine-certificate path is unverified end to end.

## Phase 11 - Single installer

Design: `docs/superpowers/specs/2026-12-14-single-installer-design.md`; how to install:
[Windows install guide](/install/windows-msi). Rows marked **VM** need the Windows test VM (`tests/vm/README.md`); never
install the MSI on the dev machine.

| ID     | Check                                                                                                                                                                                                                                                           | How                                                          |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| P11-01 | The extension answers `ping` on the configured server's page                                                                                                                                                                                                    | `tests/manual/viewer-tier-e.mjs` (Edge, **PASS 2026-12-14**) |
| P11-02 | `open-viewer` with a non-UUID is refused                                                                                                                                                                                                                        | same (PASS)                                                  |
| P11-03 | A page on another origin gets no answer                                                                                                                                                                                                                         | same (PASS)                                                  |
| P11-04 | No extension, E-or-D item: Tier D shows; the button is a `rudrm://open?content=<id>` link and nothing else                                                                                                                                                      | same (PASS)                                                  |
| P11-05 | No extension, E-only item: nothing shown; the link is offered                                                                                                                                                                                                   | same (PASS)                                                  |
| P11-06 | `rudrm://` argument parser: only `rudrm://open?content=<uuid>`; no server, user, extra parameter, userinfo, port, fragment, encoding                                                                                                                            | `cargo test` in `agent/` (`link.rs`, PASS)                   |
| P11-07 | The store package has no `key`, no `externally_connectable`, no `test-server.json`                                                                                                                                                                              | `extension/build-package.ps1`                                |
| P11-10 | The built MSI has features TierD > Office > TierE, the protocol, the launch condition, the CA/WebView2 errors, the setup page                                                                                                                                   | `deploy/msi/check-msi.ps1` (PASS)                            |
| P11-11 | `build-msi.ps1 -ChromeExtensionId/-EdgeExtensionId` rejects a bad ID and writes the IDs into the host manifest and policy properties                                                                                                                            | build with test IDs (PASS)                                   |
| P11-20 | **VM:** `ADDLOCAL=TierD SERVER=... CABUNDLE=...` installs settings and the CA copy only (no service, no add-ins, no protocol)                                                                                                                                   | not run                                                      |
| P11-21 | **VM:** `ADDLOCAL=TierD,Office` adds the service, add-ins and Run key; no protocol or browser policy                                                                                                                                                            | not run                                                      |
| P11-22 | **VM:** all three: protocol, host registration, browser policy values (`WRITEBROWSERPOLICY=1`); with `=0` none; an existing `AutoLaunchProtocolsFromOrigins` entry and an existing forcelist entry survive install and uninstall; the link opens with no prompt | not run                                                      |
| P11-28 | **VM:** double-clicking the MSI shows the setup page (no launch condition stops it); Modify removing Tier E removes its policy; a failed install leaves no trusted root or policy                                                                               | not run                                                      |
| P11-29 | **VM:** install with Office or Tier E: the last page shows the TPM and the enrollment result. Without a machine certificate it shows the code listed in **Admin → Devices** and the reason; after approval, reinstalling shows **Enrolled**. With the server unreachable it says **Not enrolled yet**; with the VM's TPM removed, **Not possible without a TPM 2.0** |
| P11-23 | **VM:** silent install without `SERVER=` fails with the message; B or C without `CABUNDLE=` fails                                                                                                                                                               | not run                                                      |
| P11-24 | **VM:** by hand, the setup page rejects `http://...` and a missing CA path for B/C; a CA path that does not exist fails the install, rolls back, and the reason is in `C:\ProgramData\RUDRM\msi-setup.log`; with a good path the install completes | not run                                                      |
| P11-25 | **VM:** `TRUSTCA=1` adds the roots; uninstall removes only those; a root that was already trusted stays                                                                                                                                                         | not run                                                      |
| P11-26 | **VM:** upgrade over the previous MSI with no properties keeps features, server and CA; uninstall removes the protocol, policy values and files, and keeps `ProgramData\RUDRM\device`                                                                           | not run                                                      |
| P11-27 | **VM:** clicking a `rudrm://open?content=<id>` link opens the protected viewer; a malformed link shows a message box                                                                                                                                            | not run                                                      |

**Results, 2026-12-14.** P11-01 to P11-11 pass. **P11-20 to P11-27 were not run**: the installer
(including `rudrm-setup.ps1`, the setup page as rendered, the upgrade feature carry-over and the
protocol handler) has never been installed. Until they are run, none of the installer's behavior
on a real PC is verified, only its tables and the agent, extension and page parts above.

## Phase 12 - Print requests

**What it proves:** printing is off unless the creator allows asking; each print is one approval
by the creator, with the requester's justification; the requester is notified; a print without
watermark needs a second "are you sure" and only then can un-watermarked tiles be fetched.
API rows are `tests/api/p12-print.test.ts`; browser rows are `PLAYWRIGHT_HOME=<dir> node
tests/manual/print-browser.mjs [--channel msedge]`. Diagram 17 in `message-flows.html`.

| ID     | Step                                                                                                              | Expected                                                                                                                                                                                                              |
| ------ | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P12-01 | Create items with and without **Ask to print** for Tier D; bob asks on the one without                            | 403 `can't be requested`; `GET /api/content/:id` shows `canRequestPrint` true / false                                                                                                                                 |
| P12-02 | Ask with an empty or 501-character justification; ask as the creator; ask with no or an unenrolled certificate    | 400 `justification`; 400 `you made this item`; 401                                                                                                                                                                    |
| P12-03 | bob asks (alice listens on `/api/events`); ask again; ask for the clean kind                                      | 200 and alice gets a `print-request` event, her pending count rises by one; second ask 409 `already asked`; the clean ask 200 (its own request); alice's list shows the justification, bob's shows both, carol's none |
| P12-04 | bob tries to decide; alice decides with a bad value, then approves                                                | 404; 400; 200 and bob gets `print-decided` `approved`; a second decision 409                                                                                                                                          |
| P12-05 | carol, then bob, spends the approval; bob again; bob spends the still-pending clean request                       | 404; 200; 409 `already used`; 409 `isn't approved`                                                                                                                                                                    |
| P12-06 | alice declines bob's clean request                                                                                | bob gets `print-decided` `declined`; using it 409; bob can ask again                                                                                                                                                  |
| P12-07 | bob requests `?clean=1` image tiles before asking, after asking, after approval, then after spending the approval | 403 `no approved clean print` the first three times; 200 after, and the plaintext differs from the watermarked tile; after 2 minutes 403 again                                                                        |
| P12-20 | bob opens an item that allows asking; **Request print…**, types a reason, **Send request**                        | "Print request sent"; the button reads "Print request sent" and is disabled. Same for **Request print without watermark…**                                                                                            |
| P12-21 | alice opens **Requests**                                                                                          | The print requests are in the same **Waiting for you** list as extension requests, with the justifications; the nav badge counts them                                                                                 |
| P12-22 | alice approves the plain one                                                                                      | bob gets a toast "Print approved" and the button becomes **Print…**                                                                                                                                                   |
| P12-23 | alice approves the one without watermark                                                                          | A dialog asks "Are you sure?" naming the person and item; **Cancel** leaves it pending; **Yes, approve** approves                                                                                                     |
| P12-24 | bob is told of the clean approval                                                                                 | Toast "Print without watermark approved"; the button becomes **Print without watermark…**                                                                                                                             |
| P12-25 | By hand: bob presses **Print…**, then **Print without watermark…** on an image item                               | The print preview shows the content without toolbar; the first keeps bob's watermark, the second has none; the button goes back to "Request print…"; Ctrl+P without an approval prints nothing                        |

## Phase 14 - Protected clips in email

Automated: `tests/api/p14-outlook.test.ts` (P14-01 to P14-08, server rules), `tests/e2e/viewer.spec.ts`
(P14-10, what Copy to Outlook puts on the clipboard), `office-addin/Rudrm.Office.Tests` (markers and
the window), `cargo test` (pipe client and signing rules).

By hand in classic Outlook with an agent running, **none run yet**:

| ID | Step | Expected |
|---|---|---|
| P14-20 | Paste a copied reference into a mail, send it to an addressed reader, open it, choose **RUDRM → Show protected content** (reading pane and open message). | The content appears in its own window. The message body is unchanged. |
| P14-21 | Screenshot or screen-share while the window is open. | The window is black or missing. |
| P14-22 | Try Ctrl+C, Ctrl+A, right-click and drag in the window. | Nothing reaches the clipboard. |
| P14-23 | Open the message as someone without access. | The window shows the reason, no content. |
| P14-24 | Leave the window open, remove the reader's access, wait for the renewal. | The window blanks with the reason. |
| P14-25 | Stop the agent, choose the button. | The window says the agent can't be reached. |

## Reset and cleanup

- **Fresh data, same PKI:** from `deploy/`, run `docker compose down`, delete the
  `postgres_data` and `rustfs_data` directories under `DRM_DATA_DIR` (default `deploy/data`), then repeat [0.3](#03-build-the-pki-and-start-the-stack)
  steps 2-3.
- **New PKI:** rebuild it, then follow [Rebuild or remove the PKI](/maintain/rebuild-pki) (remove old
  browser certs, re-import, re-seed, restart).
- **Stop everything:** `cd deploy && docker compose down`.
- Delete the helper's output folders (`tiles-*`) and `tests/manual/fixtures/test-image.png`
  when done. The image is regenerated by `make-image`.

---

## Results sheet

Copy this table and fill it in for each run. Use **Pass**, **Fail**, **Blocked**, or **Known
gap**, and note the OS and browser.

| Run date | Tester | OS  | Browser(s) | Commit / build |
| -------- | ------ | --- | ---------- | -------------- |
|          |        |     |            |                |

| ID            | Result | Notes |
| ------------- | ------ | ----- |
| P1-01 … P1-15 |        |       |
| P2-01 … P2-12 |        |       |
| P3-01 … P3-17 |        |       |
| P4-00 … P4-17 |        |       |
| P5-01 … P5-14 |        |       |
| P5-20 … P5-31 |        |       |
| P6-01 … P6-12 |        |       |
| P7-01 … P7-48 |        |       |
| P8-01 … P8-64 |        |       |
| T-01 … T-10   |        |       |
| P9-20 … P9-43 |        |       |
| P9-50 … P9-55 |        |       |

For any **Fail**, record the command, the full output, and the server log around that time
(`cd deploy && docker compose logs --since 5m nuxt-mtls`).

### Re-run 2026-12-09 (clean database)

Windows 11, headless Chrome and headed Edge (Playwright), commit `a13c879`. The database was
reset first (`drop schema` + migrate + seed; a dump of the old one is in `deploy/backups/`,
which is gitignored). The audit chain restarted, so the fork at entry 694 is gone.

| ID                                                                       | Result      | Notes                                                                                                                                                      |
| ------------------------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vitest, all scripted rows incl. timed (P3-13, P3-14, P6-04)              | **Pass**    | `npm run test:slow`: 130 of 130. P8-18 (audit chain) passes again. T-03 is flaky (see phase 9) and passed this run                                         |
| P4 text, image, document (`viewer-browser.mjs`)                          | **Pass**    | Including P4-09 (blur and tab switch), P4-11, P7 clip buttons, no console errors                                                                           |
| P5-13 snippet share in the viewer                                        | **Pass**    | carol sees only her two paragraphs                                                                                                                         |
| P8-20 … P8-34 (`creator-browser.mjs`)                                    | **Pass**    | 15 of 15 on the second run. The first run stopped after P8-32 with no result for the last four and no error printed; not reproduced                        |
| P9-20 … P9-24 (`viewer-lifecycle.mjs`)                                   | **Pass**    |                                                                                                                                                            |
| P9-25 … P9-33 (`viewer-tier-e.mjs`, Edge)                                | **Pass**    | After pointing the agent's `rudrm-agent-config.json` at device-01's new id: re-seeding gives the device a new UUID, and the first run failed P9-28 on that |
| rudrm-agent `cargo test`                                                 | **Pass**    | 13 of 13                                                                                                                                                   |
| Phase 7 Office scripts (`word-phase7.ps1`, `ppt-phase7.ps1`)             | **Not run** | They go through the running agent pipe server, which still holds device-01's old id; it needs a restart first                                              |
| Rows by hand (P1-10 to P1-15, P4-03 to P4-07, P4-12, P6, P7 UI blocking) | **Not run** | Need a person at the keyboard                                                                                                                              |

After a database reset, update the device id in `agent/target/{debug,release}/rudrm-agent-config.json`
(`select id from devices where name like '%device-01%'`) and restart the agent's pipe server.

## Phase 13 - TPM attestation

Design: [TPM attestation](/history/tpm-attestation-design). Settings: [Enroll a device](/configure/devices).
The API rows use a software TPM (`tests/lib/tpm.mjs`); the `require` rows restart the test stack's
app and are skipped on any other stack.

| ID               | Check | How |
| ---------------- | ----- | --- |
| P13-01 to P13-05 | `report`: a genuine TPM is admitted at once and recorded as verified; an untrusted maker, wrong secret, reused challenge or other key is not | `npm test` |
| P13-06, P13-07   | A boot report records what is unsafe and blocks nothing; a forged log or stale quote is refused | `npm test` |
| P13-09           | Other challenge requests don't push out a machine's own | `npm test` |
| P13-10 to P13-12 | `require`: a company certificate alone queues; approving or allowing an unverified machine exempts it | `npm test` |
| P13-13 to P13-15 | `require`: only a quote of a passing, reported boot works, over exactly the boot PCRs; an admin can override | `npm test` |
| P13-16, P13-17   | A re-imaged PC replaces its old device; a TPM an administrator retired or rejected waits, even with new keys | `npm test` |
| P13-18, P13-19   | A PC without a TPM works once approved, also with `DEVICE_REQUIRE_TPM=1`; a company certificate alone doesn't admit it | `npm test` |
| P13-30           | **Physical TPM:** `cargo test certifies_a_key_on_real_hardware -- --ignored` in `agent/` | By hand |
| P13-31           | **Physical TPM, elevated:** `cargo test opens_the_servers_challenge -- --ignored` | By hand |
| P13-32           | **Fleet PC with the MSI**, server on `report`: Admin → Devices shows **Verified** and **Boot checked**; then `require`, and Tier E still works | By hand |
| P13-33           | The **Allow without check…** button and boot messages in a browser | By hand |
| P13-34           | `pki/tpm-makers.ps1` fetches the makers' certificates, and a physical PC's TPM certificate is accepted with them | By hand |
| P13-35           | **VM without a TPM, with the MSI:** the last page says no TPM was found and shows a code; Admin → Devices shows **No TPM**; after approval Tier E works | By hand |

**Results, 2026-12-22.** P13-01 to P13-15 pass. P13-30 and P13-31 pass on an Infineon TPM, and that
machine's quote and boot log pass the server's checks. P13-32 and P13-33 have **not been run**.

**Results, 2026-12-23.** P13-01 to P13-19 pass. P13-34 passes on an Infineon TPM. P13-35 has **not been run**,
and neither has automatic admission of a physical PC by the installed service (P13-32).
