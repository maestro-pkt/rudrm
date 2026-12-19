# Threat model

Milestone 9 review, started 2026-12-08. It covers the system as built (milestones 1 to 8), not
as planned: where plan.md promises something the code doesn't do yet, that's a finding.
The endpoint agent was hardened on 2026-12-13 ([agent hardening plan](/history/agent-hardening)); T-01, T-15, T-20
and T-23 say what that closed and what it didn't.
Findings are fixed in code with a regression test (`tests/api/p9-hardening.test.ts`, named after
the finding ID), or stay open here with the reason.

## What's protected, and from whom

**Assets**, most valuable first:

1. Content plaintext: text paragraphs, document blocks, image tiles.
2. Segment keys (DEKs) and the KEK that wraps them at rest.
3. The license-signing key (ML-DSA-65). Whoever holds it can mint licenses and clip grants.
4. Device keys (ML-DSA-65), which stand for a managed Windows machine (Tier E).
5. The audit log's integrity.
6. Who can see what: addressing, shares, policy.

**Actors:**

| Actor | Has | Wants |
|---|---|---|
| Recipient (bob) | An enrolled cert; legitimate access to some items, at some tiers | More than they were given: other tiers, longer, wider ranges, a copy that outlives revocation |
| Unaddressed insider (carol) | An enrolled cert, no access to the item | Any access |
| Revoked user (mallory) | A cert on the CRL | Anything |
| Network attacker | Path between client and server, now or recorded for later ("harvest now, decrypt later") | Plaintext or keys |
| Unauthenticated caller | Reachability of the server | Resource exhaustion, enumeration |
| Malicious server operator | The host | Out of scope: the server holds the KEK and sees plaintext at upload |

**Out of scope by design** (see "Honest limits" below): a phone camera pointed at the screen,
kernel-level capture tools on Tier E, anything on Tier D that a screenshot can take, and a
compromised server.

## Trust boundaries

1. **Browser ↔ server.** mTLS with an ECDSA P-384 client cert over `X25519MLKEM768`. Every
   request goes through `middleware/mtls.ts`, except the public landing paths and the
   device-attestation routes.
2. **rudrm-agent ↔ server.** The device proves itself by signing a single-use nonce plus a
   purpose string with its ML-DSA key, and on an enrolled machine with a TPM ECDSA key too
   (`utils/device-auth.ts`), because rustls can't present an ML-DSA client cert. Attestation is
   plain HTTPS. The Office clip routes also need the
   *person*: since 2026-12-10 the agent presents their ECDSA client cert from the Windows store
   over mTLS (its key stays in CNG), so a clip needs an enrolled person *and* an enrolled
   machine, and its license is bound to both. Anyone signed in to Windows with a RUDRM cert
   on an enrolled machine can clip as that cert's person.
3. **Office add-in ↔ rudrm-agent.** A per-user named pipe: owner-only DACL, remote clients refused,
   the client must be Word or PowerPoint as Microsoft signed it, and the add-in talks only to the
   installed `rudrm-agent.exe` (T-23).
4. **rudrm-agent helpers ↔ device service.** The device key belongs to the SYSTEM service
   `RudrmDevice`. It signs for the installed `rudrm-agent.exe` running as `viewer` or
   `pipe-server`, and only the purposes that role uses; it never hands the key out.
5. **Server ↔ Postgres / RustFS.** Inside the compose network. RustFS holds only ciphertext.
6. **Page ↔ decrypt Worker.** Keys and plaintext stay in the Worker (for Tier E, in the agent);
   the page gets scrambled-font text and tile bitmaps.

## Findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| T-01 | High | **Tier E is self-declared.** `POST /api/license` accepts `tier: "E"` from any browser whose user is allowed E. There's no link between a device attestation and a browser session. So an E-only item opens in a plain browser, with E's rights and E's longer key lifetime (Tier D is capped at 5 minutes). plan.md §6: "A Tier D user cannot fake Tier E without an enrolled device key." | **Fixed**: `/api/attest` returns a 5-minute ML-DSA-signed attestation token naming the device and its owner. A Tier E license needs one for a device the caller owns, and is recorded against that device; (`utils/tier-e.ts`). The token is a bearer token for its owner: it doesn't prove the browser runs on that device. **Since 2026-12-13** every browser Tier E lease needs the licensed device's signature over the lease's own ML-KEM key, which only rudrm-agent holds: a token alone gets 403, a proof for another key 401 (P9-80 to P9-85) |
| T-02 | High | **The View right wasn't enforced.** A tier with View off still got licenses and every key. | **Fixed**: license, lease and clip redeem all check it; turning View off stops the next lease |
| T-03 | Medium | **No request size limit.** h3 buffers a whole body before the route runs; a 200 MB POST to any route took the server to about 1 GB of memory. | **Fixed**: `middleware/body-limit.ts`. 1 MB by default, 48 MB for `POST /api/content`; bodies without a Content-Length are refused (411) |
| T-04 | Medium | **Unbounded nonces.** `POST /api/attest/nonce` needs no credentials, and nonces were kept in memory without a cap. | **Fixed**: at most 8 outstanding per device (the oldest is dropped), 10,000 in total (then 429) |
| T-05 | Medium | **A disabled person's device kept working.** Device-signed routes checked the device, not its owner, so a clip grant issued before the owner was disabled could still be redeemed for a new license. | **Changed 2026-12-14**: devices have no owner (design: any enrolled person may use any enrolled device); `authenticateDevice` requires an active device, and retiring a device revokes its licenses. Removing a person no longer revokes devices |
| T-06 | Low | **Unreachable people could be sent content.** The directory listed mallory, whose only cert is on the CRL. `POST /api/content` checked neither status nor "can receive" (edits and shares did). | **Fixed**: one rule (`utils/recipients.ts`): active, can receive, and holds a usable cert. Directory, creation, edits and shares all use it |
| T-07 | High | **Revocation and expiry don't reach an open browser view.** The viewer never renews its lease, never subscribes to `/api/events`, and never clears the page when the lease ends. Revoking stops the *next* fetch, but what's on screen stays. plan.md §3: "clients wipe right away". | **Fixed** (2026-12-08): the viewer subscribes to `/api/events` before its first lease and renews at 80% of the lease's life. A pushed revoke, a refused renewal (401/403) or the lease running out blanks the page, has the decrypt Worker clear its keys and plaintext, and terminates it; nothing re-renders afterwards. A network error during renewal retries until the lease expires. Checked in Chrome by `tests/manual/viewer-lifecycle.mjs` (P9-20 to P9-24). Limit: anything already captured from the screen before the wipe stays captured |
| T-08 | Medium | **Cert revocation is CRL-only, loaded once at boot.** The OCSP responders run but nothing queries them. A newly revoked cert keeps working until the CRL is reissued and the server restarts. Disabling the *user* (admin) is immediate and is the workaround. | **Fixed** (2026-12-09): the server rereads a CRL file whenever it changes (mtime or size, checked at most every 2 s, `utils/crl.ts`; a failed reread keeps the last good list). A certificate revoked with `user-pki.ps1 remove` is refused within seconds, without a restart (`p9-revocation.test.ts`, P9-40). Still no per-request OCSP query: revocation depends on someone reissuing the CRL |
| T-09 | Low | **Missing response hardening headers.** | **Fixed**: HSTS, `nosniff`, `Referrer-Policy: no-referrer`, a Permissions-Policy that denies display capture, COOP and CORP `same-origin` (`middleware/security-headers.ts`). The CSP already had `frame-ancestors 'none'` |
| T-10 | Medium | **Classical TLS fallback.** `server.mjs` offers `X25519MLKEM768:X25519`, so a client without ML-KEM negotiates plain X25519, and that traffic isn't protected against harvest-now-decrypt-later. Chrome and Edge both send the hybrid group, so they get it. | **Fixed**: the server offers `X25519MLKEM768` only (`TLS_ALLOW_CLASSICAL_KEX=1` re-allows X25519 for debugging). rudrm-agent moved from rustls's ring provider (no ML-KEM) to aws-lc-rs, and was re-verified: attestation and the whole Office clip path |
| T-11 | Medium | **The KEK is a plaintext file** (`server/.kms/kek.bin`, mode 0600). That's the dev KMS plan.md asked for; `wrapKey`/`unwrapKey` are the seam for an HSM. The license-signing key was a PEM file in the server's memory too. | **Mitigated when configured** (2026-12-12): `KMS_PROVIDER=kmip` keeps both keys in a KMIP server, non-exportable (`utils/kms.ts`, `license-signer.ts`, `kmip.ts`; Eviden KMS in compose profile `kms`, reached over mTLS as `rudrm-server`), and `KMS_PROVIDER=openbao` does the same in OpenBao Transit (`openbao.ts`, profile `openbao`; certificate login to a role whose policy allows only encrypt, decrypt and sign). The server sends DEKs to wrap and bytes to sign, and checks every returned signature against `LICENSE_SIGNING_CERT`. P9-58 to P9-62. The default is still the file KEK, and the dev KMS keeps its objects in SQLite without a KEK of its own, so it's only as strong as its host until an HSM sits behind it (deploy/README.md "Key backends"). **Open** for `file` |
| T-12 | Medium | **Single-process state.** The revocation pub/sub and attestation nonces live in memory. With more than one server process, a revoke push misses viewers connected to another process, and a nonce only works on the process that issued it. | **Open**: deployment constraint (one process), or a shared broker |
| T-13 | Low | **Audit isn't in the same transaction as the change it records.** A crash between the two leaves an unaudited change. Appends themselves are now serialized (milestone 8 found a fork from concurrent appends). | **Fixed** (2026-12-09): `appendAudit` takes the caller's transaction, and all 14 audited changes write their row inside it, so the change and its entry commit or roll back together (P9-42 forces the audit insert to fail and checks the change is gone). Revocations a policy edit or a removal causes commit afterwards, each with its own entry; the SSE push goes out only after its commit. Content upload stores ciphertext first, so a failed commit can leave unreferenced ciphertext in the object store |
| T-14 | Medium | **Attribution gaps.** Images get a visible per-viewer watermark burned in by the server. Since 2026-12-09 text gets a visible one too, drawn by the viewer: the viewer's 7-digit user number down both sides and in Morse under every line (`app/utils/text-watermark.ts`). The text mark is drawn client-side, so on Tier D anyone with DevTools can remove it before a screenshot; a photo of an unaltered screen does name the viewer. The invisible forensic watermark plan.md describes doesn't exist. | **Open** (partly addressed) |
| T-15 | Medium | **The device key is a PEM file.** No TPM sealing, no TPM quote, no Windows service. Copying the file copies the device. | **Partly fixed** (2026-12-13): `rudrm-agent enroll` makes the machine's key in its TPM (a non-exportable ECDSA P-256 signing key, and a non-exportable RSA key that seals the ML-DSA seed, since no TPM holds ML-DSA), the SYSTEM service `RudrmDevice` is the only holder, and the server requires both signatures from an enrolled device (`DEVICE_REQUIRE_TPM=1` refuses devices without one). Checked on the test VM (P9-65 to P9-79). **Still open**: no key attestation (EK certificate chain), so enrolment trusts the administrator that the keys really are in a TPM; no PCR quote; the unsealed ML-DSA seed is in the service's memory; software key files still work while `DEVICE_REQUIRE_TPM` is unset |
| T-16 | Low | **No rate limiting** on license, lease, share or clip routes. Each needs an enrolled cert, which limits who can try. | **Fixed** (2026-12-09): `middleware/rate-limit.ts`, a token bucket per client certificate (per address on the device-signed routes) and route group (license, lease, share, clip, attest, revoke): 60 at once, 120 a minute by default (`RATE_LIMIT_BURST`, `RATE_LIMIT_PER_MIN`; burst 0 turns it off). Over it: 429 with Retry-After (P9-41). In memory, per process (T-12) |
| T-17 | Info | **The MV3 extension has never run in a browser**, so the Tier E browser path is untested end to end. Writing the MSI exposed one consequence: Chrome launches a native host as `rudrm-agent.exe chrome-extension://<id>/`, but the agent only accepted `native-host <origin>`, so every real launch would have failed. Fixed, and tested by launching the exe exactly that way. The extension also had no fixed ID; it has one now (a `key` in its manifest) | **Fixed** (2026-12-09): run in Edge with the real agent as its native host (`tests/manual/viewer-tier-e.mjs`, P9-25 to P9-31): the extension loads with its fixed ID, launches rudrm-agent and relays attestation. Branded Chrome 137+ ignores `--load-extension`, so Chrome isn't scripted; the extension and the host registration are the same |
| T-19 | Low | **Tier E in the browser now depends on the extension.** The viewer page doesn't yet ask the extension for a token, so E-only items show "needs a managed device" in every browser. That's correct as a refusal, but there's no working Tier E browser path until the extension is verified (T-17) and the viewer requests and sends the token | **Fixed** (2026-12-09): the viewer pings the extension; when the item allows E and the agent attests, it requests a Tier E license with the token and sends a fresh token with every lease. A device the server refuses ends the view at the next renewal; without the extension an E-only item gets "needs a managed device" with the reason, and an E-or-D item opens as D. Checked by `viewer-tier-e.mjs` |
| T-20 | High | **Tier E can't block screen capture of the browser.** Found running T-19 for real: the extension asks rudrm-agent to exclude the viewer's window, and `SetWindowDisplayAffinity` fails with access denied, because Windows applies it only to the calling process's own windows and the browser window belongs to the browser. So a Tier E view in Chrome or Edge gets attestation, device-bound licenses and Tier D's deterrents, but not the OS-level capture blocking plan.md promises. The viewer says so ("capture not blocked") instead of hiding it. Office isn't affected: the add-ins set it on their own windows. Ways out: a Tier E viewer window owned by rudrm-agent itself (for example WebView2, which also puts the lease keys in the agent, as plan.md wants), or browser-vendor capture protection, which plan.md rules out (no Purview). Injecting code into the browser process isn't one | **Fixed** (2026-12-09): Tier E content is shown only in rudrm-agent's **protected viewer** (`agent/src/viewer.rs`): the agent's own window, excluded from capture before anything loads (read back; if it doesn't stick, nothing loads), hosting the viewer page in WebView2 (InPrivate, DevTools, context menu and browser shortcuts off, navigation pinned to the item, new windows and downloads refused, `WEBVIEW2_*` overrides dropped). The page gets its token from the agent over WebView2's bridge, which answers only the server's origin. The extension no longer relays tokens or window requests: it can only ask the agent to open the protected viewer, so a browser tab gets Tier D at most. Checked by `viewer-tier-e.mjs` (P9-25 to P9-33): a screen capture of the window shows only what's behind it, and the same window without exclusion shows the page. **Since 2026-12-13** the lease keys are unwrapped in the agent's process, not in the page (P9-86 to P9-88), the agent's process and threads refuse the same user's memory access, and the viewer won't start under a WebView2 policy aimed at it (P9-89). Limits: an administrator or the kernel can read anything; the decrypted content is in WebView2's renderer processes, which aren't restricted; a camera still works. **And the signed-in user needs no administrator rights to get round it** (by analysis, not tried): the viewer's WebView2 trusts the user's own certificate store and uses their proxy settings, so someone who adds their own root certificate and proxy there can put script into the server's page, drive the agent's bridge and read Tier E plaintext. Tier E holds against capture tools and other people's web pages, not against a determined recipient on their own machine. Ways to close it: run WebView2 without the proxy, or have the viewer accept only the server certificate the machine's CA bundle signed; neither is built |
| T-18 | Low | **Office gaps** listed in `office-addin/README.md`: AutoRecover snapshots, drag-out and undo history may hold plaintext. | **Open** |
| T-21 | High | **Cross-site request forgery.** The client certificate is an ambient credential: the browser presents it to the RUDRM origin by itself, like a cookie, and silently once `AutoSelectCertificateForUrls` is set (`deploy/policy`). No route checked where a request came from. An ordinary HTML form on any other site, a "simple" request with no CORS preflight, is form-encoded, and h3's `readBody` turns that into an object. So a page bob visited made his browser `POST /api/share` and share a whole Tier E item with carol (HTTP 200, confirmed in Edge on 2026-12-12, `tests/manual/csrf-browser.mjs`). The same works on any state-changing route whose fields are flat: clip grants, extension requests, revocations, and an admin's Add person. A `text/plain` body wasn't parsed as JSON, so that variant failed, by luck rather than design. Found comparing the design with repass, which checks Fetch Metadata | **Fixed** (2026-12-12): `server/middleware/cross-site.ts` refuses every state-changing `/api` request whose `Sec-Fetch-Site` isn't `same-origin` (or `none`), whose `Origin` isn't this server's own (including `null`), or whose body isn't `application/json` (415). Forms can't send JSON without a preflight, and the server answers none. rudrm-agent and scripts send neither header and always JSON; the protected viewer is same-origin. Refusals are counted (`rudrm_cross_site_blocked_total`) and raise the "cross-site attempts" monitor in OpenSearch. Tested by `p9-cross-site.test.ts` (P9-50) and `csrf-browser.mjs` (P9-51) |
| T-23 | Medium | **Fleet enrolment is unauthenticated by design.** `POST /api/enrol` and `/api/enrol/nonce` work without any credential, because a new machine has none. A request proves possession of the keys it submits, nothing more. It can fill the approval queue (1000 slots, 30 days) and can name itself anything. | **Mitigated**: rate limit group `enrol`, own nonce cap (2000) apart from attestation, per-key single-use nonces, a 48-bit approval code with the full fingerprint beside it, duplicate-name flags and bulk reject in the console. **Open**: no per-address cap on the queue, and an administrator can still approve a lookalike. |
| T-24 | Medium | **A company certificate is accepted as proof of "one of our PCs".** Any local administrator can use the machine's certificate and key to enrol a software key and copy it elsewhere; a user with a stolen PC certificate can do the same. | **Open** (same root as T-15): TPM attestation of the new key, or a certificate that only SYSTEM can use. Mitigated by re-verification every 30 days (90 enforced) and retire-by-name on re-image. |
| T-25 | Low | **Retiring a machine-certificate device doesn't block the machine.** A retired PC whose local administrator deletes the sealed seed enrols again automatically while its company certificate is still valid. A queue request an admin rejected is likewise bypassed by a later valid certificate. | **Open**: revoke the certificate at the company CA as well as retiring. A blocklist of retired identities would close it. |
| T-26 | Low | **The approval queue can be filled** by one host within minutes (1000 pending, 30 days), after which queue-path machines get 429 until an admin bulk-rejects. Machine-certificate enrolment is not affected. | **Open**: per-address cap on pending requests and a shorter expiry are the next step; see T-23. |
| T-27 | Medium | **The extension's content script runs on every `https://*/viewer/*` page**, because one store build can't name each customer's server. It answers only when the page's origin equals the policy-configured server, and only to `ping` and `open-viewer {contentId}` (a UUID). `rudrm://open?content=<uuid>` can be launched by any web page; the agent ignores any server or user in it and opens the viewer as the registered user on its own server. | **Mitigated**: origin pinned by the worker (`configuredOrigin`), content id validated in page, worker and agent (`link.rs` tests), no user or server accepted. **Open**: a page on the configured server can open any content id the person can already see; Chrome shows the broad host permission; a malicious page on any site can pop the viewer window for an id it guesses (needs the person's access to open). |
| T-28 | Low | **The installer writes browser policy and trusts a CA machine-wide.** `rudrm-setup.ps1` runs as SYSTEM with values from the MSI properties: it adds a force-install entry, a managed `server`, a protocol allow-list entry and (with `TRUSTCA=1`) root certificates. | **Mitigated**: only an administrator can run an MSI; it adds entries only, picks free slots, records what it added and removes only that; roots already trusted are never recorded or removed; `WRITEBROWSERPOLICY=0` turns the policy off. **Not run on the test VM yet**: see [manual test plan](/verify/test-plan) P11-20 to P11-26. |
| T-22 | Medium | **Extension requests could grant more than was approved.** Found by an automated security review of the 2026-12-12 extension-request code. (1) **End now** on a share extension set the share's end to the item's end when the item's window was still open; a share can only be extended after it expired, so ending the extension gave the share more time than it ever had. (2) `accessWindowEnd()` counted every approved extension, whatever it was for, so extending someone's snippet *share* also reopened their *addressed* whole-item access when they had both | **Fixed** (2026-12-12): ending sets the share's end to now (`extension-requests/[id]/decide.post.ts`). `accessWindowEnd(item, user, access)` takes the access path from `getEffectiveAccess`: a recipient extension counts only for addressed access, a share extension only for that share (`utils/extensions.ts`). An addressed person can't ask to extend a share (409), since their addressed access is the one used. Tested by P5-32 and P5-33 in `p5-extensions.test.ts` |
| T-23 | Medium | **Another program could stand in for the agent, or for Office, or look inside the agent.** (1) Anyone running as the user could create the agent's pipe name first, and the add-in would talk to it. (2) The agent let in any process whose file was called WINWORD.EXE. (3) Any program of the same user could read the agent's memory, keys included, or point WebView2 at a debugging port by policy | **Partly fixed** (2026-12-13): the add-ins send nothing unless the pipe's server is the installed `rudrm-agent.exe` (the MSI's `InstallDir` in HKLM, P9-90/91); the agent requires a Microsoft Authenticode signature on the client; the viewer and pipe server restrict their own process and thread DACLs; the viewer refuses to start under such a WebView2 policy. **Still open**: code inside a genuine Word (a macro, an injected DLL) is Word; a program that starts the agent suspended, or uses a window hook, gets in; the client signature is checked without a revocation lookup; the client check verifies the file at the client's path, not the running image, so a renamed program or a copy of signed Word beside a planted DLL can pass; a root certificate in the user's own store, added by them or talked into it, lets someone on the path pose as the server to WebView2 (T-20) |

Checked and found sound (no change):

- **Channel binding.** Licenses carry `cnf.x5t#S256`, and lease, segment and font fetches all
  check the caller's cert fingerprint.
- **Cross-user license theft is refused** (P3 tests).
- **Device signatures can't be replayed.** The purpose string binds a signature to its action,
  and the nonce is single-use, consumed even when the signature fails.
- **Clip grants are single-use** through a conditional UPDATE.
- **Shares can't widen.** The range, tier and expiry are capped by the sharer, and leases
  re-check the range.
- **Policy edits revoke to a fixed point** (`reconcileContentAccess`).
- **Documents:**
  - parse5 allowlist; scripts and handlers are dropped.
  - Linked images are refused (no server-side fetch, so no SSRF).
  - Images are re-encoded, which strips metadata.
- **The CSP** has per-page script hashes and no `unsafe-inline` scripts.
- **Extension requests** (2026-12-12): only the item's creator can decide (checked against
  `content.createdBy` at decision time, 404 for anyone else); an approval extends one person's
  view, not re-sharing or clipping; revoked shares and removed recipients can't be extended.
