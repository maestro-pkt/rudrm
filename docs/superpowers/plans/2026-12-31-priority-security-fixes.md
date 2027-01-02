# Priority Security Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the priority-1 findings in `site/security/summary.md` (rows 1 to 7): the encoded-path bypass, the lease race, the release image, Windows file permissions, disabled people's shares, and interception of the protected viewer.

**Architecture:** Each fix goes in the layer that owns the rule: one request-path helper for the middleware, one re-checkable function in `lease-core.ts`, the existing `liveShares`/`revoke.ts` pair, one permission function in `setup.ps1`, and the viewer's WebView2 setup and message bridge. No new dependencies and no schema change.

**Tech Stack:** TypeScript (Nuxt/h3 1.15, Drizzle, Vitest, PGlite), PowerShell, Rust (webview2-com 0.39, rustls 0.23).

**Spec:** `site/security/summary.md`; details in `site/security/FINAL-REPORT.md` #1 to #6, #20, #23, #24, #63.

## Global Constraints

- Branch `fix/priority-security` off the current branch. Commit after each task; push only when asked.
- Do not deploy the docs site while `site/security/summary.md`, `FINAL-REPORT.md` or `report/` are in it.
- Do not install the MSI or the device service on the dev machine.
- Do not set `rejectUnauthorized: true` or change `mtls.ts` path matching: it fails closed on raw paths today.
- Every fixed flaw gets a threat-model row (next ID T-60) and a test-plan row (next ID P9-134), in the task that fixes it.
- Unit tests: `npm run test:unit` in `tests/`. API tests: `npm test` in `tests/` against the `rudrm-test` stack (`npm run test:stack`).

## Decision needed before Task 5

Shares made by a disabled or removed person will **end for good**: re-enabling the person does not bring them back. The creator's approved extensions and the item's recipient list stay. This changes `site/configure/people.md`, which says shares stay after removal. If you want shares only paused while the account is disabled, Task 5 changes.

## Review Focus

1. Encoded path with a query string or trailing slash (`/%61pi/share?x=1`): refused the same as the plain path.
2. A body over the limit sent to an encoded route: still 413.
3. Removing a recipient while they renew a lease in a loop: no lease after the removal commits.
4. A share chain A to B to C where A is disabled: B's and C's shares both end.
5. A company network that reaches the RUDRM server only through a proxy: the protected viewer stops connecting (Task 6). It must be documented.

---

### Task 1: Middleware reads the path the router uses (rows 1 and 2)

**Files:**

- Create: `server/server/utils/request-path.ts`
- Modify: `server/server/middleware/cross-site.ts:72`, `rate-limit.ts:165`, `body-limit.ts:31`
- Test: `tests/unit/request-path.test.ts`, `tests/api/p9-cross-site.test.ts`

**Interfaces:**

- Produces: `requestPath(event: H3Event): string`, returning `event.path` (already percent-decoded by h3) without its query.

- [ ] **Step 1: Write the failing unit test** with a real h3 app (`createApp`, `toNodeListener` from `server/node_modules/h3`, on an ephemeral port): the three middlewares, then a catch-all handler. Assert:
  - `POST /%61pi/share` with `Origin: https://evil.example` answers 403, and so does `/%61pi/share?x=1`.
  - `POST /%61pi/content` declaring 49 MB answers 413.
  - A middleware that records `requestPath(event)` sees `/api/share` for `/%61pi/share`, and keeps `%2F` encoded.
- [ ] **Step 2: Run it** and see the first two fail (the request passes the checks).
- [ ] **Step 3: Implement `requestPath` and use it** in the three middlewares. `body-limit.ts` keeps its own trailing-slash strip.
- [ ] **Step 4: Add `P9-134`** to `p9-cross-site.test.ts`: the encoded share request with a foreign origin is 403 and `shares()` is unchanged. Add the test-plan row.
- [ ] **Step 5: Run** `npm run test:unit` and `npm test -- p9-cross-site p9-rate-limit`. Both pass.
- [ ] **Step 6: Add T-60** (fixed) to the threat model and commit `fix(server): middleware checks the decoded route path`.

### Task 2: Re-check access under lock before a lease returns keys (row 3)

**Files:**

- Modify: `server/server/utils/lease-core.ts:116-300`, `server/server/utils/extensions.ts:35-100`
- Test: `tests/unit/lease.test.ts`

**Interfaces:**

- Produces: `accessWindowEnd(contentRow, userId, access, reader = db)`; `approvedExtensionUntil` and `shareIsExtended` take the same `reader`.
- Produces, private to `lease-core.ts`: `assertLeaseAllowed(reader, caller, body, opts, now)` returning `{ licenseRow, contentRow, access, windowEnd, segmentRows, leaseTtlSeconds }`. It holds every check now between `lease-core.ts:117` and the segment-range checks, **except** the device proof, which consumes a nonce and runs once.

