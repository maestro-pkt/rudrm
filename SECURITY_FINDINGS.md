# Security Audit Report: RUDRM

> **Dated snapshot (2026-12-21), superseded as live guidance.** This is one auditor's
> report against commit `425075c` plus the then-uncommitted tree. The maintained,
> hand-updated security record is `site/security/threat-model.md` (findings T-01…T-46);
> where this report and the threat model disagree, the threat model and the code win.
> Retained as evidence of what that audit found at the time.

**Date:** 2026-12-21
**Auditor:** Claude Security Auditor
**Commit:** `425075c` plus the uncommitted content-delete feature
**Scope:** gitleaks (history and working tree), trivy, `npm audit` (5 lock files), `cargo audit`, semgrep (509 files),
and a targeted manual review of the content-delete feature, the T-31/T-32 guards, `deploy/release.ps1`, the release
image and the Office test hooks. Replaces the 2026-12-19 report.
**Risk Rating:** High

## Executive Summary

No authentication, authorization or cryptographic break was found in the application code. Two problems are in how
the project is built and stored: a Forgejo access token is committed and pushed in `HOWTO.md`, and the release image
contains the file key-encryption key from whichever machine built it. Fix both before the next release.

## Findings

### HIGH - Forgejo access token committed and pushed
- **Fingerprint:** `HOWTO.md:build:gitleaks.generic-api-key:FORGEJO_TOKEN`
- **Location:** `HOWTO.md:5-9`, added in `00f4436`, contained in `origin/main`
- **Triage:** reality=`real` (a 40-character non-placeholder value), confidence=`high`. The token was not tried, so
  whether it is still valid is unknown.
- **Impact:** `release.ps1` documents its scopes as `write:repository` and `write:package`. If it is still valid,
  anyone who can read the repository or a clone could push code, replace release files (the MSI) and push container
  images. An anonymous API request for the repository returns 404, so it does not appear to be public.
- **Remediation:** revoke the token in Forgejo now, then delete the lines from `HOWTO.md`. Revoking matters more than
  rewriting history. Keep the new token outside the repository.
- **Effort:** Low

### HIGH - Release image contains the key-encryption key
- **Status (2026-12-21):** `.dockerignore` fixed; a freshly built `prod` image has no `/app/.kms`. Uncommitted. **Still open:** remove published images that hold the key, and before upgrading a `file`-KMS deployment that relied on the baked-in key, copy `/app/.kms/kek.bin` out of the old container and mount it.
- **Fingerprint:** `server/.dockerignore:-:dockerignore.secret-in-context:.kms`
- **Location:** `server/.dockerignore` (no `.kms` entry) with `COPY . .` in `server/Dockerfile`; published by
  `deploy/release.ps1`
- **Triage:** reality=`real`, confidence=`high`. Verified: `/app/.kms/kek.bin` in the local
  `rudrm-test-nuxt-mtls` image is byte-identical to `server/.kms/kek.bin` on this machine. That image is a local test
  image. No registry image was checked, but `release.ps1` builds from the same context.
- **Impact:** anyone who can pull a published image gets the builder's KEK, which unwraps every content key made under
  it. A deployment that runs the image with the default `file` provider and nothing mounted at `/app/.kms` would use
  that same key.
- **Remediation:**
  ```
  # server/.dockerignore
  .kms
  ```
  Then delete any published image built from a tree that had `server/.kms/`, and treat that KEK as disclosed (for a
  development stack, reset the data and let a new key be generated). Deployments using `file` need a volume at
  `/app/.kms` (or `KMS_KEK_PATH`), or the key is lost when the container is recreated.
- **Effort:** Low

### MEDIUM - Release image runs as root
- **Fingerprint:** `server/Dockerfile:-:trivy.DS-0002:no-USER`
- **Location:** `server/Dockerfile`, stage `prod`
- **Triage:** reality=`real`, confidence=`high` (open since 2026-12-18; it matters more now that the image is published)
- **Impact:** code execution in the server process is root in the container.
- **Remediation:** in the `prod` stage, make `/app/.kms` writable by `node`, then `USER node`. Check that the mounted
  PKI files are readable by that user.
- **Effort:** Low to Medium

### LOW - GCM tag length is not enforced
- **Status (2026-12-21):** fixed, uncommitted. `tests/unit/aes-gcm.test.ts` failed under Node 24 before the change and the unit suite passes after it (75/75). Node 26 rejects short tags by itself, so this test only proves anything on Node 24.
- **Fingerprint:** `server/server/utils/aes-gcm.ts:aesGcmDecrypt:semgrep.gcm-no-tag-length`
- **Location:** `server/server/utils/aes-gcm.ts:20`, `server/server/utils/kms.ts:79`
- **Triage:** reality=`real`, confidence=`medium`. Node accepts a shortened tag, so a blob truncated by someone who can
  write to the object store or database is checked against as few as 4 bytes. That attacker position is already
  privileged.
- **Remediation:** `createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 })` in both places.
- **Effort:** Low

