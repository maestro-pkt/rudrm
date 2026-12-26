# 14 · Key-backend switch

<DiagramZoom />

The operator moves the KEK from the dev file backend to a KMIP server (or OpenBao Transit) — and, with `LICENSE_SIGNER` following by default, the license-signing key too. Content wrapped before the switch must keep opening; nothing may be stranded.

## What the operator does

Sets `KMS_PROVIDER=kmip` (with `LICENSE_SIGNER` unset, so it follows), restarts the server, confirms old content still opens, runs `npm run kms:rewrap` inside the container, and only then stops the old backend. (Before stopping a KMIP/OpenBao profile, rewrap back to `file` — the reverse rule.)

## Behind the scenes

**One interface, three backends.** `wrapKey`/`unwrapKey` in `server/server/utils/kms.ts` are the only surface; call sites never branch on the provider. The stored format in `segments.wrapped_dek` carries the backend:

- file: bare base64(iv‖tag‖ct), with no prefix, under a 32-byte file KEK (dev only — genuinely insecure key-at-rest);
- `kmip:&lt;keyId&gt;:&lt;base64&gt;` — the DEK is sent to a KMIP server (Eviden KMS in compose) and wrapped by a non-exportable key; the KEK never reaches this process;
- `openbao:&lt;key&gt;:vault:v&lt;n&gt;:&lt;base64&gt;` — OpenBao Transit (cert-auth login, `mldsa-65` keys since 2.x), version carried in the string.

**Unwrap follows the wrap, not the setting.** Dispatch reads the stored prefix, so content wrapped before a switch still opens while the old backend is reachable, and a KEK rotation inside the KMS keeps old key ids working. A missing file KEK under `kmip` is an error, never silently invented.

**Rewrap moves the wraps.** `npm run kms:rewrap` (`server/server/db/rewrap-keys.ts`) unwraps each DEK with whatever wrapped it and wraps it again under the current provider, one row per commit, zeroing the plaintext DEK after use. Rows already on the current provider are skipped (`--all` redoes them, e.g. after rotating `KMIP_KEK_ID`; `--content &lt;id&gt;` moves one item). Segment ciphertext in RustFS never changes — only the tiny wrapped DEK beside it.

**Signing moves the same way.** `license-signer.ts` picks `LICENSE_SIGNER` (default: `KMS_PROVIDER`): file key in memory, or a non-exportable ML-DSA-65 key in KMIP/OpenBao with its certificate from `LICENSE_SIGNING_CERT` (loaded once; restart after re-issuing). Verification always happens locally against the certificate, and **every KMS signature is verified before use** — a key that doesn't match its certificate fails the first request loudly, not a client later.

## What users get back

Nothing changes: licenses, leases, and clips work throughout, before, during (dual-read), and after the rewrap. The only visible event is the operator's own `kms:rewrap: N DEK(s) now wrapped by kmip` line.

## The three views

Architecture — the prefix is the routing table:

<figure class="diagram-zoom">
  <img src="/scenarios/kms-arch.svg" alt="Architecture: server wraps and unwraps via file, KMIP or OpenBao backends; wrapped_dek prefixes dispatch; blobs never move">
  <figcaption>Call sites never branch; the stored format decides. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — dual-read, rewrap, drop:

<figure class="diagram-zoom">
  <img src="/scenarios/kms-seq.svg" alt="Sequence: switch provider, unwrap by prefix, rewrap moves each DEK, signatures verified against certificates">
  <figcaption>Stop the old backend before rewrapping and its DEKs cannot open — order is the safety. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — the safe order:

<figure class="diagram-zoom">
  <img src="/scenarios/kms-wf.svg" alt="Activity: set provider, dual-read, run rewrap, DEKs moved, signer moves, old backend off">
  <figcaption>Rerunnable and per-row committed; ciphertext in the object store is untouched. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Key backends](/install/key-backends), tests `p9-kms.test.ts`.
