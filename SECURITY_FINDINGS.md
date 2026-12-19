# Security Audit Report: RUDRM

**Date:** 2026-12-18
**Auditor:** Claude Security Auditor (default mode; semgrep, bandit and pip-audit not installed)
**Scope:** dependency audits (`server/`, `tests/`, `agent/`), trivy secret and misconfiguration scan, gitleaks, and a
manual read of the code touched since the last audit: `api/enrol/*`, `utils/{enrolment,machine-cert,attestation-nonces}.ts`,
`middleware/cross-site.ts`, `api/print-requests/*`, `api/segment/[id].get.ts`, `utils/paging.ts`, the PROXY-protocol
listener in `server.mjs`, `agent/src/link.rs`, `deploy/msi/{rudrm-setup.ps1,Rudrm.wxs}`, `deploy/docker-compose.yml`.
**Risk Rating:** Low to Medium. No exploitable High finding. This run did not re-read the whole codebase.

## Executive Summary

The previous report's one High finding (Postgres and RustFS published on all interfaces) is resolved: the main compose
file publishes neither, and only `docker-compose.debug.yml` binds them to 127.0.0.1. The new code (fleet enrolment,
print requests, paging, the proxy listener, the MSI scripts) has no authorization or injection flaw that I could
demonstrate. What remains is dependency hygiene, a root container, and a gap in what the tools could scan.

## Findings

