# Single installer (part 2) - design

Status: **built (2026-12-14)** — the single MSI, `rudrm://` links and the managed-storage
extension are implemented (`agent/src/link.rs`, `extension/content-bridge.js`,
`deploy/msi/check-msi.ps1`). The "draft for approval" framing is the original record. The
P11-20…29 VM install checks are still not recorded as run — see the test plan; that caveat
survives this banner. Live guidance: [Windows install (MSI)](/install/windows-msi). Part 1
(fleet enrollment) is merged; this builds on it
([fleet-enrollment design](fleet-enrollment-design.md)).

## Intent

One Windows installer that lets whoever runs it choose how much of RUDRM a PC gets, instead of
today's all-or-nothing MSI. IT deploys it (Intune, GPO, `msiexec`), and an administrator can also
run it by hand. The server is **not** always localhost, so nothing about the server is baked into
the build: the person installing supplies the address.

## The three choices

The choices nest, matching what each use needs:

| Feature  | Choice                 | What it installs                                                                                                                   | Use it gives                                                 |
| -------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `TierD`  | A: view in Chrome/Edge | Settings (`Server`, `CaBundle`), the CA bundle copied to `C:\ProgramData\RUDRM`, optionally the RUDRM root CA trusted machine-wide | View Tier D content in a browser                             |
| `Office` | B: + Word/PowerPoint   | `rudrm-agent.exe`, the sign-in `pipe-server`, the `RudrmDevice` service (enrolls itself), both VSTO add-ins                        | Clip into Office                                             |
| `TierE`  | C: + protected viewer  | The native-messaging host registration, the browser extension (force-installed by policy), the `rudrm://` link handler             | Open Tier E content from the browser in the protected viewer |

`Office` requires `TierD`; `TierE` requires `Office` (the protected viewer is the agent, and
Tier E needs the enrolled device). `ADDLOCAL=TierD`, `ADDLOCAL=TierD,Office` or
`ADDLOCAL=TierD,Office,TierE` choose from the command line; the setup UI shows the same tree.
Feature A on its own installs no agent: it only trusts the CA and records the server, which is
all a browser-only person needs besides their own certificate.

## Goals

- One MSI, per machine (the add-ins and device service need HKLM and a service), usable silently
  by IT and interactively by an administrator.
- The server address is an install-time input: the `SERVER` property, or a setup page that asks
  for it. It must be an `https://` address; a silent install without it fails with a clear
  message; the setup page refuses to continue with an invalid one.
- The person imports their own `.p12` by double-clicking it. The installer never handles
  personal certificates or keys. The documentation says how.
- The extension is **one build published to the Chrome Web Store and Edge Add-ons** that works
  against any server.

## Non-goals

- A per-user, no-admin install (it can't do Office clips or the service; decided earlier).
- Importing the person's certificate; installing the device certificate (devices have none).
- Authenticode-signing the MSI (still listed as not started), TPM key attestation.
- Actually submitting to the stores. We prepare the package and the documents; submitting needs
  the owner's store accounts and is theirs to do.
- Anti-goal: a design that only works for `localhost` or `drm.local`.

## Approaches considered

The user picked **A**.

- **A. Extension configured by policy, plus a `rudrm://` handler (chosen).** One store build; the
  server address comes from browser policy; the link handler lets Tier E open without the
  extension. Most work.
- **B. No extension, `rudrm://` only.** Smallest, but drops the extension the user wants kept.
- **C. Keep the extension as it is.** Hardcoded origins (`drm.local`, `localhost`) can't serve
  other customers without a per-customer build.

## Design

### Server address in the extension

`externally_connectable` can't take a wildcard host, so the page no longer talks to the extension
directly. The extension gets a content script that bridges the page to the background worker:

1. The page posts a `window.postMessage` request (`ping`, `open-viewer`); the content script,
   running only on `https://*/viewer/*`, forwards it to the background worker with
   `chrome.runtime.sendMessage`.
2. The background worker reads `server` from **managed storage** (browser policy; declared in
   `managed_schema.json`). It answers only if `sender.origin` equals that server's origin, and
   keeps today's validation (UUID content id) and the 10 s native-messaging timeout.
3. With no policy value, the worker answers nothing and does nothing. **A production build must
   take the server from managed storage only**, never from the page or from `storage.local`.

**My call, and its cost:** the content script needs the host pattern `https://*/viewer/*`, which
Chrome shows as "read and change data on all websites" and which may lengthen store review and
needs a plain justification (it forwards two message types and acts only for the policy's
server). Per-origin optional permissions would avoid the warning but need a manual click per
browser, which defeats IT deployment. If that warning is unacceptable, the alternative is
dropping the extension for approach B.

The page side (`app/utils/drm-extension.ts`) stops using `DRM_EXTENSION_ID` and
`chrome.runtime.sendMessage(EXTENSION_ID, ...)`; it uses the postMessage bridge.

### `rudrm://`

- Registered by feature C: `HKLM\SOFTWARE\Classes\rudrm\shell\open\command` runs
  `rudrm-agent.exe open-url "%1"`.
- Link shape: `rudrm://open?content=<uuid>`. The agent **ignores any server in the
  link** and uses its configured one; it validates that `content` is a UUID, and then does what the extension's `open-viewer` does today (start the protected
  viewer). A web page that launches it can therefore only open a content item on the configured
  server, the same power the extension has.
