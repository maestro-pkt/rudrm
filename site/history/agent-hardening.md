# Plan: agent hardening

> **Historical — executed (2026-12-13).** This plan has been implemented (device service, TPM
> keys, DACLs, proof-bound Tier E leases). The body below is the original plan: unchecked
> boxes, future-tense steps and stale "next migration / P9-65" numbers are not current
> status. Live guidance: `CLAUDE.md` sections "Tier E device attestation" (incl. agent
> hardening) and [Agent install](/install/agent). Items the plan explicitly deferred (TPM
> attestation/PCR quote, the enrollment page) were built later — see
> [tpm-attestation-design](/history/tpm-attestation-design) and
> [fleet-enrollment-design](/history/fleet-enrollment-design).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the five gaps in `agent/README.md` "What's not here": the missing Windows service, the missing TPM, the bearer attestation token, lease keys held in WebView2, and the weak Office pipe checks.

**Architecture:** A SYSTEM **device service** becomes the only process that holds the device key. It serves `\\.\pipe\rudrm-device` and signs only fixed purposes, and only for the installed `rudrm-agent.exe` running as `viewer` or `pipe-server`. The device key gains a TPM half: an ECDSA P-256 key held in the TPM signs alongside ML-DSA-65, and the ML-DSA seed is sealed to a TPM RSA key. Tier E browser leases need a device signature over the lease's KEM public key, which the agent holds. So the agent, not the page's Worker, holds the lease keys, and a token copied elsewhere can't lease. The viewer process gets a restrictive DACL and refuses WebView2 policies aimed at it. The Office pipe verifies both ends.

**Tech Stack:** Rust (`windows` 0.62 + NCrypt/Platform Crypto Provider, `windows-service`, `ml-dsa`, `ml-kem`, `zeroize`), Nuxt 4/Nitro on Node ≥ 24.7, Drizzle/Postgres, Vitest, C#/.NET 4.8 (Office core), WiX 7.

**Spec:** the proposal in this conversation (2026-12-13), summarized in "What's not here" in `agent/README.md`, plus [threat model](/security/threat-model) T-01, T-15 and T-20 and plan.md §1, §2 and §6 ("TPM-sealed ML-DSA device key, plus a TPM ECDSA quote"; "Windows service + user helper").

## Global Constraints

- Every server change ships with Vitest tests in `tests/api/` named by row ID. New rows start at **P9-65** (P9-64 is the highest in use today). Add each row to [manual test plan](/verify/test-plan) phase 9.
- Node key type strings are lowercase-hyphenated (`"ml-dsa-65"`, `"ml-kem-768"`). ECDSA verification uses `dsaEncoding: "ieee-p1363"`.
- Migrations: `npm run db:generate` on the host, then `docker compose exec -T nuxt-mtls npm run db:migrate` from `deploy/`. The next number is `0011`.
- Every audited change passes `tx` to `appendAudit`.
- rustls stays on the **aws-lc-rs** provider. The server accepts only `X25519MLKEM768`.
- **Never install the service or the MSI on the dev machine.** Use the `tests/vm/windows-vm.ps1` VM. It's a persistent system change, and the user hasn't approved it for this machine.
- Don't add `ports:` to `deploy/docker-compose.yml`.
- Lease issuing stays in `server/utils/lease-core.ts` and access decisions in `server/utils/access.ts`. Don't fork either.
- Device-signed strings are built identically in `agent/src/device_api.rs` and `server/server/utils/device-auth.ts`. Change both together.
- Update `docs/message-flows.html` for every flow that changes (attestation, Tier E lease, clip redeem and lease, device enrollment).

## Review Focus

1. **Device service not running** (stopped, crashed, or not installed yet). The viewer and pipe-server must fail within 2 s with "rudrm-agent device service isn't running", not hang. Test in Task 3.
2. **Existing software devices** (device-01, a PEM with no TPM key) keep working while `DEVICE_REQUIRE_TPM` is unset, and the token says `keyStorage: "software"`. Test in Task 4 (P9-73).
3. **TPM missing, or in dictionary-attack lockout.** `enroll` stops with a message naming the cause and leaves no half-written key folder. Test in Task 5 (`tpm_error_message`) and Task 6.
4. **Tier E lease renewal at 80 %** through the agent-held keys. The renewal's proof must cover `previousLeaseId`, and the agent must zeroize the old lease's keys when the new ones arrive. Tests in Task 7 (P9-83) and Task 8 (`unwrap_replaces_and_zeroizes`).
5. **A nonce or purpose carrying extra `\n` lines**, which could make the service sign a different action. The service must reject it. Test in Task 2 (`purpose_rejects_smuggled_lines`).

---

## Phase 1: Device service

### Task 1: `DeviceSigner` abstraction (pure refactor)

**Files:**

- Create: `agent/src/signer.rs`
- Modify: `agent/src/device_api.rs` (`DeviceApi::new`, `signed_post`), `agent/src/attest.rs` (`attest`), `agent/src/viewer.rs` (bridge `attest`), `agent/src/pipe.rs`, `agent/src/main.rs`, `agent/src/config.rs`
- Test: `agent/src/signer.rs` (unit)