### MEDIUM — `server/Dockerfile` runs as root
- **Fingerprint:** `server/Dockerfile:-:trivy.DS-0002:no-USER`
- **Source:** trivy `DS-0002` (HIGH by trivy's rating; Medium here because the container is on an internal network
  and exposes only the app's own ports)
- **Triage:** reality=`real`, confidence=`high`
- **Impact:** a code-execution bug in the Node process would run as root in the container, and `node_modules` and
  `.kms/kek.bin` are writable by it.
- **Remediation:** add `USER node` after install and make `.kms` and the build output owned by that user. The dev
  bind mount of `../server` may need matching ownership, so test `nuxt` and `nuxt-mtls` after the change.
- **Effort:** Low to Medium

### LOW — `drizzle-orm` 0.44.7 has a high-rated advisory (SQL injection through escaped identifiers)
- **Fingerprint:** `server/package.json:-:npm-audit.drizzle-orm:<0.45.2`
- **Triage:** reality=`real` advisory, not reachable. `grep` finds no `sql.identifier` or `sql.raw` anywhere in
  `server/server`, so no attacker-controlled identifier reaches the library.
- **Remediation:** upgrade to 0.45.2 or later (0.x minor bump, so run `db:generate` and check it reports no schema
  drift, then `npm test`).
- **Effort:** Low

### LOW — `tar` <= 8.0.1 (several advisories), build time only
- **Fingerprint:** `server/package.json:-:npm-audit.tar`
- **Triage:** reality=`real`, not reachable at runtime. It arrives through `nitropack → @vercel/nft → node-pre-gyp`
  and never handles untrusted archives.
- **Remediation:** `npm audit fix` if it does not force a Nuxt downgrade; otherwise wait for upstream.
- **Effort:** Low

### LOW — yanked crates in the agent: `serde`, `serde_core`, `serde_derive`
- **Fingerprint:** `agent/Cargo.lock:-:cargo-audit:yanked`
- **Triage:** reality=`real`, confidence=`high`. These are yank warnings, not vulnerabilities.
- **Remediation:** `cargo update -p serde` to move to an unyanked release, then `cargo test`.
- **Effort:** Low

### INFO — the proxy publishes on all interfaces, but `CLAUDE.md` says 127.0.0.1
- **Location:** `deploy/docker-compose.yml:331` (`0.0.0.0:443:443`; the loopback form is commented out on line 330)
- **Triage:** reality=`real` configuration drift. Probably intended for a LAN test, since the app does its own mTLS
  and the proxy never terminates it. The logs route (OpenSearch Dashboards) does end TLS at nginx with its own login.
- **Remediation:** either restore the loopback binding or update `CLAUDE.md` and `deploy/README.md` to say the proxy
  listens on all interfaces. Decide on purpose; I did not change it.

## Secrets Found

| Type | Location | Status |
|---|---|---|
| gitleaks `generic-api-key` | `extension/manifest.json` | False positive: the manifest `key` is the extension's public key (SPKI), published by design. The private `extension/.signing/extension-key.pem` is gitignored and not tracked. |
| gitleaks `generic-api-key` | `.claude/skills/video/evals/evals.json`, `.agents/skills/video/evals/evals.json` | False positive: example strings inside a third-party skill, not project code |
| gitleaks `curl-auth-user` | `deploy/README.md` (2 hits) | Documentation examples of dev credentials; I did not confirm they are placeholders |
| Test VM passwords | `tests/vm/windows-*.ps1` | Generated or test-only values for a throwaway VM; no production secret seen |

No tracked `.pem`, `.key` or `.env.keys` files. `server/.env` is the dotenvx-encrypted file.

## Positive Observations

- `POST /api/enrol` and `/api/enrol/nonce` check shapes and name format, hold a nonce cap and a queue cap of 1,000
  with 429, and verify the ML-DSA signature before any DB write. The machine certificate is bound into the signed
  purpose string.
- `middleware/cross-site.ts` still requires same-origin fetch metadata and a JSON body on every state-changing route.
  No GET handler writes to the database (checked across `api/**/*.get.ts`).
- Print requests: only the item's creator can decide (`createdBy` check, 404 otherwise), and the creator can't ask
  to print their own item.
- `rudrm://` links are parsed to a single strict shape in `link.rs`, with tests that reject extra `user` and server
  fields.
- The MSI creates `ProgramData\RUDRM\device` with an SDDL limited to SYSTEM and Administrators, and `rudrm-setup.ps1`
  validates the server address and extension IDs by regex before using them.
- KMIP and OpenBao clients pin their own CA; nothing sets `NODE_TLS_REJECT_UNAUTHORIZED`. The only
  `rejectUnauthorized: false` is the documented one in `server.mjs`, where `mtls.ts` does the enforcement.
- `tests/` has zero npm advisories.

## Dependency Vulnerabilities

| Package | Version | Advisory | Severity | Reachable |
|---|---|---|---|---|
| drizzle-orm | 0.44.7 | SQL injection via identifiers | High | No |
| tar | 7.5.24 | symlink escape, PAX header injection, DoS | High | No (build time) |
| 13 packages (nuxt, nitropack and others) | various | glob DoS and similar | Moderate | No (build tooling); `npm audit` also lists 1 low |
| serde, serde_core, serde_derive | — | yanked | — | n/a |

`npm audit` totals for `server/`: 16 (1 low, 13 moderate, 2 high, 0 critical).

## Recommendations (Priority Order)

1. **This sprint:** run the server container as a non-root user. Upgrade `drizzle-orm`.
2. **Soon:** `cargo update -p serde`; `npm audit fix` for `tar` if it is clean.
3. **Decide:** whether the proxy should listen on all interfaces, and make the docs match.
4. **Ongoing:** install `semgrep` and `bandit` so the SAST phase can run. This run had only trivy, gitleaks, npm
   audit and cargo-audit.

## Out of Scope and Not Covered

- **No SAST run:** semgrep and bandit were not installed. Code review was manual and limited to the files listed above.
- **Not reviewed this run:** `office-addin/` C#, the rest of `agent/src` (the TPM, pipe, viewer and authenticode
  code), `deploy/policy`, the PKI scripts, the extension's `background.js`, and the OpenSearch and Vector config.
  The previous audit's coverage of `server/server/**` was not repeated.
- **Not scanned:** NuGet packages for the add-ins; trivy's vulnerability scanner (it crashed on `site/.vitepress/cache`,
  so only the secret and misconfiguration scanners ran). `site/` was skipped for the same reason.
- **Already tracked in `docs/threat-model.md`:** T-08, T-11, T-12, T-14, T-15, T-20, T-23 to T-28. These were not
  re-assessed.
- No runtime testing was done; nothing here was exploited.
