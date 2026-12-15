# Publishing the RUDRM browser extension

The extension (`extension/`) is **one build for every customer**: it has no server address inside.
The address comes from browser policy (`storage.managed`, key `server`), which the installer or
IT sets. So it is published once, to two stores, and the installer needs only the two store IDs.

Submitting needs the owner's store accounts; this document is what to do and what to say. Nothing
here has been submitted.

## 1. Build the package

```
powershell -File extension\build-package.ps1
```

Writes `extension\out\rudrm-extension-<version>.zip`: the manifest **without** the development
`key`, and without `test-server.js`. It refuses a tree that carries either problem.

## 2. Accounts and review

| Store | Account | Cost |
|---|---|---|
| Chrome Web Store | Developer dashboard, one account | One-time registration fee (USD 5) |
| Microsoft Edge Add-ons | Partner Center | Free |

Upload the same zip to both. The stores assign **different IDs** (neither equals the development
ID). Reviews can take days; an extension that asks to run on every site (below) may take longer.

## 3. Listing text

- **Name**: RUDRM Tier E Helper
- **Summary**: Opens RUDRM protected content in the RUDRM agent's capture-protected window.
- **Description**: Your organisation's RUDRM server decides which pages this extension serves.
  When a RUDRM page asks, the extension starts the RUDRM agent installed on this PC. It does not
  read other pages, browsing history or personal data, and does nothing on any server your
  administrator has not configured.

## 4. Permission justification (for the review form)

- `nativeMessaging`: starts the locally installed RUDRM agent (`com.rudrm.agent`) to open the
  protected viewer.
- `storage`: reads the server address the administrator sets through browser policy
  (`storage.managed`); nothing is written.
- `offscreen`: used by the extension's own helper page.
- Content script on `https://*/viewer/*`: the RUDRM server's address differs per customer, so the
  script cannot name it in the manifest. It does nothing unless the page's origin equals the
  policy-configured server, and then relays two messages (`ping`, `open-viewer` with a content
  id). Chrome shows this as access to all websites; say so honestly in the listing.

## 5. Privacy statement

The extension collects no personal data, makes no network requests, and sends nothing to its
publisher. It exchanges two messages with a page on the administrator-configured RUDRM server and
with the RUDRM agent on the same PC.

## 6. After approval

Build the installer with the IDs:

```
deploy\msi\build-msi.ps1 -ChromeExtensionId <32 letters> -EdgeExtensionId <32 letters>
```

They go into the MSI's browser policy and into the native-messaging manifest's `allowed_origins`
(with the development ID kept for unpacked testing).

## 7. Allow-list sheet for an enterprise

What an administrator who controls extensions needs:

| Item | Value |
|---|---|
| Extension ID | Chrome: `<your Chrome ID>`; Edge: `<your Edge ID>` |
| Update URL | Chrome `https://clients2.google.com/service/update2/crx`; Edge `https://edge.microsoft.com/extensionwebstorebase/v1/crx` |
| Install | `ExtensionInstallForcelist` (or `ExtensionSettings` `force_installed`) |
| Permissions | `nativeMessaging`, `storage`, `offscreen`; content script on `https://*/viewer/*` |
| Managed setting | `3rdparty\extensions\<id>\policy` value `server` = `https://<your RUDRM server>` |
| Native host | `com.rudrm.agent`, installed by the RUDRM MSI (feature `TierE`) |
| Protocol | `rudrm://`, allowed from the server's origin by `AutoLaunchProtocolsFromOrigins` |

If your policy blocks all other extensions (`ExtensionSettings` `*`), add the ID above to the
allow-list, or Tier E from the browser falls back to the `rudrm://` link.