**Interfaces:**

- Produces:
  - `pub struct DeviceSignature { pub signature: Vec<u8>, pub tpm_signature: Option<Vec<u8>> }`
  - `pub trait DeviceSigner: Send + Sync { fn device_id(&self) -> &str; fn sign(&self, nonce: &str, purpose: &str) -> Result<DeviceSignature, String>; }`. It's synchronous; async callers wrap it in `tokio::task::spawn_blocking`.
  - `pub struct FileSigner`, `FileSigner::load(device_id: &str, key: &Path) -> Result<Self, String>`. It signs `device_api::signing_input(nonce, purpose)` with `DeviceKey` and sets `tpm_signature: None`.
  - `pub fn signer_from_config(cfg: &AgentConfig) -> Result<Arc<dyn DeviceSigner>, String>`. It returns a `FileSigner` when `device_key` is set; Task 3 adds the service branch.
  - `AgentConfig.device_key` becomes `Option<PathBuf>`, and `device_id` becomes `Option<String>`.
  - `DeviceApi::new(server, ca_bundle, signer: Arc<dyn DeviceSigner>, user)` and `attest::attest(server, ca_bundle, signer: Arc<dyn DeviceSigner>)`.
  - `signed_post` sends `tpmSignature` (base64) when it's `Some`.

- [ ] **Step 1:** Write the test `file_signer_matches_device_key` in `signer.rs`. Load `../pki/out/pq/devices/device-01.key`, sign `("n1", "clip-redeem\nG")`, and assert that the signature verifies under `DeviceKey::verifying_key()` over `b"n1\nclip-redeem\nG"` and that `tpm_signature` is `None`.
- [ ] **Step 2:** Run `cargo test file_signer` in `agent/`. Expected: it fails because the module doesn't exist.
- [ ] **Step 3:** Implement `signer.rs` and switch the call sites listed above to `Arc<dyn DeviceSigner>`.
- [ ] **Step 4:** Run `cargo test`. Expected: all pass, including the existing pipe, clip and capture tests.
- [ ] **Step 5:** With the stack up, run the smoke check: `cargo run -- attest ...` (the README command) prints `attestationToken`.
- [ ] **Step 6:** Commit with the message `agent: sign through a DeviceSigner`.

### Task 2: Device signing service (console mode)

**Files:**

- Create: `agent/src/device_service.rs`
- Modify: `agent/src/main.rs` (subcommand `device-service [--console] [--config <json>]`), `agent/Cargo.toml` (`windows` features `Win32_System_Pipes`, `Win32_System_Diagnostics_ToolHelp`)
- Test: `agent/src/device_service.rs` (unit + in-process pipe test)

**Interfaces:**

- Consumes: `DeviceSigner`, `FileSigner` (Task 1); `pipe.rs`'s remote-client rejection and `client_image_name`. Generalize the latter to `pub fn client_image_path(pipe: &NamedPipeServer) -> Result<PathBuf, String>`.
- Produces:
  - `pub const DEVICE_PIPE: &str = r"\\.\pipe\rudrm-device";`
  - The protocol is one JSON line per request:
    - `{"op":"hello"}` → `{"ok":true,"deviceId":"<uuid>","tpm":bool}`
    - `{"op":"sign","nonce":"..","purpose":".."}` → `{"ok":true,"signature":"<b64>","tpmSignature":"<b64>"|null}`
    - On error: `{"ok":false,"error":"..."}`
  - `pub enum CallerRole { Viewer, PipeServer, Other }`
  - `pub fn caller_role(image: &Path, own_exe: &Path, command_line: &str) -> CallerRole`. The image must equal `own_exe`, compared case-insensitively after canonicalizing. The role comes from the first argument after the exe (`viewer` or `pipe-server`).
  - `pub fn valid_nonce(n: &str) -> bool` accepts base64url only, 16 to 128 characters.
  - `pub fn purpose_allowed(role: CallerRole, purpose: &str) -> bool`:
    - `Viewer`: `""` or `tier-e-lease\n<uuid>\n<43-char b64url>`.
    - `PipeServer`: `clip-redeem\n<uuid>` or `clip-lease\n<uuid>\n<43-char b64url>`.
    - `Other`: nothing.
    - Exact line counts; anything else is refused.
  - `pub async fn serve(signer: Arc<dyn DeviceSigner>, test_callers: bool) -> Result<(), String>`.
    - Pipe DACL: SYSTEM full access, `INTERACTIVE` (S-1-5-4) read and write.
    - `FILE_FLAG_FIRST_PIPE_INSTANCE`; remote clients rejected.
    - It reads the client's command line with `NtQueryInformationProcess(ProcessCommandLineInformation)`.
    - `test_callers` (debug build plus `EnableTestAutomation` only) treats the test binary as `PipeServer`.

- [ ] **Step 1:** Write unit tests:
  - `caller_role_needs_same_exe`: another exe is `Other` even with the `viewer` argument, and the same exe with `viewer` is `Viewer`.
  - `purpose_allowed_by_role`: the viewer can't get `clip-lease`, and the pipe-server can't get `""`.
  - `purpose_rejects_smuggled_lines`: `clip-redeem\n<uuid>\nextra` is refused.
  - `nonce_rejects_newline`: `valid_nonce("abc\nclip-lease")` is false.
