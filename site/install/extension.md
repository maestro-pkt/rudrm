# Browser extension

This MV3 extension lets the viewer page open a Tier E item in rudrm-agent's **protected viewer**:
the agent's own window, excluded from screen capture, hosting the viewer page in WebView2
(`agent/src/viewer.rs`, threat model T-20).

That is all it does. Windows lets a process exclude only its own windows from capture, so the
agent can't protect a browser window. Tier E content is therefore never shown in a browser tab.
The extension also never passes an attestation token to a page, because a token in a tab would
give that tab Tier E without capture protection.

It has run in real Edge since 2026-12-09: `tests/manual/viewer-tier-e.mjs` loads it unpacked
with the agent registered as its native host (P9-25 to P9-27 in [manual test plan](/verify/test-plan)). Branded
Chrome 137+ ignores `--load-extension`, so Chrome isn't scripted. Loading it by hand in
`chrome://extensions` works the same way.

## How the viewer page uses it

A content script (`content-bridge.js`, on `https://*/viewer/*`) relays three messages from the
page (`server/app/utils/drm-extension.ts`, via `window.postMessage`) — but only when the page's
origin equals the configured server (see [How it finds the server](#how-it-finds-the-server-2026-12-14)
below). It answers only:

- `ping` — tells the page the extension is installed.
- `device-status` — asks rudrm-agent whether this PC can open Tier E items (enrolled device, TPM).
  A PC that isn't ready gets what it would without the extension.
- `open-viewer {contentId}` — asks rudrm-agent, over native messaging, to open the protected
  viewer for that item, detached from the browser. No user is sent: the agent opens it as the
  registered user.

There is no `externally_connectable` in the manifest and the page never talks to the extension
with `chrome.runtime.sendMessage`.

What the page shows in a browser:

- An E-only item requests no license. If the extension answers `ping`, the page shows "This item
  opens in the protected viewer" and asks the extension to open it. If not, it shows "This item
  needs a managed device".
- An item that allows E and D renders as Tier D, with an "Open in protected viewer" button.

Inside the protected viewer the extension plays no part. The page gets attestation tokens from
the agent through WebView2's bridge (`window.chrome.webview`), before its Tier E license and
before every lease (`server/server/utils/tier-e.ts`).

## Files

- `manifest.json`: MV3, `nativeMessaging` and `storage` permissions only, a `content_scripts`
  entry for `content-bridge.js`, the managed-storage schema, and a `key` that fixes the
  dev/unpacked extension ID.
- `content-bridge.js`: runs on viewer pages, checks the page origin against the managed
  `server`, and forwards only `ping`, `device-status` and `open-viewer` to the service worker.
- `background.js`: the service worker. Answers `ping`, and relays `device-status` and `open-viewer`
  (contentId only) to the native host `com.rudrm.agent` with `chrome.runtime.connectNative`.
- `com.rudrm.agent.json`: the native-messaging host manifest. It allows the extension ID
  and names `rudrm-agent.exe` by a relative path, so it works from the folder rudrm-agent is
  installed in.
- `offscreen/`: an unused stub from milestone 6, when Tier E decryption was planned
  for an offscreen document. Tier E keys never live in the browser at all — the protected
  viewer holds them in rudrm-agent (`key-holder.ts`); the in-page Worker is Tier D only.

## Install

For unpacked/dev builds the extension ID is `jhkemedbachcidmohmgpdjemkocgofnk`, because
`manifest.json` carries the public half of a packing key (private key in `.signing/`,
gitignored). Store builds strip that `key`, so the stores assign their own IDs per listing —
the ID to put in browser policy depends on which build you deploy.

The MSI (`deploy/msi`) installs rudrm-agent and registers the native host for Chrome and Edge. To
do it by hand:

1. Load this directory as an unpacked extension: `chrome://extensions` (or `edge://extensions`),
   turn on Developer mode, then Load unpacked. Check that the ID matches the one above.
2. Copy `com.rudrm.agent.json` next to `rudrm-agent.exe`.
3. Register the host. Set the default value of this key to the absolute path of the copied
   manifest:
   - Chrome: `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.rudrm.agent`
   - Edge: `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.rudrm.agent`
4. Give rudrm-agent its settings, through policy, `HKLM\Software\RUDRM\Agent`, or a
   `rudrm-agent-config.json` next to `rudrm-agent.exe`. The order is in `agent/README.md`,
   "Configuration". The browser launches the host as `rudrm-agent.exe chrome-extension://<id>/`,
   with no flags, so the settings can't come from the command line.
5. For the protected viewer, import the user's client certificate into their Windows
   certificate store. WebView2 picks it from there, not from the browser.

## Dev machine state

On the dev machine (2026-12-09) the host is registered for Chrome and Edge under HKCU, pointing
at `S:\DRM\agent\target\release\com.rudrm.agent.json`, with a `rudrm-agent-config.json` for
device-01 beside it. To undo, run `.\tests\manual\remove-dev-registry.ps1` (add `-WhatIf` to
see what it would remove; it also removes the test-automation switch), or by hand:

```powershell
Remove-Item HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.rudrm.agent
Remove-Item HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.rudrm.agent
```

## How it finds the server (2026-12-14)

One build works for any RUDRM server. The server's address is **not** in the extension: it comes
from browser policy (`storage.managed`, `managed_schema.json`, key `server`), which the installer
writes (`HKLM\SOFTWARE\Policies\{Google\Chrome,Microsoft\Edge}\3rdparty\extensions\<id>\policy`)
or IT sets. `content-bridge.js` runs on `https://*/viewer/*` but answers only when the page's origin
equals that address, and only `ping` and `open-viewer {contentId}`; the page talks to it with
`window.postMessage` (`server/app/utils/drm-extension.ts`). There is no `externally_connectable`
any more, and no user in the request: the agent opens the viewer as the registered user.

Development: Playwright can't set policy, so a gitignored `extension/test-server.json`
(`{"server": "https://localhost:8443"}`) stands in; `tests/manual/viewer-tier-e.mjs`
writes it. `build-package.ps1` makes the store zip and leaves it out, together with the `key`.
