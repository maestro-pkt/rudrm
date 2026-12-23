# Fleet Device Enrollment Implementation Plan

> **Historical — executed (2026-12-14).** This plan has been implemented; do not re-implement
> it. Unchecked tasks, branch/co-author constraints and the dead spec path below are the
> original plan. Live guidance: [Enroll a device](/configure/devices). (Test-plan rows
> P10-40…42 VM enrollment checks remain not-run — see test plan.)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Windows PC enrolls itself as a RUDRM device, at once with a company machine certificate, otherwise after an admin approves it, and any enrolled person can use it.

**Architecture:** Devices stop belonging to people and stop having certificates: the `devices` row holds the public keys and is the authority. One unauthenticated endpoint, `POST /api/enroll`, serves first enrollment, polling and re-verification. The `RudrmDevice` service calls it and swaps in its signer once enrolled.

**Tech Stack:** Nuxt 4 / Nitro, Drizzle + Postgres, `node:crypto` (ML-DSA-65), `openssl` CLI, Rust (`rustls-cng`, `reqwest`), Vitest.

**Spec:** [fleet-enrollment design](fleet-enrollment-design.md) (formerly
`docs/superpowers/specs/2026-12-14-fleet-enrollment-design.md`, which no longer exists)

## Global Constraints

- Work on branch `fleet-enrollment` in `S:\DRM`. The tree already has unrelated uncommitted changes: stage files by name, never `git add -A`.
- Signatures stay ML-DSA-65, plus ECDSA P-256 from the TPM. No CA private key on the server.
- `DEVICE_REVERIFY_DAYS` default 90; the agent re-verifies every 30 days; unapproved requests expire after 30 days; `DEVICE_ENROLL_MAX_PENDING` default 500.
- A missing or out-of-date company CRL means **queue**, never enroll. The server fetches no URL.
- Never install the MSI or the `RudrmDevice` service on the dev machine; use the test VM.
- Every server change has Vitest tests (`tests/api`), named by row id `P10-nn`.
- Schema: `npm run db:generate`, then `docker compose exec -T nuxt-mtls npm run db:migrate` (from `deploy/`).
- After a server change: `docker compose --profile pki restart nuxt-mtls`, wait for "RUDRM listening" in its log, then `npm test` from `tests/`.
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

- A retired or rejected machine posts `/api/enroll` again with the same keys: stays refused (Tasks 2, 4).
- A certificate from a CA the company didn't configure, including a public one in the container's system store: queued (Task 3).
- A second machine sends someone else's certificate without its key, or a signature over a different request: refused, and the real device is not retired (Task 3).
- The service starts before the network or server is reachable: keeps retrying, enrolls later without a restart (Task 5).
- The dev seed run again on a migrated database: device-01 still attests (Task 1).

## Tasks

### Task 1: Devices have public keys and no owner

**Files:**

- Modify: `server/server/db/schema.ts`, `server/server/db/seed.ts`, `server/server/utils/{device-auth,tier-e,license-token,lease-core}.ts`, `server/server/api/license.post.ts`, `server/server/api/attest/nonce.post.ts`, `server/server/api/admin/users/index.get.ts`, `server/server/api/admin/users/[id].delete.ts`, `server/app/pages/admin.vue`, `tests/api/util.ts`, `tests/api/p9-device-tpm.test.ts`
- Create: `server/drizzle/0012_*.sql` (generated, then hand-add the backfill)
- Delete: `server/server/api/admin/devices.post.ts`, `server/server/utils/device-certs.ts` (move `DEVICE_NAME_RE`, `isP256Spki` to new `server/server/utils/device-keys.ts`), `pki/device-pki.sh`, `pki/device-pki.ps1`, `tests/api/p9-device-enroll.test.ts`, `devicePki` in `tests/api/util.ts`
- Test: `tests/api/p10-device-owners.test.ts`

**Interfaces:**

- Produces: `devices` columns: `name`, `mldsaSpkiDer text`, `keyFingerprint text unique`, `tpmPublicKeySpkiDer`, `method device_method` (`machine_cert|approval|seed`), `machineIdentity text`, `verifiedAt timestamptz`, `approvedBy uuid -> users`, `status`; no `userId`. Both key columns are nullable; null means not enrolled.
- Produces: `keyFingerprint(spkiBase64: string): string` (uppercase hex SHA-256 of the DER) in `device-keys.ts`.
- Produces: `authenticateDevice(fields, purpose)` returns `{device, fingerprint: device.keyFingerprint, keyStorage}`.
- Produces: `requireDeviceAttestation(token: unknown, deviceId?: string | null)`; `AttestationPayload` has no `userId`.

