# 3 · Tier E viewing on an enrolled PC

<DiagramZoom />

Bob, signed in with his own certificate, opens an item he is allowed to view on Tier E — from a PC whose device service is enrolled (scenario 2). Tier E content is shown **only inside `rudrm-agent`'s protected viewer**: the agent's own window, excluded from screen capture, hosting the viewer page in WebView2. It is never shown in a browser tab.

## What Bob does

Clicks the item. If the browser extension is present it asks the agent to open the protected viewer; without the extension (or from a `rudrm://` link) the page offers the protected-viewer link instead. Inside the agent's window Bob reads as usual: text through the scrambled font, images drawn on canvas, copy blocked.

## Behind the scenes

**The window comes first.** The extension sends native-messaging `open-viewer`; it relays no tokens and no keys to any page. The agent opens its own window, sets `WDA_EXCLUDEFROMCAPTURE` and reads it back **before** anything loads, then hosts the page with DevTools, context menu, downloads and new windows refused, navigation pinned to `/viewer/` (`agent/src/viewer.rs`; threat model T-20). Capture exclusion only works on the calling process's own windows — which is why this window exists at all.

**Device proof.** Inside the viewer the page asks the agent, over `window.chrome.webview`, to attest. The agent asks the device service over `\\.\pipe\rudrm-device` (`agent/src/device_service.rs:1-30`): same-exe `viewer` role only, purpose-checked, signatures only — the key itself never leaves the service. The agent signs a fresh single-use nonce (ML-DSA-65 plus the TPM ECDSA key when enrolled) and posts `/api/attest/nonce` + `/api/attest`; `authenticateDevice` (`server/server/utils/device-auth.ts:176-246`) burns the nonce, verifies both signatures, checks the device is active, hardware-allowed, and — under `require` — quote-proven against its last passing boot report. The server answers with a 5-minute ML-DSA attestation token naming the device (`server/server/utils/tier-e.ts`, TTL 300 s).

**License.** `POST /api/license` with tier E requires that token (`requireDeviceAttestation` in `server/server/utils/tier-e.ts`): `license.post.ts:72-85` refuses otherwise. The license records `attestedDeviceId` and is bound to Bob's certificate. A browser tab alone can never mint this — that is finding T-01.

**Every lease is signed.** For each viewing window the agent makes an ephemeral ML-KEM key, signs `tier-e-lease\n&lt;licenseId&gt;\n&lt;digest&gt;` (digest covering the KEM public key, segments and previous lease) through the device service, and posts `/api/lease` with the `deviceProof`. `issueLease` (`server/server/utils/lease-core.ts:112-122`) authenticates the device, requires it to be **the licensed device**, and re-checks everything else before wrapping the DEKs to the agent's key. Renewal at 80% of TTL repeats the proof; a pushed revoke or a refused renewal ends the view and wipes the keys.

**Decryption stays in the agent.** Segment ciphertext is fetched with the lease; the agent's key holder (`app/utils/key-holder.ts`) decapsulates and unwraps inside the agent process and hands plaintext to the page only to render. The page never holds segment keys on Tier E.

## What Bob gets back

- The protected window: content rendered, OS capture APIs see nothing (a magenta backdrop shows through a capture attempt), copy blocked, blur clears and refocus re-renders.
- If attestation or a lease is refused, the view ends with the reason — the same failure surface as a refused Tier D lease, not a fallback to the browser.
- Honest limit (T-20): Bob's own root certificate or proxy can tamper with the page inside the viewer. Tier E proves the device and hides the window from capture; it does not make the signed-in user's machine trustworthy.

## The three views

Architecture — keys live in the service; the page gets signatures and plaintext, never keys:

<figure class="diagram-zoom">
  <img src="/scenarios/tier-e-arch.svg" alt="Architecture: Bob, extension, protected viewer, device pipe, device service, server, KMS">
  <figcaption>The extension is a doorbell, not a courier: it opens the window and carries nothing. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — attest once per license, prove on every lease:

<figure class="diagram-zoom">
  <img src="/scenarios/tier-e-seq.svg" alt="Sequence: extension opens viewer, capture exclusion set, device signs nonce, attestation token, Tier E license, signed lease, decrypt in agent">
  <figcaption>The token expires in 5 minutes; the per-lease signature is what actually gates the keys. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — click to content:

<figure class="diagram-zoom">
  <img src="/scenarios/tier-e-wf.svg" alt="Activity: open in browser, extension asks agent, protected window, attest, token, license, sign lease, lease, content shown">
  <figcaption>Failures anywhere in the middle end the view; there is no downgrade path to the tab. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Tier E device attestation in the threat model](/security/threat-model) (T-01, T-15, T-20), [rudrm-agent](/install/agent).