- [ ] **Step 2:** Write the in-process test `serve_signs_for_allowed_caller`. Start `serve` with a `FileSigner` (device-01) and `test_callers: true`, connect, send `hello`, then `sign` with a `clip-redeem` purpose, and verify the signature. Then send purpose `""` and expect `ok:false`.
- [ ] **Step 3:** Run `cargo test device_service`. Expected: fail.
- [ ] **Step 4:** Implement `device_service.rs` and the subcommand. `--console` runs `serve` in the foreground with signer settings from `config::resolve`.
- [ ] **Step 5:** Run `cargo test`. Expected: all pass.
- [ ] **Step 6:** Commit with the message `agent: device signing service (console mode)`.

### Task 3: Run it as a Windows service; helpers use it

**Files:**

- Create: `agent/src/service_signer.rs`
- Modify:
  - `agent/src/device_service.rs`: the SCM entry point via the `windows-service` crate, service name `RudrmDevice`. When `device-service` is started by the SCM, it registers with the dispatcher.
  - `agent/src/signer.rs`: `signer_from_config` falls back to `ServiceSigner` when `device_key` is unset.
  - `deploy/msi/Rudrm.wxs`:
    - `ServiceInstall` (LocalSystem, auto start, arguments `device-service`) and `ServiceControl` (start on install, stop and remove on uninstall).
    - Folder `[CommonAppDataFolder]RUDRM\device` with `PermissionEx` SYSTEM and Administrators only.
    - The `DeviceKey` registry value is no longer written by default.
  - `deploy/msi/README.md`
  - `tests/vm/README.md`
- Test: `agent/src/service_signer.rs` (unit); `tests/manual/agent-service.ps1` (new, run in the VM)

**Interfaces:**

- Consumes: `DEVICE_PIPE` and the protocol (Task 2).
- Produces: `pub struct ServiceSigner` and `ServiceSigner::connect() -> Result<Self, String>`. It sends `hello` and caches `deviceId`. The connect timeout is 2 s. A missing pipe gives the error `"rudrm-agent device service isn't running"`.

- [ ] **Step 1:** Write the test `connect_without_service_fails_fast`. On a machine with no `RudrmDevice`, `ServiceSigner::connect()` returns that exact error in under 2 s.
- [ ] **Step 2:** Run `cargo test service_signer`. Expected: fail.
- [ ] **Step 3:** Implement the SCM entry point, `ServiceSigner`, the `signer_from_config` fallback and the MSI changes. Then run `deploy/msi/build-msi.ps1`. Expected: it builds and validates.
- [ ] **Step 4:** Run `cargo test`. Expected: all pass.
- [ ] **Step 5:** Write `tests/manual/agent-service.ps1` and run it in the VM (`windows-vm.ps1 -Msi ...`). It asserts:
  - (P9-65) The service is running as LocalSystem.
  - (P9-66) The test user can't read `C:\ProgramData\RUDRM\device` (`Get-Content` → access denied).
  - (P9-67) `rudrm-agent attest` run from a user shell is refused, because the caller is `Other`.
  - (P9-68) The protected viewer still opens a Tier E item.
  - (P9-69) After `Stop-Service RudrmDevice`, the viewer reports the service-not-running message within 2 s.
    Add P9-65 to P9-69 to [manual test plan](/verify/test-plan).
- [ ] **Step 6:** Commit with the message `agent: RudrmDevice service holds the device key; MSI installs it`.

## Phase 2: TPM

### Task 4: Server verifies a TPM signature

**Files:**

- Modify:
  - `server/server/db/schema.ts`: `devices.tpmPublicKeySpkiDer: text("tpm_public_key_spki_der")`, nullable.
  - `server/server/utils/device-auth.ts`
  - `server/server/utils/tier-e.ts`: `keyStorage` goes in the token payload.
  - `server/server/utils/license-token.ts` (`AttestationPayload`)
  - `server/server/api/attest.post.ts`: audit detail `keyStorage`.
  - `tests/lib/drm.mjs`: the device-signing helper takes an optional P-256 private key and adds `tpmSignature`.
- Create: `server/drizzle/0011_*.sql` (generated)
- Test: `tests/api/p9-device-tpm.test.ts`

**Interfaces:**

- Produces:
  - `DeviceSignedFields.tpmSignature?: string` (base64, 64-byte P1363 ECDSA-P256-SHA256 over `deviceSigningInput(nonce, purpose)`).
  - `AuthenticatedDevice.keyStorage: "tpm" | "software"`.
  - `AttestationPayload.keyStorage`.
- Rules:
  - If the device row has a TPM key, a missing signature is 401 `"TPM signature required"` and a bad one is 401 `"TPM signature does not verify"`.
  - If it has no TPM key and `process.env.DEVICE_REQUIRE_TPM === "1"`, it's 401 `"device has no TPM key"`.
  - Check after the ML-DSA check, so the nonce is consumed either way.

