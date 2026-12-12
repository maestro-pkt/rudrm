# rudrm-agent

`rudrm-agent` is the Rust endpoint agent for Tier E. It proves a device is enrolled (plan.md §6),
opens Tier E content in a window that screen capture can't see (threat model T-20), and serves
the Office add-ins over a named pipe (milestone 7).

It runs in the signed-in user's session as a plain CLI binary. The Windows service, TPM sealing
and TPM quote from plan.md are not built. See [What's not here](#whats-not-here).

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
  browser(["Chrome or Edge,<br/>through the extension"])
  signin(["Sign-in<br/>(MSI Run entry, --hide-console)"])

  attest["attest<br/>one attestation; prints the result,<br/>including attestationToken"]
  host["native-host<br/>native-messaging host"]
  viewer["viewer<br/>the Tier E protected viewer"]
  pipe["pipe-server<br/>the Office add-ins' named pipe"]
  pcall["pipe-call<br/>sends one JSON line to a running<br/>pipe-server, prints the reply"]

  you --> attest
  browser --> host
  host -- "open-viewer" --> viewer
  you --> viewer
  signin --> pipe
  you --> pipe
  you --> pcall
  pcall -. "named pipe" .-> pipe
```

Details: [Native host](#native-host), [Protected viewer](#protected-viewer), [Office pipe](#office-pipe).

### attest

```sh
cargo run --release -- attest \
  --device-id <devices.id from Postgres> \
  --device-key ../pki/out/pq/devices/device-01.key \
  --server https://localhost:8443 \
  --ca-bundle ../pki/out/classical/ca-bundle.pem
```

Use the **classical** CA bundle, not `pq/ca-bundle.pem`. The server's TLS certificate is always
the classical one, even though this call proves the PQ device identity.

The call gets a nonce from `POST /api/attest/nonce`, signs it with the device's ML-DSA-65 key and
posts the signature to `POST /api/attest`. The server returns a 5-minute attestation token. Tier
E licenses and leases need that token, from the same device (`server/server/utils/tier-e.ts`).

## Configuration

Every subcommand except `attest` reads its settings (`DeviceId`, `DeviceKey`, `Server`,
`CaBundle`) through `config::resolve` in `src/config.rs`:

1. A file named by `--config` or `RUDRM_AGENT_CONFIG`. If one is given, only that file is used.
2. Otherwise each setting comes from the first place that has it:
   `HKLM\Software\Policies\RUDRM\Agent` (policy, `deploy/policy`),
   then `HKLM\Software\RUDRM\Agent` (install defaults),
   then `rudrm-agent-config.json` next to the exe.

The JSON file uses camelCase keys:

```json
{"deviceId":"<uuid>","deviceKey":"C:/.../device-01.key","server":"https://localhost:8443","caBundle":"C:/.../classical/ca-bundle.pem"}
```

## Native host

Chrome and Edge launch a native host as `rudrm-agent.exe chrome-extension://<id>/
[--parent-window=N]`, with no subcommand and no custom flags. `chrome_launch_args` in
`src/main.rs` turns that into `native-host`, which then reads its settings as described in
[Configuration](#configuration).

Messages use Chrome's stdio framing: a 4-byte little-endian length, then JSON (`src/native_msg.rs`).
Rust's stdio does no CRLF translation on Windows, so the framing needs no binary-mode setup.

| Message `type` | Reply `type` | Notes |
|---|---|---|
| `open-viewer` `{contentId, user}` | `open-viewer-result` | Starts `rudrm-agent viewer --content <id> --user <email>`, detached from the browser. `contentId` must be a UUID and `user` must look like an email. This is the only message the extension sends |
| `attest` | `attest-result` | Same as the `attest` subcommand, with `attestationToken` |
| `protect-window`, `unprotect-window` `{bounds}` | `protect-window-result` | Finds a window by its screen bounds and sets capture exclusion. On a browser window this fails with `Access is denied` (T-20). Kept for P6-09 and P6-11. Nothing calls it in normal use |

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
it by subject. WebView2 reports the subject as the bare CN (`alice@rudrm.test`), not a full DN.

The page talks to the agent through `window.chrome.webview`, and the agent answers only the
server's origin:

- `host-info` returns `{host: "rudrm-agent", capture}`, where `capture` says whether exclusion is
  on.
- `attest` returns a fresh `attestationToken`. The page asks for one before its Tier E license
  and before every lease.

Two switches exist only for `tests/manual/viewer-tier-e.mjs`: `--debug-port <port>` (Playwright
drives the page over CDP) and `--no-protect` (skips capture exclusion, as a control). Both need a
debug build **and** `HKCU\Software\RUDRM\EnableTestAutomation` = 1. The release build refuses
them (P9-33).

## Office pipe

```sh
cargo run -- pipe-server --config <rudrm-agent-config.json> [--allow-any-client]
cargo run -- pipe-call '{"op":"pending","targetApp":"word"}'
```

`pipe-server` serves `\\.\pipe\rudrm-agent.<USERNAME>`, one JSON request per line. The protocol
is documented in `src/pipe.rs`. The ops are `hello`, `pending`, `redeem`, `open` and `close`.

- **Who may connect:** the pipe's DACL allows only the current user and SYSTEM, remote clients
  are rejected, and the client process must be `WINWORD.EXE` or `POWERPNT.EXE`.
  `--allow-any-client` lifts the last check for testing with `pipe-call`.
- **Who:** the pipe server acts for the person whose RUDRM certificate it finds in the Windows
  store (`CurrentUser\My`, issued by "RUDRM Classical Intermediate CA", in date, with a key;
  `src/user_cert.rs`) and presents it over mTLS on the clip routes. The key isn't exportable:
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
- **Device auth:** `redeem` and `open` also sign each clip request with the device key
  (`src/device_api.rs`, `src/clip.rs`). Each request signs `"{nonce}\n{purpose}"` with the device's ML-DSA key. The
  purpose names the action (`clip-redeem\n<grantId>`, `clip-lease\n<licenseId>\n<digest>`), so
  a captured signature can't be replayed as a different action. The server builds the same
  strings in `server/server/utils/device-auth.ts`. Change both together.
- **Keys:** `open` makes a fresh ML-KEM-768 keypair (`ml-kem` crate), decapsulates, derives the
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

## Findings to know before changing this code

- **OpenSSL's ML-DSA PKCS8 encoding doesn't parse in the `ml-dsa` crate.** OpenSSL
  (`pki/make-pki.sh`) writes the private key as the "both" CHOICE
  (`SEQUENCE { seed OCTET STRING(32), expandedKey OCTET STRING }`), and this version of
  `ml-dsa`'s `from_pkcs8_der` returns `KeyMalformed`. `src/device_key.rs` reads the two nested
  DER TLVs by hand, takes the 32-byte seed and calls `SigningKey::from_seed`. The derived public
  key matches the certificate byte for byte, and a signature made this way verifies in Node.
- **rustls can't present an ML-DSA client certificate.** `reqwest::Identity::from_pem` on the
  device key and certificate fails with "failed to parse private key as RSA, ECDSA, or EdDSA".
  So device authentication signs a nonce at the application layer instead of using mTLS. On the
  server that means the exact-path exemptions in `server/server/middleware/mtls.ts` (`/api/attest`,
  `/api/attest/nonce`) and the `certs.publicKeySpkiDer` column. The clip routes need the
  person's ECDSA cert over mTLS as well as the device signature (since 2026-12-10).

## What's not here

- **No TPM.** The device key is a plain PEM file. There is no TPM-sealed key and no TPM quote,
  so attestation proves possession of a key file, not of hardware. Real TPM support means the
  CNG Microsoft Platform Crypto Provider (`NCRYPT_PLATFORM_KEY`) or the TBS API, and the agent
  uses neither.
- **No Windows service.** There is no SCM registration or service lifecycle. Don't install the
  binary as a service without building that layer. It was left out on purpose because it is a
  persistent system change.
- **The attestation token is a bearer token.** Tier E licenses and leases need a token from the
  device recorded on the license (`licenses.attested_device_id`). The token isn't bound to the
  protected viewer's process. Whoever holds the device key file can mint one with `rudrm-agent
  attest` and use it from any client with the owner's certificate (T-01, T-15).
- **The protected viewer doesn't stop memory readers.** Anyone who can read the agent's or
  WebView2's process memory, or an admin who sets WebView2 policy, gets past it. Lease keys are
  unwrapped in the page's Worker inside WebView2, not in the agent's process.
- **The pipe client check slows an attacker down but doesn't stop one.** Same-user code can
  inject into Word, or create the predictable pipe name before the agent starts. The add-in
  doesn't verify the server process yet.
