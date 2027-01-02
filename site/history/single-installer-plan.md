# Single installer (part 2) Implementation Plan

> **Historical — executed (2026-12-14).** This plan has been implemented; do not re-implement
> it. Unchecked tasks and the dead spec path below are the original plan. Live guidance:
> [Windows install (MSI)](/install/windows-msi). (P11-20…29 VM install checks remain not
> recorded as run — see test plan.)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One per-machine MSI with three nested features (A Tier D, B + Office, C + Tier E), a server address chosen by the admin, a `rudrm://` link handler, and a store-ready extension that takes its server from browser policy.

**Architecture:** The MSI (WiX 7, `deploy/msi`) gets a feature tree, a custom setup page and properties that write the registry, browser policy and a protocol handler. The agent gains `rudrm://open?content=<uuid>` (the same viewer launch as the extension's `open-viewer`, always as the registered user, on the agent's own server). The extension drops `externally_connectable` for a content-script bridge on `https://*/viewer/*` that answers only the origin in managed storage.

**Tech Stack:** WiX 7, PowerShell, Rust (`agent/`), MV3 JavaScript (`extension/`), Nuxt/Vue (`server/app`), Playwright (manual scripts), VirtualBox VM `pqdrm-win11`.

**Spec:** [single-installer design](single-installer-design.md) (formerly
`docs/superpowers/specs/2026-12-14-single-installer-design.md`, which no longer exists; read
its "Calls made after a reviewer read this draft").

## Global Constraints

- Never install the MSI or the device service on the dev machine; use the `pqdrm-win11` VM.
- A production build takes the extension's server from managed storage only; the test-only way to supply one must not exist in the store package (`extension/build-package.ps1` must fail if it finds it).
- The agent opens content on its **own** configured server and as the registered user; `rudrm://` carries no server and no user. `content` must be a UUID (`viewer::valid_content_id`).
- The installer only adds its own browser-policy entries (high list slot) and removes only those; it never deletes the person's `.p12` or `C:\ProgramData\RUDRM\device`.
- `CABUNDLE` is required when `Office` or `TierE` is selected, optional for `TierD`. Silent install without `SERVER` fails with a message. `SERVER` must be `https://`.
- Feature C checks for the WebView2 runtime and fails clearly if absent.
- Upgrade from 0.9.x keeps all three features and reads missing properties from the existing registry.
- Update `docs/message-flows.html` for changed flows, [manual test plan](/verify/test-plan), [threat model](/security/threat-model), CLAUDE.md (project rules).

## Review Focus

- A web page on another origin, or `file://`/`http://` on the right host, must get no answer from the extension bridge (P11 test with a second origin).
- A malformed `rudrm://` link (missing `content`, non-UUID, extra query keys, a `server=` or `user=` key, path tricks, over-long) is refused and starts nothing.
- Installing B or C silently with no `CABUNDLE`, or any feature with a non-https `SERVER`, fails before changing the machine.
- `TRUSTCA=1` must never record or later remove a root that was already trusted before install.
- Uninstall removes only what the MSI wrote: policy values it added next to a customer's own `ExtensionInstallForcelist` entries must leave theirs intact.
- Repair and upgrade must not reset a `SERVER`/`MACHINECERTISSUER` that IT changed in policy.

---

### Task 1: `rudrm://` link in the agent

**Files:**