- [ ] **Step 1:** Write the tests. In `beforeAll`, generate a P-256 key pair in the test and `psql` its SPKI into device-01's row; `afterAll` sets it back to NULL.
  - P9-70: both signatures → 200, and the decoded token has `keyStorage: "tpm"`.
  - P9-71: no `tpmSignature` → 401 "TPM signature required".
  - P9-72: `tpmSignature` over a different purpose → 401 "TPM signature does not verify".
  - P9-73: with the column NULL → 200, `keyStorage: "software"`.
  - The clip routes pick this up through `authenticateDevice`. Extend one existing P7 redeem test to pass `tpmSignature` while the key is set.
- [ ] **Step 2:** Run `npm test -- p9-device-tpm` in `tests/`. Expected: fail.
- [ ] **Step 3:** Implement the change. Run `npm run db:generate`, then the migration in the container.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Add P9-70 to P9-73 to [manual test plan](/verify/test-plan), plus P9-74 (manual: set `DEVICE_REQUIRE_TPM=1`, restart, and device-01 gets 401 "device has no TPM key").
- [ ] **Step 6:** Commit with the message `server: verify the device's TPM signature`.

### Task 5: Agent TPM module

**Files:**

- Create: `agent/src/tpm.rs`
- Modify: `agent/Cargo.toml` (`windows` feature `Win32_Security_Cryptography`, `zeroize = "1"`), `agent/src/device_key.rs`
- Test: `agent/src/tpm.rs`, `agent/src/device_key.rs` (unit)

**Interfaces:**

- Produces:
  - `pub enum TpmAlg { EcdsaP256, Rsa2048 }`
  - `pub struct TpmKey` with:
    - `TpmKey::open_or_create(name: &str, alg: TpmAlg, machine: bool) -> Result<Self, String>`: `MS_PLATFORM_CRYPTO_PROVIDER`, non-exportable, plus `NCRYPT_MACHINE_KEY_FLAG` when `machine`.
    - `public_spki_der(&self) -> Result<Vec<u8>, String>`: P-256 is `BCRYPT_ECCPUBLIC_BLOB` → SPKI with the fixed prefix `3059301306072a8648ce3d020106082a8648ce3d03010703420004` ‖ X ‖ Y.
    - `sign_sha256_p1363(&self, data: &[u8]) -> Result<[u8; 64], String>`
    - `encrypt_oaep_sha256(&self, plain: &[u8]) -> Result<Vec<u8>, String>`
    - `decrypt_oaep_sha256(&self, ct: &[u8]) -> Result<Zeroizing<Vec<u8>>, String>`
    - `delete(self) -> Result<(), String>`
  - `pub fn tpm_present() -> bool`
  - `pub fn tpm_error_message(hr: i32) -> String`. It maps `TPM_E_LOCKOUT` (0x80280921) and `NTE_DEVICE_NOT_READY`/`TBS_E_TPM_NOT_FOUND` to plain English, with the hex code otherwise.
  - In `device_key.rs`:
    - `DeviceKey::from_seed(seed: &[u8; 32]) -> Self`
    - `DeviceKey::generate() -> (Self, Zeroizing<[u8; 32]>)`
    - `DeviceKey::public_spki_der(&self) -> Vec<u8>`: the prefix `308207b2300b0609608648016503040312038207a100` ‖ 1952-byte public key.
  - `DeviceKey` zeroizes its seed on drop.

- [ ] **Step 1:** Write the tests:
  - `spki_matches_device_01_cert`: `public_spki_der` for device-01 equals the SPKI in `device-01.crt`.
  - `tpm_error_message_names_lockout`.
  - `#[ignore]`'d tests (they need a TPM, and use user-scope key names `RUDRM-Test-*` that are deleted at the end):
    - `tpm_sign_verifies`: verify with `p256`'s `VerifyingKey::from_public_key_der`; add `p256` as a dev-dependency.
    - `tpm_seal_round_trip`.
- [ ] **Step 2:** Run `cargo test tpm device_key`. Expected: fail.
- [ ] **Step 3:** Implement the module and the `device_key.rs` changes.
- [ ] **Step 4:** Run `cargo test`, then `cargo test -- --ignored tpm_` on a machine with a TPM (the VM; the dev machine only if `tpm_present()` and the user agrees). Expected: all pass.
- [ ] **Step 5:** Commit with the message `agent: TPM signing and sealing through the Platform Crypto Provider`.

### Task 6: Enrollment on the device, and the service on the TPM

**Files:**

- Create: `pki/device-pki.sh`, `pki/device-pki.ps1` (same shape as `user-pki.*`), `server/server/api/admin/devices.post.ts`, `server/server/utils/device-certs.ts`
- Modify:
  - `agent/src/main.rs`: subcommand `enroll --out <dir>` and `enroll --set-device-id <uuid>`.
  - `agent/src/device_service.rs`: `TpmSigner`.
  - `agent/src/signer.rs`
  - [PKI guide](/install/pki)
  - [people and devices guide](/configure/people)
  - `tests/lib/drm.mjs`