- **Passthrough proxy** (2026-12-12, `deploy/proxy`, profile `proxy`): nginx routes by SNI
  without decrypting the app's traffic, so TLS, client certificates and the hybrid key exchange
  still end in `server.mjs`, and the proxy never sees a certificate or content. The one thing it
  adds is a PROXY protocol line naming the client, accepted only on a separate unpublished
  listener and only from `PROXY_PROTOCOL_TRUSTED`. A forged line can only change the address
  used for rate limits on certificate-less requests (T-16), never who someone is. Tested by
  P9-56/P9-57. The admin route (OpenSearch Dashboards) does end TLS at nginx, and keeps
  its own login.
- **Audit copy in OpenSearch** (2026-12-12, `deploy/logging/`): the shipper only reads Postgres,
  and the copy can't change the record, which stays in Postgres with its hash chain. Only the
  shipper can post audit events to Vector (basic auth), so nothing else on the network can plant
  fake ones. Vector writes with its own OpenSearch user, which can add documents to `rudrm-*` and
  nothing else (no reads, deletes or admin), so a compromised Vector can't read or wipe the copy.
  The new risk is exposure: these indices name people and what they opened, shared and
  clipped, so access needs the same care as Admin → Audit log. In dev, OpenSearch runs with its
  demo certificates and demo internal users, and Vector reads container logs through the
  Docker socket; [deployment guide](/install/quick-start) lists what to change for production.