- The viewer page uses the extension when it answers `ping`, otherwise shows an "Open in
  protected viewer" link to `rudrm://`. It can't tell whether a handler exists, so the text says
  what to do if nothing opens.
- With the browser policy written (below) the installer also allows the protocol from the
  server's origin (`AutoLaunchProtocolsFromOrigins`), so there's no prompt.

### Browser policy written by the installer

For feature C, when `WRITEBROWSERPOLICY=1` (default), per browser (Chrome and Edge):
`ExtensionInstallForcelist` (store ID plus the store's update URL), the extension's managed
`server` value, and `AutoLaunchProtocolsFromOrigins`. These are in `HKLM\SOFTWARE\Policies\...`.

**Group Policy collision:** a GPO that manages those same lists purges values it did not write,
so on a fleet that manages Chrome/Edge by Group Policy or Intune the MSI's values would be
removed or would overwrite IT's. That is why `WRITEBROWSERPOLICY=0` exists: IT sets the same
three policies through the ADMX/JSON in `deploy/policy` (updated to include the managed
`server`), and the installer writes none. The list entry uses a high slot number so it doesn't
overwrite an existing entry 1. Force-install of a Web Store extension is accepted on PCs that are
not domain-joined, but the browser then shows "managed by your organization".

### Extension IDs and the store

The Chrome and Edge stores give the extension different IDs (and neither equals today's
development ID from the manifest `key`). The native-messaging manifest's `allowed_origins` must
list every ID that may call the agent. The IDs are properties of **our** store listings, so
they're fixed at **build** time (`build-msi.ps1 -ChromeExtensionId ... -EdgeExtensionId ...`), not
at install time; the development ID stays listed for unpacked testing. Until a store listing
exists the build uses only the development ID.

`extension/build-package.ps1` produces the store zip (without the `key` field). A document
[extension publishing guide](/install/extension-publishing) covers: accounts (Chrome Web Store one-time $5 developer fee, Edge
Add-ons free), listing text and the permission justification above, the privacy statement,
reviewing, and the **allow-list sheet for an enterprise** (extension ID per browser, update URL,
permissions incl. native messaging and the content-script host pattern, the native host name and
manifest path, the three policy names, and what the extension does and doesn't send).

### Setup UI

WiX 7 UI (`WixUI_FeatureTree`-style) with one extra page: **server address** (required, https),
**CA bundle file** (optional path to a PEM; copied to `C:\ProgramData\RUDRM\ca-bundle.pem`),
and a checkbox **Trust this CA on this PC** (imports the bundle's certificates into
`LocalMachine\Root`; off by default and off when silent unless `TRUSTCA=1`). Properties:
`SERVER`, `CABUNDLE`, `TRUSTCA`, `WRITEBROWSERPOLICY`, plus the existing
`DEVICEID`/`DEVICEKEY` for the dev/no-TPM case. `MachineCertIssuer` (part 1) becomes an
installer property `MACHINECERTISSUER` written to `HKLM\SOFTWARE\RUDRM\Agent`.

### Behavior kept

Upgrades replace an installed 0.9.x in place (the product keeps its upgrade code); uninstall
removes what the MSI wrote, including the policy values, the root CA it trusted and the
`rudrm://` registration, but **not** `C:\ProgramData\RUDRM\device` (the device key stays so a
reinstall doesn't need a new enrollment) unless the admin removes it. Policy keys written by Group
Policy (`deploy/policy`) still win over the installer's registry defaults.

## Calls made after a reviewer read this draft

Marked as my calls so they can be checked.

- **CA bundle.** Required when `Office` or `TierE` is chosen (the agent refuses to start without
  `CaBundle`, and that stays); optional for `TierD`. The setup page enforces it; a silent install
  of B or C without `CABUNDLE` fails with a message. A server with a publicly trusted certificate
  can pass a bundle holding that CA. No agent change.
- **One server address.** The installer writes the agent's `Server` and the extension's managed
  `server` from the same `SERVER`. The extension's value only decides which web page may talk to
  it; the agent always opens content on **its own** configured server, whatever it is asked.
  If IT sets them differently the viewer simply won't open from that page.
- **Existing browser policy.** The installer only ever _adds_ its own list entry (high slot
  number) and its own values, never edits or deletes another; uninstall removes only those.
  `WRITEBROWSERPOLICY=1` stays the default, and the documentation says that fleets which manage
  Chrome/Edge policy centrally should set it to 0 (the GPO purge above).
- **`DEVICEID` / `DEVICEKEY`.** Command-line properties only (never on a setup page), documented
  as for test machines without a TPM. They are the existing mechanism, unchanged.
- **Trusted CA bookkeeping.** With `TRUSTCA=1` the installer records the thumbprints it actually
  added (skipping certificates already in `Root`) under `HKLM\SOFTWARE\RUDRM\Agent`. Upgrade
  and repair remove recorded roots that are no longer in the bundle and add new ones; uninstall
  removes the recorded ones. A root that was already trusted is never recorded, so never removed.
- **Upgrade from 0.9.x.** It carries over what is installed: a 0.9.x install (which had
  everything) becomes all three features. `SERVER`, `CABUNDLE` and the other settings are read
  from the existing registry when not given, so a silent upgrade needs no new properties.
- **`rudrm://` and the user.** The link carries no user. The agent opens the viewer as the
  registered (or only) user, exactly as `open-viewer` does when the extension passes none, and a
  link can never switch who the viewer runs as. `[&user=<email>]` is removed from the link shape.

## Constraints

- WiX 7 (EULA accepted) as now; `build-msi.ps1` builds and validates.
- Windows 10/11 x64. The protected viewer needs the WebView2 runtime (part of Windows 11; on
  Windows 10 the evergreen runtime must be present): feature C checks and fails with a clear
  message rather than installing something that can't open.
- Never install on the dev machine (CLAUDE.md): the MSI and device service are tested on the
  `pqdrm-win11` VirtualBox VM.
- The extension's trust decision is the policy's server origin; nothing else may supply it.

## Left to the builder

WiX mechanics (feature tree, custom dialog, `https://` validation, importing a PEM bundle into
`Root` and removing exactly what was imported); the exact registry layout and slot number for the
policies (verify against Chrome and Edge in the VM); the managed-storage schema; the extension's
postMessage protocol details and the `rudrm://` argument parser (with unit tests); updating
`tests/manual/viewer-tier-e.mjs` to the new bridge (Playwright can't set HKLM policy, so tests
need a test-only way to supply the server that production builds don't contain); the docs
(`deploy/msi/README.md`, `deploy/policy`, [people and devices guide](/configure/people), a [Windows install guide](/install/windows-msi) for
each of A/B/C, the Vitest-adjacent checks in [manual test plan](/verify/test-plan), the flow diagram, CLAUDE.md, the
threat model entry for the content-script permission and `rudrm://`).

## Verification

On the VM: each of `ADDLOCAL=TierD`, `TierD,Office`, `TierD,Office,TierE` installs the expected
pieces and nothing else; a silent install with no `SERVER` fails; upgrade from 0.9.x; uninstall
leaves the device key and removes the rest; in Edge with the policy written, the extension
installs from a (test) source, answers `ping` only for the configured server, and opens the
protected viewer; the same with the extension absent through `rudrm://`; a page on another origin
gets no answer; a malformed `rudrm://` link is refused. `cargo test` covers the link parser and
`enroll`-style status text as before.