- Create: `agent/src/link.rs`
- Modify: `agent/src/main.rs` (module, launch-form handling next to `chrome_launch_args`, reuse `open_viewer`'s spawn)
- Test: unit tests in `agent/src/link.rs`

**Interfaces:**

- Produces: `pub fn parse_link(arg: &str) -> Result<String, String>` returning the validated content UUID; `rudrm-agent.exe rudrm://open?content=<uuid>` starts the protected viewer detached with `--show-errors` for the registered (or only) user, no `--user`.

- [ ] **Step 1: Write failing tests** `parse_link` accepts `rudrm://open?content=<uuid>` (also with a trailing `/`), and refuses: another scheme, another host/path (`rudrm://open/x`, `rudrm://evil?content=..`), missing or non-UUID `content`, any other query key (`server`, `user`, `x`), duplicate `content`, fragment, userinfo/port, whitespace, over 200 chars.
- [ ] **Step 2:** `cd agent && cargo test link` → FAIL (not defined).
- [ ] **Step 3: Implement `parse_link` in `link.rs`** (hand parsing, no URL crate; percent-encoding is refused); in `main.rs` treat a lone argument starting `rudrm://` like Chrome's origin argument is treated (see `chrome_launch_args`): run `parse_link` and spawn the viewer through the same spawn code as `open_viewer` (factor the spawn out so both use it; the link path passes `user = None`). A refused link shows a message box (reuse the `--show-errors` box) and exits non-zero.
- [ ] **Step 4:** `cargo test` and `cargo build --release` → PASS.
- [ ] **Step 5: Commit** `agent: open the protected viewer from a rudrm:// link`

### Task 2: Extension bridge and package

**Files:**

- Create: `extension/content-bridge.js`, `extension/managed_schema.json`, `extension/build-package.ps1`
- Modify: `extension/manifest.json` (remove `externally_connectable`; add `storage` permission, `storage.managed_schema`, `content_scripts` for `https://*/viewer/*` and the matching `host_permissions`), `extension/background.js`, `server/app/utils/drm-extension.ts`, `tests/manual/viewer-tier-e.mjs`, `extension/README.md`
- Test: `tests/manual/viewer-tier-e.mjs` (Edge, headed; Playwright can't set HKLM, so the script launches Edge with a `--load-extension` build whose managed value comes from `chrome.storage.managed` simulation: the dev build alone may read a test-only `serverOverride` from a file `extension/test-server.json`, which `build-package.ps1` refuses to package)

**Interfaces:**

- Produces: page → extension protocol over `window.postMessage`: request `{source:"rudrm-page", id, type:"ping"|"open-viewer", contentId?}`, reply `{source:"rudrm-extension", id, ok, error?}`. `drm-extension.ts` exports the same `extensionPresent()` and `openProtectedViewer(contentId)` (the `user` parameter is removed; the call site in `viewer/[id].vue` is updated).

- [ ] **Step 1: Write the checks in `viewer-tier-e.mjs`:** ping from the configured origin answers; a page served from a second origin (a tiny local server on another port) gets **no** reply within 3 s; `open-viewer` with a non-UUID is refused; with no managed server nothing answers.
- [ ] **Step 2:** Run in Edge → FAIL (bridge absent).
- [ ] **Step 3: Implement.** Content script relays page requests whose `event.source === window` and `event.origin === location.origin` to the worker with `chrome.runtime.sendMessage`; the worker reads `server` from `chrome.storage.managed`, compares `sender.origin` to its origin, keeps the UUID check and the 10 s native timeout, and never reads the server from `storage.local` or the page. `build-package.ps1` zips the extension without `key` and without `test-server.json`, and exits non-zero if `serverOverride` text is found in any packaged file.
- [ ] **Step 4:** Re-run the script → PASS (including the second-origin negative).
- [ ] **Step 5: Commit** `extension: bridge the page through a content script, server from policy`

### Task 3: Viewer page falls back to `rudrm://`

**Files:**

- Modify: `server/app/pages/viewer/[id].vue` (around the `extensionPresent()` branch, lines ~478-505, and `openProtected`), `server/app/utils/drm-extension.ts`
- Test: `tests/manual/viewer-tier-e.mjs`

**Interfaces:**

- Consumes: Task 2's `extensionPresent()`; Task 1's link form.
- Produces: `export function protectedViewerLink(contentId: string): string` returning `rudrm://open?content=<id>`.

- [ ] **Step 1: Write the check:** with no extension loaded, an E-or-D item shows "Open in protected viewer" as a link to `rudrm://open?content=<id>` and the E-only message no longer says the extension isn't installed but offers the link; with the extension loaded the old path still works.
- [ ] **Step 2:** Run the script without the extension → FAIL.
- [ ] **Step 3: Implement** the fallback (an anchor or `location.href`, no server or user in the link); keep the "managed-only" state when the person's tiers exclude D and no handler answers.
- [ ] **Step 4:** Script PASS; `cd server && npx nuxi typecheck` not available, so confirm the page loads in `viewer-browser.mjs` (Tier D unchanged).
- [ ] **Step 5: Commit** `viewer: open Tier E through a rudrm:// link when the extension is absent`

### Task 4: MSI feature tree, properties, registry, protocol, browser policy

**Files:**

- Modify: `deploy/msi/Rudrm.wxs`, `deploy/msi/build-msi.ps1` (`-ChromeExtensionId`, `-EdgeExtensionId`, validation), `deploy/msi/com.rudrm.agent.json` template (allowed origins from the IDs plus the dev ID)
- Create: `deploy/msi/ca.ps1` (or a WiX custom action; builder's choice) that copies the bundle and imports/removes roots, `deploy/msi/check-msi.ps1` (installs `Tests` nothing; inspects the built MSI's tables for feature conditions)
- Test: `deploy/msi/check-msi.ps1` against the built MSI (Feature/Condition/Registry tables), then the VM in Task 7

**Interfaces:**

- Produces: features `TierD`, `Office`, `TierE` (nesting per spec); properties `SERVER`, `CABUNDLE`, `TRUSTCA`, `WRITEBROWSERPOLICY` (default 1), `MACHINECERTISSUER`, `DEVICEID`, `DEVICEKEY` (command line only); launch conditions: `SERVER` starts `https://`, `CABUNDLE` present when `Office`/`TierE` selected, WebView2 runtime present for `TierE`; `rudrm` URL protocol under `HKLM\SOFTWARE\Classes\rudrm` running `rudrm-agent.exe "%1"`; per browser under `HKLM\SOFTWARE\Policies\{Google\Chrome,Microsoft\Edge}`: `ExtensionInstallForcelist` slot `9001`, `3rdparty\extensions\<id>\policy\server`, `AutoLaunchProtocolsFromOrigins`; the forcelist and managed server are written only when the build has the store ID for that browser.

- [ ] **Step 1: Write `check-msi.ps1`** asserting, from the built MSI: Feature table has the three features with the right parents; the agent files are in `Office`; the native host registry, protocol key, extension policy and add-ins are in the right features; launch-condition rows exist for the three rules above.
- [ ] **Step 2:** Run on the current MSI → FAIL.
- [ ] **Step 3: Implement** the WiX changes. Upgrade: keep the upgrade code; carry features over; read `SERVER`/`CABUNDLE`/`MACHINECERTISSUER` from the existing `HKLM\SOFTWARE\RUDRM\Agent` with `RegistrySearch` when not given. The `Server` registry value must not be overwritten on repair when IT set it by policy (policy key is separate; verify in the VM). Trusted CA: record imported thumbprints (only those not already in `Root`) under `HKLM\SOFTWARE\RUDRM\Agent\TrustedRoots`; upgrade/repair remove recorded roots no longer in the bundle and add new ones; uninstall removes the recorded ones.
- [ ] **Step 4:** `.\build-msi.ps1` builds and validates; `check-msi.ps1` → PASS.
- [ ] **Step 5: Commit** `msi: one installer with three features`

### Task 5: Setup page

**Files:**

- Modify: `deploy/msi/Rudrm.wxs` (UI), create `deploy/msi/Dialogs.wxs` if separate

**Interfaces:**

- Consumes: Task 4's properties.

- [ ] **Step 1: Extend `check-msi.ps1`:** the Dialog/ControlEvent tables contain the server page (edit box bound to `SERVER`, a CA file browse bound to `CABUNDLE`, a `TRUSTCA` checkbox) between the feature tree and Install, with a validation condition that blocks Next on a non-`https://` server.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3: Implement** the page (`WixUI_FeatureTree` extended); `DEVICEID`/`DEVICEKEY` never appear in the UI.
- [ ] **Step 4:** Build; check → PASS.
- [ ] **Step 5: Commit** `msi: setup page for the server address and CA`

### Task 6: Policy templates and docs

**Files:**

- Modify: `deploy/policy/*` (managed `server` and `AutoLaunchProtocolsFromOrigins` for Chrome and Edge in `browser-policy.json`/README, ADMX if the extension's schema is included), `deploy/msi/README.md`, [people and devices guide](/configure/people), [manual test plan](/verify/test-plan) (phase 11), [threat model](/security/threat-model) (T-27 the extension's all-sites content script and `rudrm://`; T-28 the installer's policy write), `docs/message-flows.html` (Tier E open from the browser: extension and link paths), `CLAUDE.md`, `TODO.md` only if it lists this
- Create: [Windows install guide](/install/windows-msi) (A, B, C for a person and for IT, the `.p12` double-click steps, the manual-admin path), [extension publishing guide](/install/extension-publishing) (accounts, listing text, permission justification, privacy statement, review, allow-list sheet)

- [ ] **Step 1:** Write the docs from the spec; every installer property appears in [Windows install guide](/install/windows-msi) with its default.
- [ ] **Step 2:** Render the changed diagram with the Playwright snippet used for diagram 16 and look at it.
- [ ] **Step 3: Commit** `docs: single installer`

### Task 7: VM verification

**Files:**

- Modify: [manual test plan](/verify/test-plan) (record results)

- [ ] **Step 1:** On `pqdrm-win11` (guest typing; `VBoxManage guestcontrol` hangs): install each of `ADDLOCAL=TierD`, `TierD,Office`, `TierD,Office,TierE`; confirm only the expected pieces exist; silent install with no `SERVER` and with `http://` fail; upgrade over the 0.9.x MSI; uninstall removes everything but `C:\ProgramData\RUDRM\device`; a pre-existing `ExtensionInstallForcelist` entry survives install and uninstall.
- [ ] **Step 2:** In Edge: `rudrm://` with a valid id opens the protected viewer; malformed links start nothing; the extension (dev ID, test source) pings only for the configured server.
- [ ] **Step 3:** Record each row as run or **not run** in the test plan; do not claim unrun rows. Commit `docs: single installer results`.