## Honest limits

From plan.md, as built:
- **A device belongs to no one.** The person is proven by their own certificate, the machine by
  its key, and both are needed. A stolen person certificate can therefore be used for Tier E from
  any enrolled PC (before, only from that person's own device).
- **Enrolment trusts the machine certificate or an administrator, not the hardware.** See T-24.

- **Tier E keys can't be copied off the machine, but the signed-in user's own software can use
  them.** The TPM, the device service and the process restrictions stop copying and casual
  reading; they aren't a sandbox against code running as that user, and an administrator or the
  kernel can read everything.
- **The person viewing controls the machine's user account.** With their own root certificate and
  proxy they can tamper with the page inside the protected viewer and read what it shows, without
  administrator rights (T-20).
- **A web page can't block screenshots.** Tier D deters: watermarks on images, a scrambled font so
  copied text is gibberish (letters, digits and punctuation; spaces stay real so lines wrap, which
  shows word lengths), copy and shortcut blocking, and clearing on blur. A screenshot or a
  camera still works.
- **Tier E** blocks OS screenshot and recording APIs for protected windows: Word and PowerPoint
  (the add-in sets it in-process) and rudrm-agent's protected viewer (the agent's own window).
  Windows only lets a process do this to its own windows, so a browser tab can't be protected,
  and Tier E content isn't shown in one (T-20). Neither stops a phone camera or kernel-level
  capture tools. Forensic watermarking is the fallback plan.md names, and it isn't built (T-14).
