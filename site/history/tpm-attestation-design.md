# TPM key attestation and PCR quote

> **Historical — built.** Steps 1–5 are done (see the closing note at the end of this file);
> the body below is written in future tense as the original design. One later change is not
> in the body: since 2026-12-23, under `report`/`require` a verified TPM is enrolled at once
> (`devices.method = 'tpm'`, threat model T-44). Live guidance: `CLAUDE.md` "TPM attestation"
> and [Enroll a device](/configure/devices).

## Context

Today the server accepts any P-256 key as a device's "TPM key" and knows nothing about the machine's
boot state (threat model T-15, T-24; `utils/tier-e.ts`, `api/attest.post.ts` headers). The goal: the
server can verify (1) the device's signing key is non-exportable inside a TPM from a known maker, and
(2) the machine booted with unsafe settings off. `site/history/agent-hardening.md` deferred this to
its own plan.

Decisions (2026-12-21): standard TPM 2.0 structures (not `NCryptCreateClaim` blobs); machines that
can't be verified are the admin's call; boot policy rejects unsafe settings, with no PCR pinning.

**What it still won't prove:** the ML-DSA key stays software (no PQ TPM); its seed is only sealed. TPM
evidence is classical RSA/ECDSA. A boot measurement doesn't see later malware or a vulnerable signed
driver, and the recipient's own root certificate or proxy (T-20) is unaffected.

## Design

### Setting

`DEVICE_ATTESTATION=off|report|require` (default `off`; `require` since 2026-12-30), and `DEVICE_EK_CA_DIR` for TPM maker roots and
intermediates (same file-folder pattern as `DEVICE_ENROLL_CA_DIR`). No EK revocation checking
(assumption: makers mostly publish none); document it.

The endorsement certificate must carry the TCG purpose `2.23.133.8.1`: a maker's CAs sign other
things too. A TPM whose certificate lacks it stays unverified, and an admin can exempt it.

`devices.hardware` = `unverified | verified | exempt`. Under `require` a device works only if
`verified` with a passing boot state, or `exempt`. `exempt` is set only by an admin (approving, or
"Allow without hardware check" on an existing device), and audited. A company machine certificate
alone no longer auto-admits under `require`; the machine is queued with the reason.

### Key attestation (at enrollment)

1. Agent makes an attestation key (AK) through the Platform Crypto Provider, reads the EK certificate.
2. `POST /api/enroll/challenge {mlDsaSpki, ekChain, akPublic}`: server verifies the EK chain and AK
   attributes (restricted signing, fixedTPM, fixedParent, sensitiveDataOrigin), returns a
   MakeCredential challenge bound to the AK name. In memory, single use, short TTL, capped like
   `utils/attestation-nonces.ts`.
3. `POST /api/enroll` gains `attestation {challengeId, secret, certifyInfo, signature, keyPublic}`: the
   secret matches; `TPM2_Certify` is signed by the AK, its extraData is SHA-256 of this request's
   signing input, the certified name matches `keyPublic`, and `keyPublic` equals `tpmSpki`.

Existing devices attest on their next `/api/enroll` (the agent treats "not yet attested" as due), so
nothing re-enrolls. A pending request keeps the result and approval copies it. RSA-2048 EK only at
first; an ECC-only EK shows as unverified with that reason.

### Boot state (PCR quote)

- The **device service** adds a `TPM2_Quote` (SHA-256 PCRs 0,2,4,7,11,12,13,14; extraData = SHA-256
  of the signing input) to every `sign` reply. Helpers only pass `quote` through in the device proof.
- When its PCRs differ from what it last reported, the service first posts the TCG log to
  `POST /api/attest/boot`. The server checks the quote with the stored AK, replays the log to the
  quoted digest, evaluates it, and stores digest and verdict.
- Later proofs need a quote whose digest equals the stored, passing one. No log parsing per lease.
- Policy, failing closed: Secure Boot on (PCR 7); no boot debugging, kernel debugging or test
  signing; code integrity on (Windows events in PCR 12). Each event relied on must hash to its
  logged digest.
- A setting counts only if measured before PCR 12's separator, since anything running later can
  extend that PCR. The first image the firmware accepts after PCR 7's separator must be authorized by
  a Windows boot CA ("Microsoft Windows Production PCA 2011" or "Windows UEFI CA 2023", pinned by
  certificate hash); otherwise another system could boot with Secure Boot on and write PCR 12 itself.
  A new Microsoft boot CA has to be added here. Not covered: a firmware that logs no new authority for
  that image because an option ROM already used the same certificate.
- Enforcement is in one place, `authenticateDevice` (`utils/device-auth.ts`), so attest, Tier E
  lease and all clip routes get it. The boot route skips only the hardware gate.
- A failing machine keeps any lease it already holds until that lease expires.

## Spike results (2026-12-21)

Run on an Infineon TPM 2.0 (PC Client 1.05), not elevated, with temporary user-level keys.

- Certify and Quote work over TBS with empty authorization. Both handles come from the
  `PCP_PLATFORMHANDLE` property (provider: TBS context; key: TPM handle).