- Test: `tests/api/p9-device-enroll.test.ts`, `agent/src/device_service.rs` (unit)

**Interfaces:**

- Consumes: `TpmKey`, `DeviceKey::generate/from_seed/public_spki_der` (Task 5); `checkUserCertificate`'s pattern in `server/utils/user-certs.ts`.
- Produces:
  - `rudrm-agent enroll --out <dir>` (admin). It:
    1. Creates the machine TPM keys `RUDRM-Device-Sign` (P-256) and `RUDRM-Device-Seal` (RSA-2048).
    2. Generates the ML-DSA seed.
    3. Writes `C:\ProgramData\RUDRM\device\seed.sealed`.
    4. Writes `<dir>/enroll.json` = `{"mlDsaSpki": "<b64>", "tpmSpki": "<b64>", "machine": "<hostname>"}`.

    On any failure it deletes what it created. `--set-device-id` writes `device.json` `{"deviceId": "<uuid>"}` there.

  - `pub struct TpmSigner` (`TpmSigner::load() -> Result<Self, String>`). It unseals the seed once at service start, keeps the `DeviceKey` in memory, and signs with both keys. The service uses it when `device.json` and `seed.sealed` exist, and otherwise falls back to `DeviceKey` from config (`FileSigner`).
  - `pki/device-pki.sh issue <name> <mldsa-spki.der>` → `out/pq/devices/<name>.crt`, via `openssl x509 -new -force_pubkey`, signed by the PQ intermediate with the device-cert extensions `make-pki.sh` uses.
  - `POST /api/admin/devices` (`requireAdmin`), body `{userId, name, certPem, tpmPublicKeySpki?}` → `{deviceId}`.
    - `checkDeviceCertificate(pem, name)` in `device-certs.ts` checks: issued by the PQ intermediate, CN = name, in date, not on the PQ CRL, serial not already enrolled, and the key is ML-DSA-65.
    - It inserts `devices` and `certs` (hierarchy `pq`, `publicKeySpkiDer`) and appends audit `device.enrolled` in one transaction.

- [ ] **Step 1:** In `alpine/openssl`, check by hand that `openssl x509 -new -force_pubkey <mldsa pub.pem> -CA ... -CAkey ...` produces a cert that `openssl verify` accepts against the PQ chain. If it doesn't, stop and tell the user. The fallback is a CSR signed by the agent (`x509-cert`'s `builder` feature), which changes this task.
- [ ] **Step 2:** Write the tests (P9-75 to P9-78):
  - P9-75: an admin enrolls a cert from `device-pki.sh` for a key generated in the test, with a P-256 TPM key → 200. Then `/api/attest` signed with both keys → 200, `keyStorage: "tpm"`.
  - P9-76: bob (not admin) → 403.
  - P9-77: a classical-hierarchy cert → 400 "not issued by the RUDRM PQ intermediate".
  - P9-78: the same cert again → 409.
  - Clean up the device rows in `afterAll`.
  - Also the Rust unit test `service_prefers_tpm_signer`: given a temp folder containing `device.json` and `seed.sealed`, the signer selection picks `TpmSigner`. Make the folder path a parameter so it's testable.
- [ ] **Step 3:** Run `npm test -- p9-device-enroll` and `cargo test service_prefers`. Expected: fail.
- [ ] **Step 4:** Implement the scripts, the route, `enroll` and `TpmSigner`.
- [ ] **Step 5:** Run `npm test` and `cargo test`. Expected: all pass.
- [ ] **Step 6:** In the VM, run `rudrm-agent enroll` → `device-pki.ps1` → `POST /api/admin/devices` (with `drm-client.mjs`) → `enroll --set-device-id` → restart the service. A Tier E view works, and the `device.attested` audit row says `keyStorage: tpm`. Add this to [manual test plan](/verify/test-plan) as P9-79 (manual).
- [ ] **Step 7:** Commit with the message `Device enrollment with TPM-held keys`.

## Phase 3: Tier E keys in the agent; bound leases

Deploy Tasks 7, 8 and 9 together: Task 7 changes what the viewer must send.

### Task 7: Tier E browser leases need a device proof over the KEM key

**Files:**

- Modify:
  - `server/server/utils/device-auth.ts`: add `leaseRequestDigest`.
  - `server/server/api/clip/lease.post.ts`: use `leaseRequestDigest` instead of its own copy.
  - `server/server/utils/lease-core.ts`
  - `server/server/utils/tier-e.ts`: comment update.
  - `tests/api/util.ts`: `withDevice` also gives a `prove(purpose)` helper.
- Test: `tests/api/p9-tier-e-lease.test.ts`; update the existing Tier E lease tests in `p9-hardening.test.ts` to send `deviceProof`.

**Interfaces:**

- Produces:
  - `export function leaseRequestDigest(b: {clientKemPub: {pub: string}; segmentIds: string[]; previousLeaseId?: string}): string`, which is `purposeDigest(`${pub}\n${segmentIds.join(",")}\n${previousLeaseId ?? ""}`)`.
  - `export function tierELeasePurpose(b): string`, which is `tier-e-lease\n${licenseId}\n${leaseRequestDigest(b)}`.
  - The browser Tier E lease body gains `deviceProof: DeviceSignedFields`. `lease-core.ts` calls `authenticateDevice(body.deviceProof, tierELeasePurpose(body))` and requires `device.id === licenseRow.attestedDeviceId` and `device.userId === caller.userId`. The per-lease `attestation` token is no longer accepted on leases; `/api/license` still needs it.