- [ ] **Step 1: Write failing tests.** The KMS stub's `unwrapKey` runs exactly in the gap, so make it a `vi.fn` and change the database inside it. In each case `issueLease` must reject and `leases` and `audit_log` gain no row:
  - license `revokedAt` set: 401 `/revoked/`
  - recipient row deleted: 403 `/tier no longer allowed/`
  - content `status: "revoked"`: 403 `/not active/`
  - segments deleted and replaced (new version): 400 `/segmentIds/`
- [ ] **Step 2: Run** `npm run test:unit -- lease`; the four cases fail with a lease returned.
- [ ] **Step 3: Implement.** Call `assertLeaseAllowed(db, ...)` first, so refusals still cost no KMS work. Unwrap outside the transaction. At the start of the existing transaction take `for("share")` locks in this order, then call `assertLeaseAllowed(tx, ...)` again and use its results for the expiry cap and lease row:
  1. the `content` row
  2. the caller's `users` row (refuse if not `active`)
  3. the `licenses` row

  The order matches `revokeForNewVersion` (content, then licenses), so it cannot deadlock with it. KEM encapsulation stays outside. Every query inside must use `tx`, or PGlite hangs.

- [ ] **Step 4: Check the writers.** PATCH, delete and body.put each update or lock the `content` row before changing access, which blocks behind the share lock. "End now" on an extension does not; it is covered because it then revokes the license row. State this in a comment at the lock.
- [ ] **Step 5: Run** `npm run test:unit` and `npm test -- p3- p5- p6-p7 p9-tier-e-lease p23-replace`. All pass.
- [ ] **Step 6: Add T-61** (fixed) and commit `fix(server): re-check access under lock before releasing lease keys`.

### Task 3: Keep local env files out of the release image (row 4)

**Files:**

- Modify: `server/.dockerignore`
- Test: `tests/unit/dockerignore.test.ts`

- [ ] **Step 1: Write the failing test:** every pattern in `server/.gitignore` that starts with `.env` also appears in `server/.dockerignore`, and `.env.key` does too.
- [ ] **Step 2: Run** `npm run test:unit -- dockerignore`; it fails on `.env.local`.
- [ ] **Step 3: Add** `.env.local` and `.env.key` to `server/.dockerignore`.
- [ ] **Step 4: Run** it again; it passes. Commit `fix(deploy): keep local env files out of the server image`.

`server/.env.key` is tracked in git and empty. Removing it is a separate question.

### Task 4: Restrict secrets on Windows in setup (row 5)

**Files:**

- Modify: `setup.ps1` (new function near `Set-EnvFile`; lines 903-916, 944-945, 981-984, 1002-1007, and wherever `deploy/tls` is created, near 838)
- Test: `tests/unit/setup-acl.test.ts` (skipped unless Windows)
- Docs: `site/install/windows.md` or the page that describes setup's files

**Interfaces:**

- Produces: `Protect-Private([string]$Path)`: on Windows, `icacls /inheritance:r` granting the current user, SYSTEM (`*S-1-5-18`) and Administrators (`*S-1-5-32-544`), with `(OI)(CI)F` for a folder and `F` for a file; elsewhere `chmod 700` or `600`. Throws through `Assert-Native`.

- [ ] **Step 1: Write the failing test.** Load only this function from `setup.ps1` with PowerShell's parser (`[System.Management.Automation.Language.Parser]::ParseFile`), run it on a temp folder holding a file, and on a single file. Assert with `Get-Acl` that no access rule is inherited from outside and that only the three identities appear.
- [ ] **Step 2: Run** it; it fails because the function does not exist.
- [ ] **Step 3: Implement** it and replace the inline OpenBao block with a call.
- [ ] **Step 4: Apply it** to `deploy/.env` after `Set-EnvFile`, to `deploy/tls`, and to `pki/$pkiName`. Apply to folders setup creates, never to a folder the operator chose (`SERVER_TLS_DIR` of their own).
- [ ] **Step 5: Seal backup.** Create `openbao_before_move` on the host, call `Protect-Private`, then copy into it. Change the container command so it empties the folder instead of removing and remaking it.
- [ ] **Step 6: Verify** with the test, then run `setup.ps1` on a fresh checkout in a scratch folder: it finishes, the server signs a license, and `icacls` on the three paths shows no `Users` entry. Running containers read these through bind mounts, so this start-up check is required.
- [ ] **Step 7: Add T-62** (fixed; existing installs need one more setup run) and commit `fix(setup): restrict keys and passwords on Windows`.

### Task 5: A disabled person's shares end (row 6)

**Files:**

- Modify: `server/server/utils/access.ts:63-103`, `server/server/utils/revoke.ts`, `server/server/api/admin/users/[id].delete.ts`, `[id].patch.ts:71`, `site/configure/people.md:75-81`
- Test: `tests/unit/access.test.ts`, `tests/api/p8-users.test.ts`

**Interfaces:**

- Produces: `reconcileSharesBy(userId: string, actorId: string, reason: string): Promise<{ revokedLicenses: string[]; revokedShares: string[] }>` in `revoke.ts`: `reconcileContentAccess` for each distinct item where that person has an unrevoked share.