### LOW - Item quota does not bound storage
- **Fingerprint:** `server/server/api/content.post.ts:handler:review.quota-excludes-revoked`
- **Location:** `server/server/api/content.post.ts` (the T-31 quota)
- **Triage:** reality=`real`, confidence=`high`. Revoked items are not counted but keep their blobs, so a creator can
  create, revoke and repeat, limited only by the creation rate limit (20 a minute by default).
- **Remediation:** count every item without `deleted_at` (deleting removes the blobs). The error text, which tells
  people to revoke, changes with it.
- **Effort:** Low

### LOW - CI actions are referenced by mutable tags
- **Fingerprint:** `.forgejo/workflows/ci.yml:-:semgrep.github-actions-mutable-action-tag`
- **Location:** `.forgejo/workflows/ci.yml:24,44,57,69`
- **Remediation:** pin `uses:` to commit hashes.
- **Effort:** Low

### LOW - Vulnerable dependency versions, no reachable path found
| Package | Where | Severity (advisory) | Assessment | Fix |
|---|---|---|---|---|
| drizzle-orm 0.44.7 | `server` | High (CVE-2026-39356, identifier escaping) | No reachable path found: `alias()` names are constants and `sql.identifier` is not used | 0.45.2 |
| tar 7.5.24 | `server`, via nuxt > nitropack > @vercel/nft > node-pre-gyp | High | Build-time tooling; no request reaches it | override to 8.x, test the build |
| vite | `site` (vitepress) | Critical | Documentation dev server and build only; do not expose `docs:dev` | wait for vitepress |
| image-size 1.2.1 | `docs/presentation` | High (denial of service) | Builds the slide deck from local files | 2.0.3 |

`server` also has 13 moderate and 1 low advisory that were not assessed one by one. `tests` has none.
`cargo audit`: three yanked `serde` 1.0.229 crates, no vulnerability.

### INFO - A deleted item's title can still appear in pending clip grants
`server/server/api/clip/pending.post.ts` does not filter `content.deletedAt`. Only the person who created the grant
sees it, for at most 10 minutes, and redeeming it is refused.

## Content-delete feature (uncommitted)

No authorization flaw found. Delete is creator-only; `getEffectiveAccess` refuses a deleted item; `PATCH` refuses it
because its status is `revoked`; live licenses and shares are revoked; the route is rate limited. The title and
metadata stay in the database row. This was a code read; its tests were not run.

## Changes since 2026-12-19

- **Resolved:** the proxy now binds `127.0.0.1` by default.
- **Still open:** root container, drizzle-orm, tar, yanked crates.
- **New:** the token, the KEK in the image, and the other Low and Info items above.

## Secrets Found

| Type | Location | Status |
|---|---|---|
| Forgejo token | `HOWTO.md` | **Real - revoke** (finding above) |
| File KEK | built images | **Real** (finding above) |
| Private keys | `pki/out/**`, `extension/.signing/` | On disk only, not tracked |
| ClipGrant signatures | `deploy/backups/*.sql` | Not tracked; grants are single-use and long expired |
| `generic-api-key` | `extension/manifest.json` | Public key, by design |
| `generic-api-key` | `deploy/local.env:22`, `.agents/product-marketing.md:60` | False positives (comment, prose) |
| `generic-api-key` | `tests/vm/windows-*.ps1` | Test VM product key or password parameter; not verified |
| `curl-auth-user` | `deploy/docker-compose.yml`, old `deploy/README.md` | Development credentials; not confirmed to be placeholders |
| `gcp-api-key` | `docs/research/*_files/` | Keys inside a saved third-party web page, not this project's |

## Triaged as not findings

- `server.mjs:35` `rejectUnauthorized: false` is deliberate; `middleware/mtls.ts` enforces the certificate.
- `nginx.conf:60` passes `$host` to OpenSearch Dashboards, which listens on loopback by default.
- semgrep's `unsafe`, `current_exe` and `temp_dir` notes in `agent/` are informational; not reviewed line by line.
- Office add-in test automation is compiled into Debug builds only, and the MSI build uses Release.

## Positive Observations

- Tombstoned items are refused inside `getEffectiveAccess`, so every access path that uses it inherits the check.
- Segment and font routes bind to the caller's certificate and check revocation and expiry.
- State-changing requests are checked for cross-site origin and content type; new expensive routes are rate limited.

## Recommendations (Priority Order)

1. **Now:** revoke the Forgejo token.
2. **Before the next release:** add `.kms` to `server/.dockerignore`, remove any published image that has the key,
   run the container as non-root.
3. **Soon:** drizzle-orm 0.45.2, `authTagLength`, the quota count.
4. **Later:** pin CI actions, clear the yanked crates, filter deleted items from pending grants.

## Out of Scope

- No dynamic or penetration testing, and no test suites were run.
- Not reviewed by hand in this pass: most of the Rust agent, the C# add-ins, the MSI scripts and the PKI scripts.
- Infrastructure outside the repository, including the Forgejo server.