- [ ] **Step 1:** Write the tests:
  - P9-80: a valid proof → 200.
  - P9-81: token only → 403 "tier E lease needs a device proof".
  - P9-82: proof over a different `clientKemPub` → 401 "signature does not verify".
  - P9-83: a renewal whose proof omits `previousLeaseId` → 401; with it → 200.
  - P9-84: the same proof replayed → 401 nonce reused.
  - P9-85: a proof from a device other than the license's → 403.
- [ ] **Step 2:** Run `npm test -- p9-tier-e-lease`. Expected: fail.
- [ ] **Step 3:** Implement. Clip routes keep their own `clip-lease` purpose and now share `leaseRequestDigest`.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit with the message `server: Tier E leases need a device proof over the lease key`.

### Task 8: The agent holds Tier E lease keys

**Files:**

- Create: `agent/src/lease_crypto.rs`
- Modify:
  - `agent/src/clip.rs`: use `lease_crypto`; delete its private copies.
  - `agent/src/viewer.rs`: new bridge messages.
- Test: `agent/src/lease_crypto.rs`, `agent/src/viewer.rs` (unit, on a `TierESession` value with no window)

**Interfaces:**

- Consumes: `DeviceSigner` and `DeviceApi` (Tasks 1 and 3). The nonce comes from `/api/attest/nonce`, which needs no client cert.
- Produces:
  - `lease_crypto.rs`:
    - `pub fn new_kem() -> (DecapsulationKey<MlKem768>, String /* pub b64url */)`
    - `pub fn lease_purpose(prefix: &str, license_id: &str, pub_b64url: &str, segment_ids: &[String], previous: Option<&str>) -> String`, with prefix `clip-lease` or `tier-e-lease`.
    - `pub fn unwrap_lease(dk: &DecapsulationKey<MlKem768>, kem_ct_b64: &str, lease_id: &str, wrapped: &[(String, String)]) -> Result<HashMap<String, Zeroizing<Vec<u8>>>, String>`
    - `pub fn decrypt_segment(dek: &[u8], blob: &[u8]) -> Result<Vec<u8>, String>`, using the `iv||tag||ciphertext` layout.
  - `viewer.rs` `struct TierESession { pending: Option<(String, DecapsulationKey<MlKem768>)>, deks: HashMap<String, Zeroizing<Vec<u8>>> }`, with these bridge messages, answered only to the server origin as today:
    - `tier-e-lease-key {licenseId, segmentIds, previousLeaseId?}` → `{clientKemPub: {kty:"AKP", alg:"ML-KEM-768", pub}, deviceProof: {deviceId, nonce, signature, tpmSignature?}}`
    - `tier-e-unwrap {leaseId, kemCiphertext, segments: [{segmentId, wrappedKey}]}` → `{ok}`. It replaces `deks` wholesale; the old map is dropped, which zeroizes it.
    - `decrypt {segmentId, blob: b64}` → `{plaintext: b64}`
    - `wipe` → clears `pending` and `deks`.
    - `attest` stays, for `/api/license`.

- [ ] **Step 1:** Write the tests:
  - `lease_purpose_matches_server`: a fixed vector whose expected digest comes from Node `leaseRequestDigest`. Put the vector in the test as a literal, computed once with `node -e`.
  - `unwrap_round_trip`: encapsulate in the test with `ml-kem`, wrap two DEKs as the server does, unwrap, and decrypt a blob.
  - `unwrap_replaces_and_zeroizes`: a second `tier-e-unwrap` leaves only the new segment ids, and `decrypt` of an old id → `ok:false "no key for segment"`.
  - `wipe_clears_session`.
- [ ] **Step 2:** Run `cargo test lease_crypto tier_e`. Expected: fail.
- [ ] **Step 3:** Implement `lease_crypto.rs`, switch `clip.rs` to it, and add the bridge messages.
- [ ] **Step 4:** Run `cargo test`. Expected: all pass. The existing `clip` tests prove the refactor kept the Office path intact.
- [ ] **Step 5:** Commit with the message `agent: the protected viewer holds Tier E lease keys`.

### Task 9: The viewer page uses the agent for Tier E keys

**Files:**

- Create: `server/app/utils/key-holder.ts`
- Modify: `server/app/utils/drm-extension.ts`, `server/app/pages/viewer/[id].vue`, `tests/manual/viewer-tier-e.mjs`, [manual test plan](/verify/test-plan)
- Test: `tests/manual/viewer-tier-e.mjs` (Edge, headed)

**Interfaces:**

