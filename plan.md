This plan was developed by claude on a different machine

╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
RUDRM: Design & Build Plan (text + images, Chrome/Edge, Word/PowerPoint)

Context

We need a DRM system for text and images (no audio/video). It covers:

- Crypto: post-quantum cryptography protects the system.
- Authentication: users authenticate with mTLS against our own test PKI.
- Viewing: content is viewed in Chrome and Edge. Users can highlight text but not copy it, and screenshots are blocked.
- Context menu: selecting text, or the whole item, offers two requests:
  a. Copy into Word or PowerPoint, where our add-in keeps protecting it.
  b. Share it with another mTLS-authenticated, authorized user, with added context text.
- Time limits: access keys expire, so clients must re-validate and renew them. Content is only available during a
  window the creator sets.
- Backend: Nuxt.

Decisions already made:

- Support two endpoint tiers and detect which one a user is on:
  - Tier E (Enforced): managed Windows with our extension and agent installed.
  - Tier D (Deterrence): any Chrome/Edge with no install.
- The creator decides, per item, whether Tier D users may view or interact, or whether only Tier E users may.
- Office support is Windows desktop Microsoft 365 only.
- We use our own PQ crypto only, not Microsoft Purview.
- The creator-facing Nuxt GUI (content creation, policy editing, admin) is built with OpenVue
  (MIT-licensed Vue component library, a community fork of PrimeVue 4.5.5) — DataTable, Dialog,
  MultiSelect, Stepper, etc. for managing content and its policy.
- Content creation includes "addressing": at creation time the creator assigns the content to
  specific recipients, and for each recipient picks which tier(s) (E, D, or both) they may use and
  how long that recipient's lease lasts. This is per-recipient, not just one setting for the whole
  item — two recipients on the same content item can have different tiers and different lease
  TTLs.

Workspace: /home/me/dev/drm (empty). Host has Node 22 and OpenSSL 3.0, and neither supports PQC. We need Node ≥ 24.7 (OpenSSL 3.5), run through Docker or nvm.

Honest limits, to be written into the docs:

- A web page alone cannot block screenshots. Tier D only discourages them (watermarks, blur, copy blocking).
- Tier E blocks OS screenshots and screen recording of protected windows. It still cannot stop a phone camera or
  kernel-level tools. Forensic watermarks give attribution in those cases.
- Browsers cannot use ML-DSA client certificates. So:
  - The TLS key exchange is hybrid PQ (X25519MLKEM768, Chrome/Edge default).
  - Browser client certs are ECDSA P-384.
  - PQ assurance at the application layer comes from ML-KEM-wrapped keys and ML-DSA-signed licenses that are bound to the cert.

---

1.  Architecture

             ┌───────────── Chrome/Edge ─────────────┐         ┌──── Word / PowerPoint (Win) ────┐
             │ Nuxt viewer UI (Vue)                   │         │ VSTO add-in (C#, .NET 4.8)      │
             │  └ Tier E: MV3 extension (content     │         │  ribbon, command repurposing,   │
             │    script + offscreen doc)            │         │  locked content controls/shapes │
             └──────┬───────────────┬────────────────┘         └──────────┬──────────────────────┘
                    │ mTLS (hybrid  │ native messaging                     │ named pipe
                    │ PQ TLS)       ▼                                      ▼
                    │        ┌──────────────── rudrm-agent (Rust, Windows service + user helper) ───┐
                    │        │ TPM-sealed device keys, ML-KEM/ML-DSA, lease cache, mTLS client,   │
                    │        │ SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE), attestation      │
                    │        └───────────────────────────┬────────────────────────────────────────┘
                    ▼                                    ▼ mTLS (PQ cert chain + hybrid KEX)
         ┌──────────────────────── Nuxt 4 / Nitro on Node 24 (custom https entry) ───────────────────┐
         │ /api/auth  /api/content  /api/license  /api/lease  /api/clip  /api/share  /api/attest     │
         │ policy engine · KMS (envelope keys) · watermarking · glyph-font generator · audit log    │
         └──────────────── Postgres (Drizzle) ───────── object store (encrypted blobs) ──────────────┘