- [ ] **Step 1: Write the failing tests** in `p10-device-owners.test.ts`, using `deviceId()`, `withDevice`, `createContent` and `license` as the neighbouring tests do:
  - `P10-01 any enrolled person uses the same device for Tier E`: bob then carol each license and lease an E item addressed to them with device-01, no database edits; all 200.
  - `P10-02 a retired device is refused`: set `devices.status='revoked'` with `psql` → `/api/attest/nonce` 404 `device not enrolled`; restore.
  - `P10-03 removing a person leaves devices alone`: add and remove a throwaway user → device-01 still attests.
  - `P10-04 a disabled person gets nothing from an enrolled device`: with bob disabled, `POST /api/license` and `POST /api/clip/pending` (with a valid device proof) are 401; restore.
  - `P10-05 the binding is the device key`: a clip license's `cnf["dev#S256"]` equals `select key_fingerprint from devices`.
- [ ] **Step 2:** `npx vitest run api/p10-device-owners.test.ts` (from `tests/`). Expected: P10-01 and P10-05 FAIL.
- [ ] **Step 3: Implement.** The migration copies `certs.public_key_spki_der` of each unrevoked device cert into `mldsa_spki_der`, computes `key_fingerprint` with `upper(encode(sha256(decode(..,'base64')),'hex'))`, sets `method='seed'`, then drops `user_id`. The seed sets the same three columns and still inserts device-01's `certs` row (mTLS `whoami` uses it). `withDevice` stops lending and keeps its signature. Remove the owner checks in `tier-e.ts`, `lease-core.ts` and `device-auth.ts`. Admin People drops the Devices column and the delete result drops `revokedDevices`. P9-70's payload assertion no longer expects `userId`.
- [ ] **Step 4:** Generate, migrate, `npm run db:seed` in the container, restart, `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `devices: keys in the database, no owner, no certificate`

### Task 2: `POST /api/enroll` and the queue

**Files:**

- Create: `server/server/api/enroll/nonce.post.ts`, `server/server/api/enroll/index.post.ts`, `server/server/utils/enrollment.ts`, `tests/api/p10-enroll.test.ts`
- Modify: `server/server/db/schema.ts` (+ migration), `server/server/middleware/mtls.ts` (add both exact paths to `DEVICE_SIGNED_PATHS`), `server/server/middleware/rate-limit.ts` (group `enroll` for both), `tests/lib/drm.mjs`

**Interfaces:**

- Consumes: `keyFingerprint`, `issueNonce`/`consumeNonce` keyed by the key fingerprint, `deviceSigningInput`, `purposeDigest`.
- Produces: table `device_enrollments`: `id`, `name`, `mldsaSpkiDer`, `tpmSpkiDer`, `keyFingerprint unique`, `machineIdentity`, `reason`, `status` (`pending|approved|rejected`), `deviceId`, `createdAt`, `decidedAt`, `decidedBy`.
- Produces: `POST /api/enroll/nonce {mlDsaSpki}` → `{nonce}`.
- Produces: `POST /api/enroll{mlDsaSpki, tpmSpki, name, nonce, signature, tpmSignature, machine?: {chain: string[], signature: string}}` → `{status:"enrolled", deviceId}` | `{status:"pending", code, reason}` | `{status:"rejected"}`. SPKI, DER certificates and signatures are base64.
- Produces: signed purpose `` `enroll\n${purposeDigest(`${mlDsaSpki}\n${tpmSpki}\n${name}\n${leafSha256Hex}`)}` `` where `leafSha256Hex` is `""` without `machine`.
- Produces: `shortCode(fingerprint): string` = first 12 hex digits as `XXXX-XXXX-XXXX`.
- Produces: `drm.mjs` `enrollRequest({mlDsa, tpm, name, machine?, purpose?}): Promise<{status, data}>` doing nonce + signing + post.

- [ ] **Step 1: Write the failing tests:**
  - `P10-10 an unknown machine is queued with a code`: status `pending`, `code` matches `/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/`, `reason` `no machine certificate`; one `device_enrollments` row, no `devices` row.
  - `P10-11 asking again keeps one request`.
  - `P10-12 both signatures and the digest are required`: missing TPM signature 401; signature over another name 401; non-P-256 `tpmSpki` 400; bad `name` 400; reused nonce 401.
  - `P10-13 a rejected key stays rejected` (set status with `psql`).
  - `P10-14 requests expire after 30 days` (backdate `created_at`; the next request creates a fresh row).
  - `P10-15 the queue is capped`: fill to the cap with `psql` → 429; clean up.
- [ ] **Step 2:** Run the file. Expected: FAIL with 401 `client certificate required`.
- [ ] **Step 3: Implement** `enrollment.ts` `handleEnroll(body): Promise&lt;EnrollReply&gt;`. Order: validate shapes and sizes (name `DEVICE_NAME_RE`, chain at most 5 certificates of 8 KB); consume nonce; verify ML-DSA and TPM; if a `devices` row has this fingerprint return `enrolled` or, when revoked, `rejected`; delete pending/rejected rows older than 30 days; then upsert the request. Audit `device.enroll_requested` (only when a row is created) in the same transaction.
- [ ] **Step 4:** Generate, migrate, restart, run the file. Expected: PASS.
- [ ] **Step 5: Commit** `enrollment: endpoint and approval queue`

### Task 3: Machine certificates and re-verification

**Files:**

- Create: `server/server/utils/machine-cert.ts`, `pki/test-machine-ca.sh`, `tests/api/p10-machine-cert.test.ts`
- Modify: `server/server/utils/{enrollment,device-auth}.ts`, `deploy/docker-compose.yml` (`DEVICE_ENROLL_CA_DIR: /pki/enroll-ca`, `DEVICE_REVERIFY_DAYS`), [deployment guide](/install/quick-start)

**Interfaces:**

- Produces: `checkMachineCert(chainDer: Buffer[], signed: Buffer, signature: Buffer): Promise<{ok:true, identity:string} | {ok:false, reason:string, badSignature?:true}>`.
- Produces: `pki/test-machine-ca.sh init | issue &lt;name&gt; [--no-san|--server-auth|--expired] | revoke &lt;name&gt; | crl [--expired]`, writing CA and CRL to `pki/out/enroll-ca/`, keys and certs to `pki/out/enroll-test/` (ECDSA P-256 and one RSA-2048 case).
- Machine signature, over the same bytes as the device signature, in TLS encoding: ECDSA P-256/SHA-256 or P-384/SHA-384 as DER; RSA-PSS SHA-256 with a 32-byte salt.

- [ ] **Step 1: Write the failing tests** (`beforeAll` runs `test-machine-ca.sh`; `afterAll` removes rows and both folders):
  - `P10-20 a good certificate enrolls at once`: `enrolled`; device `method='machine_cert'`, `machine_identity` = the DNS name lowercased; audit `device.enrolled` with `method`.
  - `P10-21 RSA works too`.
  - `P10-22 queued with a reason`, one case each: other CA, no DNS SAN, server-auth only, expired, revoked, CRL expired, no CA folder contents.
  - `P10-23 a signature that doesn't verify is 401` and leaves the existing device for that identity `active`.
  - `P10-24 re-image`: a second key with the same identity enrolls; the first device becomes `revoked`.
  - `P10-25 re-verify`: backdate `verified_at` 91 days → attest 401 `machine certificate`; post `/api/enroll` with the certificate → `enrolled`, then attest 200.
  - `P10-26 a queued machine that later presents a certificate enrolls`.