- Consumes: the bridge messages from Task 8, and `tierELeasePurpose` semantics from Task 7.
- Produces:
  - `interface KeyHolder { leaseRequest(licenseId: string, segmentIds: string[], previousLeaseId?: string): Promise<{clientKemPub: MlKemJwk; deviceProof?: DeviceProof}>; acceptLease(lease: LeaseResponse): Promise<void>; decrypt(segmentId: string, blob: Uint8Array): Promise<Uint8Array>; wipe(): Promise<void> }`
  - `workerKeyHolder(worker)`, the current behavior, for Tier D.
  - `agentKeyHolder()`, for Tier E inside the protected viewer.
  - The page sets `data-key-holder="agent"|"worker"` on its root element, for the test.
  - The Worker's plaintext cache for blur/refocus stays with the page: the page caches the agent's plaintext the same way.

- [ ] **Step 1:** Extend `viewer-tier-e.mjs`:
  - P9-86: in the protected viewer, a Tier E item renders with `data-key-holder="agent"`, and no `Worker` was constructed (wrap `window.Worker` through an init script before navigation and count calls).
  - P9-87: a lease shortened in the test DB renews at 80 % and the content stays.
  - P9-88: a pushed revoke blanks the page and a later `decrypt` gets `no key for segment`.
- [ ] **Step 2:** Run it. Expected: P9-86 to P9-88 fail.
- [ ] **Step 3:** Implement `key-holder.ts` and switch `[id].vue` to it. Tier D paths stay unchanged.
- [ ] **Step 4:** Run `viewer-tier-e.mjs` and `viewer-browser.mjs` (Tier D regression). Expected: all pass. Then run `npm test`.
- [ ] **Step 5:** Add P9-80 to P9-88 to [manual test plan](/verify/test-plan).
- [ ] **Step 6:** Commit with the message `viewer: Tier E keys stay in rudrm-agent`.

## Phase 4: Viewer process hardening

### Task 10: Process DACL and WebView2 policy refusal

**Files:**

- Create: `agent/src/harden.rs`
- Modify: `agent/src/viewer.rs` (call both before navigation), `agent/src/pipe.rs` (`restrict_process` on start)
- Test: `agent/src/harden.rs` (unit)

**Interfaces:**

- Produces:
  - `pub fn restrict_process(h: HANDLE) -> Result<(), String>`. It sets a protected DACL:
    - SYSTEM: `PROCESS_ALL_ACCESS`.
    - `OWNER RIGHTS` (S-1-3-4): `READ_CONTROL` only. This removes the owner's implicit `WRITE_DAC`.
    - The current user: `PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE | PROCESS_TERMINATE`.
  - `pub fn webview2_policy_conflicts_in(entries: &[(String, String)], exe: &str) -> Vec<String>` takes (policy, value name) pairs. It returns the policies whose value name is `exe` (case-insensitive) or `*`.
  - `pub fn webview2_policy_conflicts(exe: &str) -> Vec<String>` reads every subkey of `HKLM` and `HKCU` `Software\Policies\Microsoft\Edge\WebView2`.
  - If there are any conflicts, the viewer refuses with `"WebView2 policy <names> is set for rudrm-agent.exe; the protected viewer won't open"`. Nothing loads.

- [ ] **Step 1:** Write the tests:
  - `policy_conflicts_match_exe_and_star`.
  - `policy_conflicts_ignore_other_apps`.
  - `restricted_process_refuses_vm_read`: spawn `ping -n 30 127.0.0.1` as a child, `restrict_process` it, then `OpenProcess(PROCESS_VM_READ, pid)` and `OpenProcess(WRITE_DAC, pid)` both fail with access denied. Kill the child at the end.
- [ ] **Step 2:** Run `cargo test harden`. Expected: fail.
- [ ] **Step 3:** Implement `harden.rs` and the calls.
- [ ] **Step 4:** Run `cargo test`, then `viewer-tier-e.mjs`. Expected: all pass. The viewer still opens, because WebView2 starts its own child processes and doesn't need to open ours.
- [ ] **Step 5:** Add P9-89 (manual) to [manual test plan](/verify/test-plan): set `HKCU\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments` value `rudrm-agent.exe`, and the viewer refuses with the message. Then remove the value.
- [ ] **Step 6:** Commit with the message `agent: lock down the viewer process and refuse WebView2 policies aimed at it`.

## Phase 5: Office pipe

### Task 11: The agent verifies the Office client by signature

**Files:**

- Create: `agent/src/authenticode.rs`
- Modify: `agent/src/pipe.rs`, `agent/Cargo.toml` (`windows` feature `Win32_Security_WinTrust`)
- Test: `agent/src/authenticode.rs`, `agent/src/pipe.rs` (unit)

**Interfaces:**

- Produces:
  - `pub fn signer_subject(path: &Path) -> Result<String, String>`. It uses `WinVerifyTrust` with `WINTRUST_ACTION_GENERIC_VERIFY_V2` on the embedded signature, then returns the signer cert's simple display name.
  - `pub fn office_client_ok(path: &Path, signer: Result<String, String>) -> Result<(), String>`. The file name must be `WINWORD.EXE` or `POWERPNT.EXE` and the signer `"Microsoft Corporation"`. Taking `signer` as a parameter keeps it testable.
  - The pipe's client check calls it unless `--allow-any-client`.