- [ ] **Step 1: Write failing unit tests:**
  - a disabled sharer's share is `fallen` and gives no access
  - in a chain A to B to C with A disabled, both shares fall
  - a share with a creator-approved extension still stands
- [ ] **Step 2: Run** `npm run test:unit -- access`; they fail.
- [ ] **Step 3: Implement** in `liveShares`: read the sharers whose `users.status` is `active` through `reader`, and require it in `stands()` after the `extended` check and before the creator shortcut.
- [ ] **Step 4: Add `reconcileSharesBy`** and call it after `revokeUserLicenses` in both routes, reason `"the person who shared was disabled"`.
- [ ] **Step 5: API test `P9-135`:** bob shares with carol, carol gets a license, an admin disables bob, carol's next lease is 401 and the share is revoked. Restore bob afterwards.
- [ ] **Step 6: Run** `npm run test:unit` and `npm test -- p8-users p5- p9-rights-off`. All pass.
- [ ] **Step 7: Update** `people.md` and the response docs in `shared/openapi.json` if the route's fields change. Add T-63 (fixed) and commit `fix(server): shares end when their sharer is disabled`.

### Task 6: The protected viewer ignores the system proxy (row 7, first half)

**Files:**

- Modify: `agent/src/viewer.rs:427-448`
- Docs: `site/security/threat-model.md` (T-20), `site/install/windows-msi.md`

- [ ] **Step 1: Reproduce.** With a debug build, set the Windows user proxy to a logging proxy on `127.0.0.1`, open an item in the viewer and record that the proxy sees the connection.
- [ ] **Step 2: Pass environment options** instead of `None`: `webview2_com::CoreWebView2EnvironmentOptions::default()` with `set_additional_browser_arguments("--no-proxy-server")`. Confirm in the crate's `options.rs` how to turn it into `ICoreWebView2EnvironmentOptions`.
- [ ] **Step 3: Verify** that the same proxy now sees nothing and the item renders. Also verify with `--debug-port`, which sets its arguments through the environment variable, that the flag still applies.
- [ ] **Step 4: Run** `cargo test` in `agent/`.
- [ ] **Step 5: Document** that the viewer needs a direct route to the server, and commit `fix(agent): protected viewer bypasses the system proxy`.

### Task 7: No keys until the viewer's server certificate is checked (row 7, second half)

A user who controls DNS or their router can still redirect traffic and use their own root certificate. The agent therefore checks the certificate WebView2 accepted before it answers any key request.

**Files:**

- Create: `agent/src/server_cert.rs`
- Modify: `agent/src/viewer.rs` (message handler, around `:600-670`), `agent/src/main.rs` or `lib.rs` (module line)
- Test: unit tests in `server_cert.rs`

**Interfaces:**

- Produces: `verify_chain(ca_bundle_pem: &[u8], chain_der: &[Vec<u8>], host: &str) -> Result<(), String>`, using `rustls::client::WebPkiServerVerifier` with a `RootCertStore` built from the bundle only. No system roots.

- [ ] **Step 1: Spike, half a day at most.** In a debug build, call `CallDevToolsProtocolMethod("Network.getCertificate", {"origin": <server origin>})` after `NavigationCompleted` and log the reply. Expected: `tableNames`, a list of base64 DER certificates, leaf first. Note whether `Network.enable` is needed first. **If it returns no chain, stop here**, record the result in T-20 and ask before trying another design.
- [ ] **Step 2: Write failing tests** with certificates made in the test: a chain to the bundle's CA passes; a chain to another CA fails; the right CA with the wrong host name fails; an empty chain fails.
- [ ] **Step 3: Implement `verify_chain`** and run `cargo test server_cert`.
- [ ] **Step 4: Gate the bridge.** Only `host-info` is answered until the chain has passed; `attest`, `tier-e-lease-key`, `tier-e-unwrap` and `decrypt` reply with the error `server certificate not verified`. Check again at each `tier-e-lease-key`, and wipe the session on failure. Queue requests that arrive while the first check is running.
- [ ] **Step 5: Verify by hand** on the test VM: a normal open renders; a server certificate from a root added to the user store shows no content.
- [ ] **Step 6: Update T-20** to say exactly what remains (the page itself can still be replaced; other processes of the same user), keep the "do not claim Tier E resists the recipient" wording, and commit `fix(agent): check the server certificate before releasing Tier E keys`.

### Task 8: Close out

- [ ] **Step 1: Run** `npm run test:unit`, `npm test` and `npm run test:app` in `tests/`, and `cargo test` in `agent/`. Record any failure that also happens without these changes.
- [ ] **Step 2: Update** `site/security/summary.md`: mark rows 1 to 7 with their new state and threat-model IDs.
- [ ] **Step 3: Rebuild the MSI** only if a release is wanted; Tasks 6 and 7 reach people only through a new agent.
