# rudrm-agent

`rudrm-agent` is the Rust endpoint agent for Tier E. It proves a device is enrolled, opens Tier E
content in a window that screen capture can't see ([threat model](/security/threat-model) T-20), and
serves the Office add-ins over a named pipe. Install it with the [MSI](/install/windows-msi); this
page describes what it does and how to run it by hand.

The helpers run in the signed-in user's session. The device key belongs to a SYSTEM service,
`RudrmDevice` (the same executable), and lives in the TPM once the machine is enrolled. A TPM
quote and key attestation are optional server checks. See [What's not here](#whats-not-here).

## At a glance

| Part                             | Runs as              | Started by              | Does                                              |
| -------------------------------- | -------------------- | ----------------------- | ------------------------------------------------- |
| `device-service` (`RudrmDevice`) | SYSTEM service       | The MSI, at boot        | Holds the device key, signs, enrolls the PC       |
| `viewer`                         | The signed-in person | The browser extension   | Shows Tier E content in a capture-excluded window |
| `pipe-server`                    | The signed-in person | Sign-in (MSI Run entry) | Serves Word, PowerPoint and Outlook               |
| `native-host`                    | The signed-in person | Chrome or Edge          | Relays the extension's `open-viewer` request      |
| `attest`                         | You                  | A shell                 | One attestation, for testing                      |

An installed PC needs no commands: the MSI sets all of this up. The sections below are for
checking a PC, running the agent by hand, or changing it. Skip to [Configuration](#configuration) or
[Device key and service](#device-key-and-service) if you are an administrator; the rest is mostly for developers.

## Build and test

You need a Rust toolchain and the MSVC linker (rustup, plus the C++ workload of VS Build Tools).
The protected viewer also needs the WebView2 runtime at run time.

```sh
cargo build --release
cargo test
```

`cargo test` includes a real `SetWindowDisplayAffinity` round-trip against a window the test
creates, so a window appears briefly.

The agent uses rustls with the **aws-lc-rs** provider, not ring. The server accepts only the
hybrid `X25519MLKEM768` key exchange, and ring has no ML-KEM. `attest::install_tls_provider()`
runs before any HTTP client is built.

## Subcommands

Who starts each subcommand, and what it does:

```mermaid
flowchart LR
  you(["You, from a shell"])
  admin(["Administrator,<br/>elevated"])
  scm(["Service manager"])
  browser(["Chrome or Edge,<br/>through the extension"])
  signin(["Sign-in<br/>(MSI Run entry, --hide-console)"])

  attest["attest<br/>one attestation; prints the result,<br/>including attestationToken"]
  host["native-host<br/>native-messaging host"]
  viewer["viewer<br/>the Tier E protected viewer"]
  pipe["pipe-server<br/>the Office add-ins' named pipe"]
  pcall["pipe-call<br/>sends one JSON line to a running<br/>pipe-server, prints the reply"]
  user["user<br/>sets the registered user for the pipe/viewer"]
  openlink["open-link<br/>rudrm:// deep link from a browser"]
  service["device-service<br/>RudrmDevice, SYSTEM:<br/>the only holder of the key;<br/>makes its TPM keys and enrolls itself"]

  you --> attest
  browser --> host
  host -- "open-viewer" --> viewer
  you --> viewer
  signin --> pipe
  you --> pipe
  you --> pcall
  pcall -. "named pipe" .-> pipe
  you --> user
  browser -. "rudrm:// link" .-> openlink
  openlink --> viewer
  admin -. "approves enrollment" .-> service
  scm --> service
  viewer -. "sign (\\.\pipe\rudrm-device)" .-> service
  pipe -. "sign" .-> service
```

Details: [Device key and service](#device-key-and-service), [Native host](#native-host), [Protected viewer](#protected-viewer), [Office pipe](#office-pipe).

### attest

```sh
cargo run --release -- attest \
  --device-id <devices.id from Postgres> \
  --device-key ../pki/out/pq/devices/device-01.key \
  --server https://localhost \
  --ca-bundle ../pki/out/web/ca-bundle.pem
```

Use the **browser-facing** CA bundle (`web/ca-bundle.pem`, or `trust-sync`'s), not `pq/ca-bundle.pem`. The server's TLS certificate is always
the classical one, even though this call proves the PQ device identity.

The flags are for a development key file. Without `--device-id`/`--device-key` the settings say
which key; on an enrolled machine the device service refuses `attest` (P9-67), since a token is
only for the viewer to use.

The call gets a nonce from `POST /api/attest/nonce`, signs it with the device's ML-DSA-87 key and
posts the signature to `POST /api/attest`. The server returns a 5-minute attestation token. Tier
E licenses and leases need that token, from the same device (`server/server/utils/tier-e.ts`).

## Configuration

Every subcommand reads its settings (`DeviceId`, `DeviceKey`, `Server`, `CaBundle`) through
`config::resolve` in `src/config.rs`. For `attest` and `native-host`, a flag on the command line wins.

1. A file named by `--config` or `RUDRM_AGENT_CONFIG`. If one is given, only that file is used.
2. Otherwise each setting comes from the first place that has it:
   `HKLM\Software\Policies\RUDRM\Agent` (policy, `deploy/policy`),
   then `HKLM\Software\RUDRM\Agent` (install defaults),
   then `rudrm-agent-config.json` next to the exe.

The JSON file uses camelCase keys:

```json
{
  "deviceId": "<uuid>",
  "deviceKey": "C:/.../device-01.key",
  "server": "https://localhost",
  "caBundle": "C:/.../web/ca-bundle.pem"
}
```

With no `DeviceKey` the helpers sign through the device service. They do that only with the
machine's own settings (policy or install defaults): not with `--config`,
`RUDRM_AGENT_CONFIG` or command-line values, so a user can't point the service's signature at
another server.

## Device key and service

A TPM can't hold an ML-DSA key, so an enrolled machine has three things, all made by the device
service itself the first time it starts (`enroll.rs`), after which it asks the server to enroll
them (`enroll_client.rs`, [Enroll a device](/configure/devices)):

- `RUDRM-Device-Sign`, an ECDSA P-256 key in the TPM. It signs beside ML-DSA.
- `RUDRM-Device-Seal`, an RSA-2048 key in the TPM. It only seals the next item.
- `C:\ProgramData\RUDRM\device\seed.sealed`, the ML-DSA-87 seed, readable by SYSTEM and
  administrators only.

`device-service` (the MSI installs it as `RudrmDevice`, LocalSystem) unseals the seed at start
and serves `\\.\pipe\rudrm-device`: `hello`, and `sign {nonce, purpose}`. It signs only for
the installed `rudrm-agent.exe` running as `viewer` or `pipe-server`, and only the purposes that
role uses, one exact set of lines each. The helpers only talk to a pipe owned by SYSTEM or
Administrators. If the service isn't running they say "rudrm-agent device service isn't running".
`pipe-server` keeps running, reports it as `deviceError` in `hello` and uses the service once it
is there (`DeferredSigner`); the others exit. The service sets its own Windows restart actions,
and survives clients that hang up mid-connect. An enrolled machine never falls back to a key file. To run it from a
terminal: `device-service --console --config <json>`, elevated.

## Enrolling itself

`device-service` runs `enroll_client::run_loop` on a machine with settings from policy or the
registry (and no `DeviceKey`): it asks for enrollment at once, then every 5 minutes while
waiting, hourly if rejected, and daily to see whether a re-verification is due (every 30 days).
With `MachineCertIssuer` set it also shows the newest valid certificate from that CA in
`LocalMachine\My` (`machine_cert.rs`), so the server can admit the machine with no approval. The
state is `C:\ProgramData\RUDRM\enrollment.json` and the tray's "Device:" line. The pipe answers
"This PC hasn't been approved to open protected items yet…" (with the recorded
status) until the server's reply arrives, then signs without a restart. There is no
`enroll` command any more.

## Native host

Chrome and Edge launch a native host as `rudrm-agent.exe chrome-extension://<id>/
[--parent-window=N]`, with no subcommand and no custom flags. `chrome_launch_args` in
`src/main.rs` turns that into `native-host`, which then reads its settings as described in
[Configuration](#configuration).

Messages use Chrome's stdio framing: a 4-byte little-endian length, then JSON (`src/native_msg.rs`).
Rust's stdio does no CRLF translation on Windows, so the framing needs no binary-mode setup.

| Message `type`                                  | Reply `type`            | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `device-status`                                 | `device-status-result`  | Reports whether a device is enrolled/active (used by the viewer page's device check)                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `open-viewer` `{contentId}`                     | `open-viewer-result`    | Starts `rudrm-agent viewer --content <id> --show-errors`, detached from the browser, as the registered user; `--show-errors` puts a startup failure in a message box. `contentId` must be a UUID. (An optional `user` field is still accepted for back-compat.) This is the only viewer-opening message the extension sends. Refused, with the reason, when this PC can't sign as a device (not approved, or the device service isn't there), so the item shows as Tier D in the browser; `rudrm://` links are refused the same way, in a message box |
| `attest`                                        | `attest-result`         | Same as the `attest` subcommand, with `attestationToken`. Refused by the device service on an installed machine                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `protect-window`, `unprotect-window` `{bounds}` | `protect-window-result` | Finds a window by its screen bounds and sets capture exclusion. On a browser window this fails with `Access is denied` (T-20). Kept for P6-09 and P6-11. Nothing calls it in normal use                                                                                                                                                                                                                                                                                                                                                               |

The extension never passes an attestation token to a browser page. A token in a tab would give
that tab Tier E without capture protection.

## Protected viewer

```sh
rudrm-agent viewer --content <content id> [--user <email>] [--config <json>]
```

Windows lets a process exclude only its **own** windows from screen capture. So Tier E content is
shown only in this window, never in a browser tab. `src/viewer.rs`:

- Creates the agent's own window, sets `WDA_EXCLUDEFROMCAPTURE` and reads it back before
  anything loads. If the setting doesn't stick, nothing loads.
- Hosts `<server>/viewer/<id>` in WebView2 (`webview2-com`, loader linked statically).
- Uses an InPrivate profile in `%LOCALAPPDATA%\RUDRM\viewer\<pid>`, deleted on close.
- Turns off DevTools, the context menu and browser shortcuts, and refuses downloads and new
  windows.
- Pins navigation to `<server>/viewer/`.
- Drops `WEBVIEW2_*` environment overrides.

WebView2 takes the client certificate from the user's Windows certificate store. `--user` picks
it by subject, and takes the newest if there are several. WebView2 reports the subject as the bare CN (`alice@rudrm.test`), not a full DN.

The page talks to the agent through `window.chrome.webview`, and the agent answers only the
server's origin:

- `host-info` returns `{host: "rudrm-agent", capture}`, where `capture` says whether exclusion is
  on.
- `attest` returns a fresh `attestationToken`. The page needs it for its Tier E license; leases
  are authorized by the device's signature instead.
- `tier-e-lease-key {licenseId, segmentIds, previousLeaseId?}` returns `{clientKemPub,
  deviceProof}`: a new ML-KEM-1024 public key, and the device's signature over the lease request
  with that key.
- `tier-e-unwrap {leaseId, kemCiphertext, segments}` unwraps the server's segment keys and keeps
  them.
- `decrypt {segmentId, blob}` returns `{plaintext}`, both base64.
- `wipe` drops every key.
- `open-in-browser` asks the OS to open the item's viewer URL in the default browser (a fallback for when the protected viewer cannot run).

The ML-KEM key and the segment keys never reach the page (`server/app/utils/key-holder.ts`).

The viewer restricts its own process and threads (`src/harden.rs`), so another program of the
same user can't read its memory or add threads to it, and it refuses to start when a WebView2
policy in the registry names it (P9-89). A side effect: `Stop-Process` and `taskkill` are refused
to the same user unless elevated. Close the window instead.

Two switches exist only for `tests/manual/viewer-tier-e.mjs`: `--debug-port <port>` (Playwright
drives the page over CDP) and `--no-protect` (skips capture exclusion, as a control). Both need a
debug build **and** `HKCU\Software\RUDRM\EnableTestAutomation` = 1. The release build refuses
them (P9-33).

What it doesn't stop: the signed-in user's own root certificate and proxy. WebView2 trusts
both, so they can tamper with the page and drive the bridge above (threat model T-20; by
analysis, not tried).

## Office pipe

```sh
cargo run -- pipe-server --config <rudrm-agent-config.json> [--allow-any-client]
cargo run -- pipe-call '{"op":"pending","targetApp":"word"}'
# an email's reference (Outlook)
cargo run -- pipe-call '{"op":"read","ref":"<contentId>:whole"}'
```

`pipe-server` serves `\\.\pipe\rudrm-agent.<USERNAME>`, one JSON request per line. The protocol
is documented in `src/pipe.rs`. The ops are `hello`, `pending`, `redeem`, `open`, `read` (the
Outlook reader's redeem+lease in one call), `submit` (Word's **Send to RUDRM**: the agent builds
`POST /api/content` itself, held and with no recipients, `src/submit.rs`) and `close`.

- **Who may connect:** the pipe's DACL allows only the current user and SYSTEM, remote clients
  are rejected, and the client process must be Word, PowerPoint or Outlook signed by Microsoft
  installed under Program Files (`src/authenticode.rs`). The signature's certificates are
  checked for revocation, so the check fails when Windows has no revocation data and no network. `--allow-any-client` lifts the last check for
  testing with `pipe-call`; such a pipe server can't use the device service, so it needs a
  `DeviceKey` file.
- **Who is serving:** the add-ins check in turn that the pipe is served by the installed
  `rudrm-agent.exe` (`office-addin/Rudrm.Office.Core/AgentServer.cs`).
- The pipe server restricts its own process and threads, like the viewer.
- **Who:** the pipe server acts for the person whose RUDRM certificate it finds in the Windows
  store (`CurrentUser\My`, issued by a user CA of the configured CA bundle, in date, with a key;
  `src/user_cert.rs`) and presents it over mTLS on the clip routes. The bundle may hold several
  CAs and roots, as it does during a change of CA; the Services CA is never accepted for a person.
  A person with several certificates gets the newest one the server signs them in with, so a
  replacement is used as soon as it has been uploaded on **My certificate**. The key isn't exportable:
  `rustls-cng` has CNG sign the handshake. Which one: `--user <email>` or `RUDRM_AGENT_USER`
  (pinned for the run), else the **registered user** (`HKCU\Software\RUDRM\Agent\User`,
  `src/user_setting.rs`; `rudrm-agent user list|show|set <email>|clear`), else the only one. With
  several and no choice it won't guess. The server re-reads the choice every 2 s and switches
  in-process, the pipe staying up; clips leased for the previous person stop renewing and revert.
  `hello` reports `user` (or `userError`).
- **Tray icon** (`pipe-server --tray`, `src/tray.rs`; the MSI's sign-in entry uses it): a shield
  by the clock. Its menu shows who the agent acts for and the server, lists the RUDRM
  certificates (current one checked; choosing one sets the registered user) and has Quit.
- **Snippets:** a clip lease may carry `trim` (offsets from the grant); `open` cuts the first and
  last paragraph to them after decrypting (`clip.rs` `apply_trim`).
- **Device auth:** `redeem` and `open` also sign each clip request with the device key, through
  the device service (`src/device_api.rs`, `src/clip.rs`). Each request signs `"{nonce}\n{purpose}"` with the device's ML-DSA key (and its TPM key). The
  purpose names the action (`clip-redeem\n<grantId>`, `clip-lease\n<licenseId>\n<digest>`), so
  a captured signature can't be replayed as a different action. The server builds the same
  strings in `server/server/utils/device-auth.ts`. Change both together.
- **Keys:** `open` makes a fresh ML-KEM-1024 keypair (`ml-kem` crate), decapsulates, derives the
  wrap key with HKDF-SHA-384, unwraps the DEKs and decrypts the segments. It drops every key
  before returning plaintext. The only state it keeps is licenseId to last leaseId, for renewal
  chaining.
- A second `pipe-server` exits with "already running, or squatted?" instead of running
  alongside the first.

Verified live with `pipe-call` and `office-addin/Rudrm.Office.Smoke` (pending, redeem, open,
open again), including a refused revoked license and a refused non-Office client. Rust ML-KEM
interoperated with Node's OpenSSL ML-KEM on the first run.

## Capture exclusion

`src/capture.rs` wraps `SetWindowDisplayAffinity` and `GetWindowDisplayAffinity`. The protected
viewer calls it on its own window. The Word and PowerPoint add-ins don't use the agent for this:
they run inside `WINWORD.EXE` and `POWERPNT.EXE` and call it themselves
(`office-addin/Rudrm.Office.Core/CaptureExclusion.cs`).

The rule that shaped the design: **`SetWindowDisplayAffinity` succeeds only on windows owned by
the calling process.** Being the same user in the same session isn't enough. Calling it on
another process's console window returned `ERROR_ACCESS_DENIED`, and calling it on a real Edge
window returned `Access is denied. (0x80070005)` (2026-12-09, P6-11). That is why the agent shows
Tier E content in its own window instead of protecting the browser's.

## What's not here

- **TPM attestation is a server setting, `require` by default** (`DEVICE_ATTESTATION`,
  [Enroll a device](/configure/devices)). The service makes an attestation key, answers the
  server's challenge at enrollment (`attestation.rs`), adds a quote of the boot PCRs to every
  signature and posts the boot log when those PCRs change. It does not attest the ML-DSA key: no
  TPM holds one.
- **Plaintext lives in WebView2's renderer processes**, which aren't restricted: they are another
  product's sandbox. Keys are in the agent; the content on screen isn't.
- **Administrators and the kernel can read anything.** The DACLs and the service keep out
  programs running as the signed-in user, and not all of those: one that starts the agent
  suspended, or uses a window hook, gets in. Whether Task Manager can still end a restricted
  process wasn't checked.
- **Code running as the same user can inject into Word** (a macro, a DLL) and use the Office
  pipe as Word, or start the installed agent and drive it.
- **rudrm-agent and the MSI aren't Authenticode-signed.** The add-in checks the install path
  instead.
- **Software device keys still work** only if the server sets `DEVICE_REQUIRE_TPM=0`.

## Notes for contributors: findings to know before changing this code

- **OpenSSL's ML-DSA PKCS8 encoding doesn't parse in the `ml-dsa` crate.** OpenSSL
  (`pki/make-pki.sh`) writes the private key as the "both" CHOICE
  (`SEQUENCE { seed OCTET STRING(32), expandedKey OCTET STRING }`), and this version of
  `ml-dsa`'s `from_pkcs8_der` returns `KeyMalformed`. `src/device_key.rs` reads the two nested
  DER TLVs by hand, takes the 32-byte seed and calls `SigningKey::from_seed`. The derived public
  key matches the certificate byte for byte, and a signature made this way verifies in Node.
- **rustls can't present an ML-DSA client certificate.** `reqwest::Identity::from_pem` on the
  device key and certificate fails with "failed to parse private key as RSA, ECDSA, or EdDSA".
  So device authentication signs a nonce at the application layer instead of using mTLS. On the
  server that means the exact-path exemptions in `server/server/middleware/mtls.ts`
  (`DEVICE_SIGNED_PATHS`: the attest and enroll routes) and the device's stored public key. The clip routes need the
  person's ECDSA cert over mTLS as well as the device signature (since 2026-12-10).