- [ ] **Step 1:** Write the tests:
  - `office_client_rules`: renamed exe → Err; right name with an unsigned Err → Err; right name with a Microsoft signer → Ok.
  - `#[ignore]` `word_is_microsoft_signed`: `signer_subject` on the installed `WINWORD.EXE` → `"Microsoft Corporation"`.
  - `test_binary_is_unsigned`: `signer_subject(current_exe())` → Err.
- [ ] **Step 2:** Run `cargo test authenticode office_client`. Expected: fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `cargo test` and `cargo test -- --ignored word_is`. Then run `tests/manual/word-phase7.ps1`. Expected: pass; real Word is still accepted.
- [ ] **Step 5:** Commit with the message `agent: Office pipe clients must be Microsoft-signed Word or PowerPoint`.

### Task 12: The add-in verifies the agent

**Files:**

- Modify:
  - `office-addin/Rudrm.Office.Core/AgentClient.cs`
  - `office-addin/Rudrm.Office.Smoke/Program.cs`: a `--squat-test` mode.
  - `deploy/msi/Rudrm.wxs`: `HKLM\SOFTWARE\RUDRM\Agent\InstallDir` = `[INSTALLFOLDER]`.
  - `office-addin/README.md`
- Test: `Rudrm.Office.Smoke --squat-test`

**Interfaces:**

- Produces:
  - `AgentClient` checks the server right after connecting. It calls `GetNamedPipeServerProcessId` and `QueryFullProcessImageName` (P/Invoke) and compares the result, case-insensitively, to `Path.Combine(InstallDir, "rudrm-agent.exe")`.
  - When `HKCU\Software\RUDRM\EnableTestAutomation` = 1, it also accepts `HKCU\Software\RUDRM\TestAgentPath`.
  - On a mismatch it throws `AgentUnavailableException("the process serving the RUDRM pipe is not rudrm-agent")` and sends nothing.

- [ ] **Step 1:** Write `--squat-test`. The smoke program opens its own `NamedPipeServerStream` on the agent's pipe name, then connects an `AgentClient`, and expects that exception (P9-90). Then, with the real agent running and `TestAgentPath` set to its debug exe, `hello` succeeds (P9-91).
- [ ] **Step 2:** Run `dotnet build Rudrm.Office.Smoke`, then `--squat-test`. Expected: P9-90 fails.
- [ ] **Step 3:** Implement the check and the MSI value. Rebuild the Word and PowerPoint add-ins with MSBuild.
- [ ] **Step 4:** Run the smoke test, `word-phase7.ps1` and `ppt-phase7.ps1`. Expected: all pass.
- [ ] **Step 5:** Add P9-90 and P9-91 to [manual test plan](/verify/test-plan).
- [ ] **Step 6:** Commit with the message `office: refuse a pipe not served by the installed rudrm-agent`.

## Phase 6: Docs

### Task 13: Record what changed and what's still open

**Files:**

- Modify: `agent/README.md` ("What's not here", "Office pipe", "Protected viewer", "Subcommands" diagram), [threat model](/security/threat-model), `docs/message-flows.html`, `CLAUDE.md` (milestone 6, the Tier E section, Commands), [deployment guide](/install/quick-start)

- [ ] **Step 1:** Update [threat model](/security/threat-model):
  - T-15: partly fixed. The key is TPM-bound and held by a SYSTEM service; still open are key attestation/EK chain and the PCR quote.
  - T-01: the lease is bound to the agent's KEM key.
  - T-20: limits are now admin/kernel access plus plaintext in the WebView2 renderer.
  - A new finding for pipe squatting and injection: squatting fixed, same-user injection into Office still open.
- [ ] **Step 2:** Rewrite "What's not here" in `agent/README.md` to the remaining gaps only:
  - No TPM key attestation, EK chain or PCR quote.
  - Plaintext lives in the WebView2 renderer.
  - Admins and the kernel can read anything.
  - Same-user code can inject into Word.
  - rudrm-agent itself isn't Authenticode-signed.
- [ ] **Step 3:** Update the sequence diagrams in `docs/message-flows.html`: attestation (service + TPM), Tier E lease (agent key holder + device proof), clip redeem and lease (the service signs), and a new device enrollment flow.
- [ ] **Step 4:** Update `CLAUDE.md` and [deployment guide](/install/quick-start) (service, enrollment, `DEVICE_REQUIRE_TPM`).
- [ ] **Step 5:** Rebuild `docs/presentation` (`npm run build`), since its facts come from these files.
- [ ] **Step 6:** Commit with the message `docs: agent hardening`.

---

## Not in this plan

- **TPM key attestation and PCR quote** (`NCryptCreateClaim`, AIK, EK certificate chain to the TPM vendor). Phase A proves the key is non-exportable on _some_ TPM only by trusting enrollment. This needs its own plan.
- **A device enrollment page in the admin console.** Enrollment is by script plus `POST /api/admin/devices`.
- **Authenticode-signing rudrm-agent and the MSI.** The add-in checks the install path instead.
- **Protecting WebView2's renderer processes**, where plaintext lives, and anything against admin or kernel readers.