One endpoint agent (rudrm-agent) serves both the browser extension and the Office add-in. It handles crypto, leases, capture exclusion and device attestation, so security code is written only once.

2.  Cryptography

┌─────────────────────────────┬─────────────────────────────────────────────────────────────────────────────┐
│ Purpose │ Algorithm │
├─────────────────────────────┼─────────────────────────────────────────────────────────────────────────────┤
│ TLS key exchange (all │ X25519MLKEM768 hybrid (OpenSSL 3.5 / rustls+aws-lc-rs; Chrome/Edge default) │
│ links) │ │
├─────────────────────────────┼─────────────────────────────────────────────────────────────────────────────┤
│ Browser client certs │ ECDSA P-384, from the classical CA │
├─────────────────────────────┼─────────────────────────────────────────────────────────────────────────────┤
│ Agent/device + service │ ML-DSA-65, from the PQ CA (hybrid chain; classical fallback cert also │
│ certs │ issued) │
├─────────────────────────────┼─────────────────────────────────────────────────────────────────────────────┤
│ Content encryption │ AES-256-GCM per segment (text paragraph / image tile) │
├─────────────────────────────┼─────────────────────────────────────────────────────────────────────────────┤
│ Key wrapping at rest │ DEK wrapped by KEK in KMS (file-backed in dev, HSM/PKCS#11 interface later) │
├─────────────────────────────┼─────────────────────────────────────────────────────────────────────────────┤
│ Lease key delivery │ ML-KEM-768 encapsulation to client's ephemeral session key, then │
│ │ HKDF-SHA-384 → AES-GCM wrap of segment keys │
├─────────────────────────────┼─────────────────────────────────────────────────────────────────────────────┤
│ Licenses / clip grants / │ ML-DSA-65 signatures (JWS-style compact form with alg: ML-DSA-65) │
│ share tokens │ │
├─────────────────────────────┼─────────────────────────────────────────────────────────────────────────────┤
│ Forensic watermark IDs │ HMAC-SHA-384 of (userId, sessionId, leaseId) │
└─────────────────────────────┴─────────────────────────────────────────────────────────────────────────────┘

- Server: node:crypto on Node 24.7+ (ML-KEM and ML-DSA).
- Tier D browser: @noble/post-quantum, running in a Web Worker.
- Agent: the ml-kem and ml-dsa RustCrypto crates (or liboqs).

Channel binding: every license and lease includes the SHA-256 of the client cert (cnf.x5t#S256). The server rejects a lease request whose mTLS cert does not match.

3.  Time-limited access (key leases + creator window)

Policy fields per content item:

- notBefore / notAfter: the absolute access window.
- leaseTtl, default 10 min (range 1–60). Each lease is good for this long.
- maxOfflineGrace, default 0. It only applies to Office documents, and the creator can raise it.
- allowedTiers: [E] or [E, D]. The superset across all recipients; a recipient's own tier choice
  (below) must be a subset of this.
- Per-tier rights: view, clip:word, clip:ppt, share, shareWhole.

Per-recipient overrides (addressing), set when the creator addresses the content:

- Each addressed recipient gets a row: {userId, allowedTiers (subset of the item's allowedTiers),
  leaseTtl (overrides the item default for that user only, same 1-60 range)}.
- A recipient with allowedTiers [E] only can never fall back to Tier D for that item, even if the
  item otherwise permits Tier D for other recipients.
- Editing a recipient's tier/TTL after content is live takes effect on that recipient's next
  lease request (see "Lease flow" below); it does not retroactively touch an already-issued lease.
- A Share (section 8) created from this content inherits from the sharer's own effective
  tier/TTL/rights, narrowed further - never from the item's superset.

Lease flow:

1.  POST /api/license (mTLS) returns an ML-DSA-signed license. It lists the rights, the window and the tier, and is bound to the cert. It never contains keys.
2.  POST /api/lease {licenseId, clientKemPub, segmentIds, attestation?} re-checks everything on each call:
    - the cert is valid and not revoked;
    - the user is still authorized;
    - the current time is inside the window;
    - the tier matches that recipient's own allowedTiers row, not just the item's superset;
    - the license has not been revoked.

    It then returns the segment keys, wrapped with ML-KEM to clientKemPub. leaseTtl used is the
    recipient's override if one was set when addressing, else the item default. Lease expiry =
    min(now+leaseTtl, notAfter).

3.  Clients renew at 80% of the TTL. When a lease expires or renewal fails, the client clears the keys and the decrypted DOM or document content and shows "Access expired / re-validating".
4.  Revocation is immediate: the server stops renewing leases, and an SSE channel /api/events pushes a revoke so clients wipe right away.
5.  Keys live only in memory: the agent process for Tier E, a Worker for Tier D. They are never written to IndexedDB or disk, except when an Office offline grace is set. In that case they are sealed by the TPM and still expire.

6.  Tier detection & attestation

- The page calls chrome.runtime.sendMessage(EXTENSION_ID, …) (externally_connectable) and the extension asks the agent.
- The agent signs the server nonce with its TPM-sealed ML-DSA device key, plus a TPM ECDSA quote. Its device cert
  comes from the PQ CA at enrollment.

  Implemented so far: the nonce-sign-verify exchange only, over plain HTTPS with no client
  certificate - not the TLS-layer mTLS this plan otherwise assumes everywhere else. That's a
  forced change, not a choice: rustls (what a real Rust agent's HTTP client uses) cannot present
  an ML-DSA client certificate at all - confirmed directly against this repo's own device cert
  (`Identity::from_pem` rejects it, "failed to parse private key as RSA, ECDSA, or EdDSA").
  Device auth for attestation specifically had to move to the application layer instead (sign the
  nonce, verify against a public key column added to `certs`) - see CLAUDE.md "Tier E device
  attestation" for the full reasoning. Also not implemented: TPM sealing (the key is a plain PEM
  file) and the TPM quote (no hardware attestation at all, just proof of possession of a key on
  disk) - don't assume either exists without checking `agent/README.md` first.
- If /api/attest verifies the signature, the session is Tier E. Otherwise it is Tier D.
- A Tier D user cannot fake Tier E without an enrolled device key. If the creator excluded Tier D, Tier D users see a "requires managed device" page.
- Enterprise policy for managed browsers (ships as a GPO/Intune template):
  - ExtensionInstallForcelist
  - DeveloperToolsAvailability=2 for the viewer origin
  - PrintingEnabled=false or URL-scoped
  - ScreenCaptureAllowed=false
  - URLBlocklist covering view-source:
  - ExtensionSettings to block competing extensions
  - IncognitoModeAvailability=1

5.  Browser protection plan (Chrome & Edge)

Rendering, both tiers:

- Text:
  - The server makes a per-session glyph-scrambled WOFF2 font with a randomized cmap, so DOM code points are not
    the real characters.
  - Text renders inside a closed shadow root with user-select: text, so highlighting works.
  - Any copied text that escapes is gibberish.
  - Selection offsets map to (segmentId, start, end) using a per-session index map. The client holds that map,
    never the plaintext.
- Images:
  - The server burns in a visible per-viewer watermark and an invisible forensic watermark (DCT/spread-spectrum).
  - Images are split into encrypted tiles and drawn on a <canvas>. No <img> URLs, and the canvas cannot be read
    back.
- Visible watermark overlay across the viewer: user, time, session.
- Copy and save blocking:
  - Block copy, cut, dragstart, beforeprint (blank via @media print), Ctrl/Cmd+C/S/P, and the default context
    menu.
  - Show our custom context menu instead.
- Focus and visibility: on visibilitychange or blur, clear the plaintext rendering and blur the canvas.
- CSP: strict CSP, with no third-party scripts.

Tier E additions:

- The extension content script reports the browser window bounds and the agent applies SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) to that Chrome/Edge window. Screenshots, Snipping Tool, Teams/Zoom sharing and OBS then capture it as black. Affinity is removed when no protected tab is active.
- The agent also watches for known capture or remote tools (it can refuse leases if they are running).
- Lease keys are unwrapped in the agent. Segment decryption happens in the extension offscreen document, never in page JS.

Tier D:

- Decryption runs in a Worker. Watermarks, the scrambled font and focus-blur apply.
- Leases are shorter (TTL ≤ 5 min).
- The creator can limit Tier D to view only.

Context menu (selection or whole item):

- Copy to Word…
- Copy to PowerPoint…
- Share with…
- Options are grayed out if policy or tier does not allow them.

6.  Clip to Word / PowerPoint

1.  The user picks the option. The client sends POST /api/clip {contentId, range|whole, targetApp}.
1.  The policy check runs, then the server creates an ML-DSA-signed ClipGrant: user, cert binding, target app, range, expiry ≤ the content's notAfter, and a single-use nonce.
1.  Hand-off:
    - Tier E: the agent puts a custom clipboard format DRM-Clip that holds only the grant ID. The plain-text
      clipboard holds nothing usable.
    - Both tiers: the grant also shows up in the add-in's "Pending DRM clips" pane.
1.  The add-in redeems the grant through the agent over mTLS with the device cert. It gets the clip as encrypted
    segments plus a license.

1.  Office protection plan (Word & PowerPoint, Windows desktop M365)

VSTO add-in (C#, .NET Framework 4.8) that talks to rudrm-agent over a named pipe. All crypto and leases stay in the agent.

> **Implementation note (milestone 7, 2026-12-08):** two forced deviations, both from milestone 6
> findings. (1) The agent redeems grants and leases clip keys with *application-layer* ML-DSA
> signatures over a single-use nonce plus a purpose string (server/utils/device-auth.ts), not
> mTLS with the device cert - rustls cannot present an ML-DSA client cert. The clip license is
> still channel-bound, to the device cert's fingerprint. (2) WDA_EXCLUDEFROMCAPTURE on the
> Word/PowerPoint window is set by the add-in in-process, not by the agent -
> SetWindowDisplayAffinity only works on the calling process's own windows. See CLAUDE.md
> "Clip grants + Office add-in".

Storage in the file:

- Each clip becomes a locked content control (Word) or a tagged shape group (PowerPoint).
- Encrypted segments, the license and policy go in a CustomXMLPart (Word) or presentation and shape Tags
  (PowerPoint).
- The plaintext is never saved:
  - Word: DocumentBeforeSave swaps the protected regions for a placeholder ("Protected content: requires RUDRM add-in"), saves, then restores them.
  - PowerPoint: PresentationBeforeSave does the same.
- AutoSave and co-authoring are turned off for documents that contain protected content, through the add-in and
  GPO.

On open:

- The add-in finds protected regions, gets a lease, decrypts and renders.
- It renews leases at 80% of the TTL.
- On expiry, revocation or a failed renewal, it reverts regions to the placeholder.
- Without the add-in, the user only ever sees placeholders.

Copy and export blocking:

- Ribbon XML <commands> repurposes Copy, Cut, Paste (into other apps), FileSaveAs, FileSaveAsPdfOrXps,
  ExportToPdf, FilePrint, Share, SaveAsHtml and ScreenClipping. Repurposing also catches keyboard shortcuts.
- The action is blocked when the selection intersects protected content and allowed otherwise. Copying between
  protected regions in the same app is allowed and re-wraps the content as a new protected region.

Capture: the agent sets WDA_EXCLUDEFROMCAPTURE on the Word/PowerPoint window while protected content is present.
This includes the PowerPoint slideshow window and presenter view.

Editing: protected regions are read-only (LockContentControl + LockContents; for shapes, re-lock in WindowSelectionChange). The user's own text around them stays editable.

Deployment: MSI with the agent, add-in and native-messaging host registration, plus GPO templates.

8.  Sharing

Sharing is distinct from addressing (section 3): addressing is the creator assigning the initial
audience and their per-recipient tier/TTL when the content is created; sharing is a recipient
extending access to someone new afterward, always narrower than what the sharer themselves has.

- The context menu opens Share with…:
  - a recipient picker (directory of enrolled mTLS identities, filtered by canReceive);
  - a context note (rich text, stored as the sharer's own unprotected or protected annotation);
  - the choice of snippet or whole item.
- POST /api/share checks that the sharer has the share right and that the recipient is allowed by the content
  policy. It creates a Share that points to the source content range, so no plaintext copy is made.
- A Share can never be broader than the original: it takes the narrower window, the creator's tier rules and revocation.
- The recipient sees the share in an inbox, opens it in the viewer (same leases and tiers) and sees the context
  note next to the snippet.
- Audit: every grant, lease, clip, share and revoke goes to an append-only, hash-chained audit table.

9.  Test PKI (pki/)

Script pki/make-pki.sh runs inside a openssl:3.5 Docker image. It creates:

- PQ hierarchy:
  - Root (ML-DSA-87)
  - Intermediate (ML-DSA-65)
  - Server cert, agent/device certs, and the license-signing key (ML-DSA-65)
- Classical hierarchy (for browsers):
  - Root (ECDSA P-384) and Intermediate
  - Server TLS cert (with SANs drm.local, localhost)
  - User client certs in PKCS#12, to import into the Windows/Chrome store
- Sample identities: alice (creator), bob (recipient), carol (unauthorized), mallory (revoked).
- CRL plus an OCSP responder: openssl ocsp in dev.
- A README covering trust-store import for Windows, Chrome and Edge.

10. Nuxt backend (server/)

- Runtime: Nuxt 4, Nitro preset node-listener, and a custom server.mjs that uses https.createServer with:
  - requestCert: true, rejectUnauthorized: false (NOT true - see below)
  - both CA bundles
  - ecdhCurve: 'X25519MLKEM768' only (milestone 9, threat model T-10; it was 'X25519MLKEM768:X25519')
  - CRL checks (OCSP responders exist and are verified reachable, but are not yet queried
    per-request by the middleware - see CLAUDE.md "mTLS enforcement" for the gap)

  Implemented: rejectUnauthorized is false, not true as originally written here. With it true,
  Node's TLS layer drops the connection for any missing/invalid client cert before the request
  ever reaches app code - which contradicts the very next requirement ("Requests without a valid
  cert get 401"), since a dropped connection can never carry an HTTP response. server/middleware/
  mtls.ts does the real enforcement instead: it reads socket.authorized/getPeerCertificate(),
  checks CRL revocation and the certs/users DB mapping, and throws a proper 401 for anything that
  doesn't fully check out. Net security outcome is the same (no valid cert -> no access); only the
  mechanism moved from the TLS layer to the HTTP layer.
- Request context: a Nitro middleware server/middleware/mtls.ts reads req.socket.getPeerCertificate() and attaches
  the user (cert subject mapped to the users table) and the cert fingerprint to the event context. Requests
  without a valid cert get 401.
- Modules:
  - server/utils/pqc.ts (ML-KEM/ML-DSA wrappers)
  - kms.ts
  - policy.ts
  - lease.ts
  - watermark.ts (uses sharp)
  - glyphfont.ts (uses fontkit/opentype.js subset + cmap shuffle)
  - audit.ts
- Routes: api/{attest,license,lease,clip,share,content,events,admin}.
- UI component library: OpenVue (MIT PrimeVue 4.5.5 fork) throughout the creator/admin GUI -
  DataTable for content and recipient lists, Dialog/Stepper for the create-and-address flow,
  MultiSelect for picking recipients and tiers, InputNumber/Slider for lease TTL per recipient.
- UI pages:
  - Create content: upload, then an "Address" step - pick recipients from the directory of
    enrolled identities, and per recipient pick allowedTiers (E / D / E+D) and a lease TTL
    override (falls back to the item default if left blank).
  - Policy editor: item-level window (notBefore/notAfter), default leaseTtl, maxOfflineGrace,
    allowedTiers superset, rights - plus the same per-recipient address/tier/TTL table, editable
    after creation.
  - Viewer, share inbox, admin (users, revocation, audit).
- Data: Postgres via Drizzle. Tables: users, devices, certs, content, segments, policies, licenses, leases,
  content_recipients (content_id, user_id, allowed_tiers, lease_ttl_override), clip_grants, shares,
  revocations, audit_log. Docker Compose runs nuxt, postgres, ocsp and rustfs (S3-compatible
  object store; chosen over MinIO after MinIO pulled its Docker Hub and quay.io images in 2026).

11. Repo layout (/home/me/dev/drm)

pki/ make-pki.sh, openssl configs, out/ (gitignored)
server/ Nuxt 4 app (app/ UI + server/ API), drizzle/, server.mjs
packages/crypto shared TS: envelope format, license schema, @noble/post-quantum worker
extension/ MV3 extension (Chrome+Edge), native-messaging manifest
agent/ Rust rudrm-agent (service + native host + named-pipe API)
office-addin/ VSTO solution: Word + PowerPoint add-ins, ribbon XML
deploy/ docker-compose.yml, GPO/ADMX + Intune JSON, MSI (WiX)
tests/ Playwright (viewer), integration (API), Office manual test scripts
docs/ threat model, limits, operator guide

12. Milestones

1. PKI + Nuxt mTLS skeleton. Hybrid PQ TLS, cert-to-user mapping, revocation.
1. Content pipeline. Upload, segmenting, envelope encryption, KMS, policy model with window, TTL and tiers.
1. Licenses + leases. ML-DSA licenses, ML-KEM lease wrapping, renewal, expiry wipe, SSE revoke.
1. Tier D viewer. Scrambled font, canvas tiles, watermarks, copy blocking, custom context menu.
1. Sharing. Picker, context note, inbox, derived policy, audit.
1. rudrm-agent + extension (Tier E). Attestation, capture exclusion, in-agent key handling.
1. Clip grants + Office add-in. Word first, then PowerPoint. Save stripping, command repurposing, leases in Office.
1. Creator & admin UI (added 2026-12-08). The §10 pages in OpenVue: create + address, policy editor (with the missing
   update API: edits take effect on the next lease, removals revoke live licenses), my content, share + inbox, admin
   (users, revocations, audit) behind a real admin role. Vitest for every new route, Playwright for the pages.
1. Hardening. Threat-model review, enterprise policy templates, MSI, docs of limits.

1. Verification

- PKI:
  - openssl verify on both chains.
  - openssl s_client -groups X25519MLKEM768 -cert alice.crt succeeds.
  - The same with carol's or mallory's cert fails (unauthorized or revoked).
  - With no cert, the handshake is refused.
- PQ TLS in browsers: chrome://net-export or DevTools Security panel shows X25519MLKEM768.
- API integration tests (Vitest):
  - License and lease issuance.
  - A lease is refused outside notBefore/notAfter, with a mismatched cert, after revocation, or for a disallowed tier.
  - A lease expires after the TTL (fake clock).
  - A share cannot widen rights.
  - ML-DSA signatures verify and tampered ones fail.
- Playwright (Chrome + Edge channels):
  - Highlighting works, but Ctrl+C and copy events put nothing usable on the clipboard.
  - The custom menu appears.
  - Content wipes when the lease expires.
  - Tier D is blocked when the policy is E-only.
  - The share flow reaches bob's inbox with the context note.
- Windows manual matrix (Tier E):
  - Print Screen, Snipping Tool, OBS and Teams share all show black for the protected Chrome/Edge window and the Word/PowerPoint window.
  - Without the extension, the session falls back to Tier D.
- Office:
  - Insert a clip.
  - Save, then unzip the .docx/.pptx and grep: no plaintext.
  - Open on a machine without the add-in: placeholder only.
  - Copy is blocked and Save As PDF is blocked.
  - Content reverts after expiry or revocation.
    ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