- [ ] **Step 2:** Run. Expected: FAIL, all `pending`.
- [ ] **Step 3: Implement.** Chain, purpose, dates and revocation in one call: `openssl verify -crl_check -purpose sslclient -no-CApath -no-CAstore -CAfile &lt;cas&gt; -untrusted &lt;chain&gt; -CRLfile &lt;crls&gt; &lt;leaf&gt;`, temp files, stderr's first error as the reason. Identity is the leaf's first DNS SAN, lowercased. Verify the signature with `node:crypto` against the leaf's public key. In `enrollment.ts`, an enrolled key that presents a valid certificate with its own identity updates `verifiedAt`; a new one retires other active devices with that identity (status `revoked`, a `revocations` row, audit `device.retired`). `device-auth.ts` refuses `method='machine_cert'` with `verifiedAt` older than the limit: 401 `this device has to prove its machine certificate again`.
- [ ] **Step 4:** `docker compose --profile pki up -d nuxt-mtls`, run `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `enrollment: company machine certificates and re-verification`

### Task 4: Approve, reject, retire

**Files:**

- Create: `server/server/api/admin/devices.get.ts`, `server/server/api/admin/device-enrollments/[id]/{approve,reject}.post.ts`, `server/server/api/admin/devices/[id]/retire.post.ts`, `server/app/components/DeviceAdmin.vue`, `tests/api/p10-device-admin.test.ts`
- Modify: `server/server/utils/revoke.ts`, `server/app/pages/admin.vue`

**Interfaces:**

- Produces: `GET /api/admin/devices` → `{pending: [{id,name,code,reason,machineIdentity,createdAt}], devices: [{id,name,method,status,keyStorage,machineIdentity,enrolledAt,verifiedAt,lastAttestationAt}]}`.
- Produces: `revokeDeviceLicenses(deviceId: string, actorId: string, reason: string): Promise<string[]>` covering `licenses.attestedDeviceId` and licenses of clip grants redeemed by the device.

- [ ] **Step 1: Write the failing tests:**
  - `P10-30 only an admin` (bob gets 403 on all four routes).
  - `P10-31 approve`: queued key → approve 200 → the next `/api/enroll` answers `enrolled`; device `method='approval'`, `approved_by` = alice; it attests.
  - `P10-32 approve twice is 409`; an unknown id is 404.
  - `P10-33 reject`: the machine then gets `rejected`.
  - `P10-34 retire`: attest 404 on the nonce; the Tier E license from that device and its clip license are revoked; `/api/enroll` with its keys answers `rejected`.
- [ ] **Step 2:** Run. Expected: FAIL with 404.
- [ ] **Step 3: Implement** the routes (`requireAdmin`, `assertUuid`, audit `device.enrolled` / `device.rejected` / `device.retired` in the change's transaction). `DeviceAdmin.vue`: a pending table (tick boxes, Approve selected, Reject) showing the code, and a devices table with Retire behind the same confirm dialog `admin.vue` uses; fetch on mount with `api()`, dates inside `&lt;ClientOnly&gt;`.
- [ ] **Step 4:** Restart, `npm test`; then open Admin in a browser as alice and approve one queued request. Expected: PASS and the row moves to devices.
- [ ] **Step 5: Commit** `console: approve, reject and retire devices`

### Task 5: The service enrolls itself

**Files:**

- Create: `agent/src/enroll_client.rs`
- Modify: `agent/src/{enroll,device_service,main}.rs`

**Interfaces:**

- Consumes: the wire format of Task 2.
- Produces: `enroll::load_or_create_keys(data_dir: &Path) -> Result<(DeviceKey, TpmKey), String>` (the current `make_keys` without `enroll.json`).
- Produces: `enroll_client::request_purpose(mldsa_spki_b64, tpm_spki_b64, name, leaf_sha256_hex) -> String`.
- Produces: `enroll_client::Outcome { Enrolled { device_id }, Pending { code, reason }, Rejected }` and `async fn run_once(cfg: &AgentConfig, keys: &(DeviceKey, TpmKey), name: &str) -> Result<Outcome, String>`.
- Produces: `enroll_client::next_delay(last: &Result<Outcome, String>) -> Duration`: pending or error 5 min, rejected 1 h, enrolled 24 h.
- Produces: `pub type SharedSigner = Arc<RwLock&lt;Signer&gt;>`; `serve(pipe_name, signer: SharedSigner, test_callers)`.
- Produces: `ProgramData\RUDRM\enrollment.json` `{"status","code","reason","verifiedAt"}`, readable by users.

- [ ] **Step 1: Write the failing tests** (`cargo test`):
  - `request_purpose_matches_server`: inputs `"a","b","pc-1",""` give `"enroll\n" + purpose_digest("a\nb\npc-1\n")`.
  - `next_delay_by_outcome`: the four values above.
  - `signer_can_be_swapped_while_serving`: start `serve` with an `Err` signer, `hello` returns the reason; write an `Ok` signer into the lock; `hello` on a new connection returns its device id.
  - `reverify_due`: `due(verified_at, now)` is false at 29 days, true at 30.
- [ ] **Step 2:** `cargo test` (from `agent/`). Expected: compile failure.
- [ ] **Step 3: Implement.** In `service_body`, when settings come from the machine (`!user_supplied`), there is no `DeviceKey` and no `device.json` or a re-verification is due, spawn a loop beside `serve`: `run_once`, write `enrollment.json`, on `Enrolled` write `device.json` (reuse `set_device_id`), load `TpmSigner` into the lock, sleep `next_delay`. Errors are logged and retried. HTTPS trusts only `cfg.ca_bundle`, as `DeviceApi::new` does without a user. Remove `enroll --out` and `--set-device-id`.
- [ ] **Step 4:** `cargo test` and `cargo build --release`. Expected: PASS.
- [ ] **Step 5: Commit** `agent: the device service enrolls itself`

### Task 6: Machine certificate and status in the agent

**Files:**

- Create: `agent/src/machine_cert.rs`
- Modify: `agent/src/{config,enroll_client,main,tray}.rs`, `agent/src/signer.rs` (test struct literal), `deploy/policy/rudrm.admx`, `deploy/policy/en-US/rudrm.adml`

**Interfaces:**

- Consumes: `request_purpose`, the signature encoding of Task 3.
- Produces: `AgentConfig.machine_cert_issuer: Option&lt;String&gt;` (registry `MachineCertIssuer`, JSON `machineCertIssuer`).
- Produces: `machine_cert::find(issuer_cn: &str) -> Result<MachineCert, String>` from `LocalMachine\My` (in date, usable private key, latest expiry wins); `MachineCert { chain: Vec<Vec&lt;u8&gt;>, leaf_sha256_hex: String }` with `fn sign(&self, data: &[u8]) -> Result<Vec&lt;u8&gt;, String>`.
- Produces: `rudrm-agent enroll status` (alias `enrollstatus`), no elevation.

- [ ] **Step 1: Write the failing tests:** `latest_unexpired_candidate_wins` (pure selection over `(not_before, not_after)` pairs: expired and future skipped, later `not_after` chosen) and `status_text` (`Pending` → `Waiting for approval. Code: AB12-CD34`; `Enrolled` → `Enrolled`; no file → `Not enrolled`).
- [ ] **Step 2:** `cargo test`. Expected: compile failure.
- [ ] **Step 3: Implement.** Sign with `rustls_cng::signer::CngSigningKey`, offering `ECDSA_NISTP256_SHA256`, `ECDSA_NISTP384_SHA384`, `RSA_PSS_SHA256`. No configured issuer, or no usable certificate: send no `machine` field and put the reason in the log. The tray adds a disabled menu line with `status_text`.
- [ ] **Step 4:** `cargo test`, `cargo build --release`. Expected: PASS.
- [ ] **Step 5: Commit** `agent: sign enrollment with the machine certificate`

### Task 7: Documents and the VM check

**Files:**

- Modify: [people and devices guide](/configure/people) (replace "Enrolla device"), [threat model](/security/threat-model) (both limits from the spec, new unauthenticated endpoint, T-05 change), `docs/message-flows.html` (enrollment and attestation diagrams), [manual test plan](/verify/test-plan) (phase 10), `CLAUDE.md`, `agent/README.md`, `deploy/msi/README.md`

- [ ] **Step 1:** Write the documents. [people and devices guide](/configure/people) must say how to export a company CA and CRL (AD CS) into `DEVICE_ENROLL_CA_DIR` and keep the CRL current.
- [ ] **Step 2:** On the test VM: install the MSI with `SERVER` and `CABUNDLE`, issue a machine certificate from `test-machine-ca.sh` into `LocalMachine\My`, set `MachineCertIssuer`, restart `RudrmDevice`. Expected: `enroll status` says `Enrolled` within a minute, and a Tier E item opens.
- [ ] **Step 3:** Retire it, delete `seed.sealed` and `device.json`, unset the issuer, restart. Expected: a code that matches the console; approving it enrolls within 5 minutes.
- [ ] **Step 4:** Record results in [manual test plan](/verify/test-plan), including anything that did not work.
- [ ] **Step 5: Commit** `docs: fleet enrollment`
