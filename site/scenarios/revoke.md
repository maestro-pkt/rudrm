# 6 · Revocation while Bob is reading

<DiagramZoom />

Alice revokes Bob's license mid-view — or deletes the item outright. This is the &quot;take a document back while they're reading it&quot; promise: the open page blanks immediately, and the next lease is refused even if the push never arrived.

## What Alice does

On the item page she revokes Bob's license (creator or admin only), or deletes the item from **My content**. She does nothing to Bob's machine — she cannot; the wipe happens on his side.

## Behind the scenes

**Commit, then push.** `POST /api/license/:id/revoke` checks the caller is the item's creator or an admin (403 otherwise, 404 for unknown ids so they confirm nothing), then calls `revokeLicense` (`server/server/utils/revoke.ts:27-55`): in one transaction it sets `licenses.revokedAt` (conditional on still being live, so a concurrent revoke loses cleanly), inserts the `revocations` row, and appends the `license.revoked` audit entry. Only **after** that commit does `publish()` push `{type: "revoke"}` over `/api/events` — no viewer wipes for an uncommitted change (threat model T-13).

**The viewer wipes.** Bob's page holds an SSE subscription (cap 5 per user, T-32). On `revoke` it ends the view, has the Worker drop its keys (`wipe` message) before terminating it, and blanks the rendering. Tier E in the agent does the same through its key holder.

**The lease backstop.** If the socket was closed (background tab, network drop), nothing is lost: the next `POST /api/lease` — renewal included, there is no separate renew path — re-reads the license and answers 401 *license revoked* (`server/server/utils/lease-core.ts`). Revocation is thus both immediate (push) and eventually enforced (lease gate).

**Deleting the item** (`DELETE /api/content/:id`, 2026-12-21) runs the wider version: the row stays as a tombstone (`deleted_at`, status revoked) because the audit log and licenses point at it, `utils/access.ts` refuses a tombstone on every path, `reconcileContentAccess` revokes every live license and share with pushes, and the segment blobs are deleted from RustFS last — idempotently, so a blob-store failure answers 502 after the tombstone has committed and a repeat DELETE simply retries the cleanup.

## What Bob gets back

The page ends with the reason shown in place of the content. Renewing is impossible. If he held an Office clip from the same license, its next lease is refused the same way and the region reverts to a placeholder.

## The three views

Architecture — commit first, push second, enforce always:

<figure class="diagram-zoom">
  <img src="/scenarios/revoke-arch.svg" alt="Architecture: Alice revokes, server commits then publishes over SSE, Bob's viewer wipes, lease gate refuses the next renewal">
  <figcaption>Commit precedes publish; the lease gate is the backstop when no push arrives. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — revoke, push, wipe, refuse:

<figure class="diagram-zoom">
  <img src="/scenarios/revoke-seq.svg" alt="Sequence: Alice revokes, transaction commits, SSE push wipes the viewer, next lease is refused 401">
  <figcaption>Every revocation path — manual revoke, policy edit, user removal, delete — funnels through `utils/revoke.ts` with the same row/audit/push shape. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — two paths to a blank page:

<figure class="diagram-zoom">
  <img src="/scenarios/revoke-wf.svg" alt="Activity: revoke, commit, SSE push, wipe; backstop renewal refused">
  <figcaption>The fast path needs the socket; the lease gate needs nothing. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Policy edit cascade](/scenarios/cascade), [Architecture](/guide/architecture).
