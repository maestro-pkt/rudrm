# 9 · Policy edit cascade

<DiagramZoom />

Alice edits an item — turns off a right such as View or **Copy to Word**, drops a tier, or un-addresses Bob. The change must take effect everywhere at once: downstream shares die, live licenses are revoked, open viewers blank. This scenario is that cascade.

## What Alice does

On the item page she edits the window, tier rights, or the recipients table and saves. (Window and TTL edits behave differently from rights edits — see below.)

## Behind the scenes

**Validate like creation.** `PATCH /api/content/:id` (`server/server/api/content/[id].patch.ts:1-20`) is creator-only, refuses revoked items (409), and validates the merged result with the creation rules: window/TTL ranges, no unknown fields, recipients' tiers within the item's superset. `policies` and `recipients`, when given, replace the whole set. The write and its audit row commit in one transaction.

**Reconcile after commit.** Every policy, addressing, or status change then calls `reconcileContentAccess` (`server/server/utils/revoke.ts`) — the single place revocation happens, so routes never revoke by hand:

1. **Shares to a fixed point.** A share lasts only while its sharer could make it again: they still hold the tier, over at least that range and time, and the tier still allows that kind of sharing (selection or whole item). Turning a sharing right off therefore ends the shares recipients made with it. The creator's own shares stay, because that right is about what others may pass on. Removing a recipient revokes the shares they made; revoking those can orphan shares made from them, so the loop repeats until stable. One exception: a share the creator extended via an approved extension request is now the creator's own grant and no longer hangs on its sharer.
2. **Live licenses.** Each live license is re-checked against its holder's current access and tier, and against the right it uses: View for every license, plus the app's own right for a clip. Turning off **Copy to Word** revokes the Word clips and leaves PowerPoint clips and open views alone.
3. Each revocation gets the standard treatment — `revocations` row, audit entry, SSE push after commit — exactly like a manual revoke.

**What does not need the cascade.** Window and TTL edits revoke nothing; they apply from the next lease, because `issueLease` re-reads tier, TTL, and window fresh from the database on every call (`server/server/utils/lease-core.ts`). View and a clip's app right are re-read there too. Revoking here is what makes rights edits *immediate*; the lease gate is what makes them *certain*.

**Delete is the extreme case.** `DELETE /api/content/:id` tombstones the item first (status revoked, `deleted_at` set — the audit chain points at the row), then reconciles, then removes the encrypted blobs from RustFS idempotently (502 + retry if the store hiccups).

## What holders get back

Anyone who lost access sees their open view end on the SSE push; their next license or lease attempt is refused from current database state, push or no push. Anyone who kept access notices nothing. A clip in Word or PowerPoint gets no push: it goes blank when its next renewal is refused, at 80% of the lease.

Before 2026-12-23 only people and tiers were reconciled, so turning a right off left existing clips and shares working. Edits made before that upgrade are applied the next time the item is saved.

## The three views

Architecture — one reconciler owns revocation:

<figure class="diagram-zoom">
  <img src="/scenarios/cascade-arch.svg" alt="Architecture: Alice edits via PATCH, reconcileContentAccess revokes shares then licenses, holders are pushed">
  <figcaption>Never revoke by hand in a route: every path funnels through `utils/revoke.ts`. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — validate, commit, cascade:

<figure class="diagram-zoom">
  <img src="/scenarios/cascade-seq.svg" alt="Sequence: PATCH validates and commits, reconcile revokes impossible shares to a fixed point, then licenses, then pushes">
  <figcaption>Shares first (fixed point), then licenses — a share of a share dies with its source. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — the decision path:

<figure class="diagram-zoom">
  <img src="/scenarios/cascade-wf.svg" alt="Activity: edit, validate merged state, commit with audit, revoke shares, revoke licenses, holders blank now">
  <figcaption>Window/TTL edits skip the cascade and land at the next lease instead. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Revocation while reading](/scenarios/revoke), [Sharing a snippet](/scenarios/share).