- **Browsers can't use ML-DSA client certs.** So the TLS key exchange is hybrid PQ, browser certs are
  ECDSA P-384, and PQ assurance at the application layer comes from ML-KEM-wrapped lease keys and
  ML-DSA-signed licenses bound to the cert.
- **The server sees plaintext.** It does at upload, and when it watermarks image tiles. This is
  rights management, not end-to-end encryption.
- **Someone who can legitimately view the content can always transcribe it.** Every protection here
  raises the cost of copying and attributes it; none makes copying impossible.

## Adding and removing people

Added 2026-12-09 ([people and devices guide](/configure/people)). Certificates are issued and revoked by
`pki/user-pki.sh` on the CA machine, never by the server, so a compromised server still can't
mint a user certificate. The cost is a second manual step. What the server does check on
enrolment (`server/utils/user-certs.ts`): the certificate chains to the classical intermediate,
is a client-auth leaf for exactly that person's email, is in date, isn't on the CRL, isn't already
enrolled, and comes without a private key. Removing a person revokes their certificates and
devices in the database at once. The CRL catches up only after `user-pki.sh remove` and a restart
(T-08). Limits: any admin can enrol any certificate the CA issued for a person's email, so the
CA operator and the admins are trusted together; the script leaves an unencrypted `.key` in
`pki/out` until someone deletes it. The 7-digit user number is an identifier, not a secret.

## Deployment templates

`deploy/policy` (Group Policy ADMX for the agent, plus the Chrome/Edge lockdown from plan.md §6)
and `deploy/msi` (the endpoint MSI) carry these findings into deployment. Their READMEs list
what's verified. Both browsers apply DevTools and printing policy to every site, not just the
viewer origin, so plan.md's "for the viewer origin" can't be met as written.
