# 7 · Sharing a snippet with Carol

<DiagramZoom />

Bob is reading Alice's item and highlights two paragraphs. His tier's policy allows sharing, so he shares that snippet with Carol. Carol can view those two paragraphs, never the whole item, never a higher tier, never past Bob's own expiry.

## What Bob does

In the viewer: Bob chooses **Share with…** → **Selected text** (or **Entire document** for the whole item when allowed), picks Carol, adds a context note, and sends. Selection sharing is hidden on image items.

## Behind the scenes

**One decider.** Every access question goes through `getEffectiveAccess` (`server/server/utils/access.ts`): creator, then addressed recipient, then newest live share: first match wins, and a tombstone grants access to nobody. There is no per-route re-implementation to drift.

**Caps at creation.** `POST /api/share` (`server/server/api/share.post.ts`) checks, in order: the item is active and in-window; Bob actually has access; the requested tier is in his allowed tiers; the tier's policy has `canShare` (range) or `canShareWhole` (whole). Last, the share is never broader than Bob's own, recursively: tier, segment range, and expiry are all capped by what Bob holds. A snippet holder cannot re-share the whole item or anything outside their range (403). The `shares` row is written with a `share.created` audit entry; no plaintext or keys move. Carol sees it in **Shared with me** with the context note and an active/expired/revoked status.

**Caps at lease.** Carol's license and every lease resolve through the same `getEffectiveAccess`, and `issueLease` re-enforces the share range on the requested segment ids (`server/server/utils/lease-core.ts`). Asking for segment 5 when the share covers 0–1 is a 403 at lease time, not just at share creation. A share also stops working the moment Bob loses his own access, `reconcileContentAccess` revokes downstream shares (see [Policy edit cascade](/scenarios/cascade)), unless the creator extended that share directly.

**Addressing is distinct.** Alice addressing Bob at creation is her initial grant with per-recipient tiers and TTL. Bob sharing onward is bounded by his own; the two mechanisms have different authorization sources and never collapse into one.

## What Carol gets back

An inbox entry: item, note, the two paragraphs in the viewer. She can re-share inside those two paragraphs if her share's policy allows, and nothing outside them. When Bob's access ends or the share expires, the item shows as expired/revoked rather than silently vanishing.

## The three views

Architecture. One decider for all three paths:

<figure class="diagram-zoom">
  <img src="/scenarios/share-arch.svg" alt="Architecture: Bob shares through the server, getEffectiveAccess caps it, Carol licenses and leases through the lease gate">
  <figcaption>Derived and bounded: a share can never be broader than its source, recursively. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence. Ask small, get checked twice:

<figure class="diagram-zoom">
  <img src="/scenarios/share-seq.svg" alt="Sequence: Bob posts a snippet share, server caps by sharer's access, Carol licenses, lease enforces the range">
  <figcaption>Creation caps by the sharer; the lease re-enforces the range so a wider request cannot bypass it. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity. The caps in order:

<figure class="diagram-zoom">
  <img src="/scenarios/share-wf.svg" alt="Activity: select snippet, sharer rights gate, apply caps, share row, Carol leases within range">
  <figcaption>Whole-item sharing needs its own policy flag (`canShareWhole`); range sharing needs `canShare`. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Extension request](/scenarios/extend), [Architecture](/guide/architecture).