- A PCP identity key signs RSASSA with **SHA-1** by default. Before finalizing the AK, set
  `PCP_RSA_SCHEME` = 0x14 and `PCP_RSA_SCHEME_HASH_ALG` = 0x0B, both as 32-bit values; it then
  signs with SHA-256. The server refuses a SHA-1 AK.
- The quote's `pcrDigest` uses the AK's scheme hash, not the PCR bank's.
- The RSA EK certificate (provider property `PCP_RSA_EKNVCERT`, a certificate store) matches the key
  at handle 0x81010001. Its issuer is an Infineon intermediate named in the certificate's AIA, so
  `DEVICE_EK_CA_DIR` needs intermediates as well as roots.
- `Tbsi_Get_TCG_Log_Ex` returns the boot log without elevation. Replaying its SHA-256 digests
  matches PCRs 0 to 7 and 11 to 14. PCR 12 carries the boot debugging, kernel debugging, test
  signing, code integrity, safe mode and WinPE values as nested `EV_EVENT_TAG` events.
- Credential activation works **only elevated**, both through PCP's activation property and as a
  raw TBS command (EK authorized by a `PolicySecret(endorsement)` session). Not elevated, TBS returns
  `TPM_E_COMMAND_BLOCKED` and PCP "value is out of range". The device service runs as SYSTEM.

## Steps

**0. Design doc and hardware spike (gate).** Save this as `site/history/tpm-attestation-design.md`.
Then an ignored Rust test on real TPM hardware, user-scope throwaway keys, no service install: read
EK cert, make and activate an AK, certify a PCP ECDSA key, quote, read the TCG log. The open
questions are whether PCP keys can be certified and quoted over TBS with empty authorization, what
AK algorithm PCP gives, and how Windows encodes the PCR 12 events. If certify fails, stop and go
back to the owner. Reference to check: google/go-attestation (`attest/pcp_windows.go`).

**1. Server verifiers** (pure, unit tested):

- `utils/tpm.ts`: TPMT_PUBLIC and TPMS_ATTEST parsing, Name, MakeCredential (RSA-OAEP, KDFa,
  AES-128-CFB, HMAC, all `node:crypto`), signature checks.
- `utils/boot-log.ts`: bounds-checked TCG log parse, replay, policy; size cap.
- EK chain check beside `utils/machine-cert.ts`, reusing its `toPem`, `readAll` and `openssl verify`.

**2. Enrollment, storage, admin.**

- `db/schema.ts` and migration 0018: `hardware`, AK public, EK hash and maker, boot PCR digest,
  verdict, reason and time on `devices`; attestation result on `device_enrollments`.
- `utils/enrollment.ts`, new `api/enroll/challenge.post.ts`; exact-path exemption in
  `middleware/mtls.ts`, rate group `enroll` in `middleware/rate-limit.ts`.
- `api/admin/devices.get.ts`, `device-enrollments/[id]/approve.post.ts`, a new exempt route,
  `DeviceAdmin.vue` (show hardware and boot state; approving an unverified machine says so).
- Audit: attestation failed, boot rejected, hardware exempted.

**3. Agent attestation.** New `agent/src/attestation.rs` (AK, activation, Certify, Quote over TBS);
reuse `tpm.rs`; keys made in `enroll.rs`; flow in `enroll_client.rs`.

**4. Boot quote.** `device_service.rs` (quote in `sign`, log upload), `signer.rs` `DeviceSignature`
gains `quote`, pass-through in `service_signer.rs`, `device_api.rs`, the viewer's bridge and
`app/utils/key-holder.ts`; `api/attest/boot.post.ts` (exact-path exemption, rate group `attest`);
the gate in `device-auth.ts`.

**5. Docs.** `site/configure/devices.md`, settings page, threat model T-15/T-24, test plan, flow
diagrams (`site/public/message-flows.html`), CLAUDE.md, `agent/README.md`.

Ship `off` by default; operators run `report` across the fleet, then switch to `require`.

## Verification

- Unit (`tests/unit`): parsers and policy, including truncated input, wrong extraData, unrestricted
  AK, forged event data, each unsafe setting, and missing PCR 12 events.
- Interop: `swtpm` + `tpm2-tools` in a container activates the server's MakeCredential output and
  produces the committed Certify and Quote fixtures, with a test EK root.
- API (`tests/api/p13-attestation.test.ts`, software-TPM helper in `tests/lib/drm.mjs`): each mode,
  auto-enroll, queue, exempt, replayed challenge, changed PCRs, Tier E and clip refusal. Existing
  P10 and Tier E tests pass unchanged with the default `off`.
- Agent: `cargo test`, plus ignored hardware tests.
- Real hardware: the spike tool on a physical TPM against a `require` server. The VirtualBox VM is
  expected to have no maker EK certificate, so it covers only the unverified and exempt paths.
- Real EK certificates and boot logs identify a machine: keep captures gitignored, never committed.

## Built (2026-12-22)

Steps 1 to 5 are done. One change from the plan: an admin's exemption also covers a verified
machine whose boot was rejected, because the authority rule can reject a legitimate PC (an add-in
card signed under the third-party UEFI certificate).
