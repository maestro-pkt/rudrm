# 5 · Request a print

<DiagramZoom />

Printing is off unless the item's tier rules say **Ask to print** (`canRequestPrint`). Bob, reading Alice's item, presses **Request print…** (or **Request print without watermark…** for a clean print), writes a justification, and Alice answers on the **Requests** page. An approval is spent by exactly one print.

## What Bob does

1. Opens the justification dialog (required, at most 500 characters) and submits.
2. Waits. He is told instantly when Alice decides — the viewer has an open `/api/events` stream.
3. If approved, presses Print. The browser's print preview shows the viewer only while the print runs.

## Behind the scenes

**Ask.** `POST /api/print-requests` (`server/server/api/print-requests/index.post.ts:27-67`) requires Bob's user certificate, an active item inside its window, effective access, and at least one of his allowed tiers with `canRequestPrint`. One open request per person, item and kind (a second is a 409). The row is inserted with a `print.requested` audit entry in one transaction, and the creator is pushed an SSE `print-request` event — her Requests badge updates live.

**Decide.** `POST /api/print-requests/:id/decide` (`server/server/api/print-requests/[id]/decide.post.ts:24-54`) answers only for the item's creator; anyone else gets 404, so request ids confirm nothing. Approve shows a &quot;Are you sure?&quot; for clean requests. The transition is conditional on `status=pending`, with a `print.approved`/`print.declined` audit row, and the requester is pushed `print-decided`. Approving a clean request does not itself print anything — it arms one spend.

**Spend.** `POST /api/print-requests/:id/use` (`server/server/api/print-requests/[id]/use.post.ts:25-47`) re-checks Bob's access, then atomically flips `approved → used` with a `print.used` audit row. A second spend is refused (409, &quot;this approval was already used&quot;). Only now may the viewer print: `@media print` hides the whole viewer unless `data-printing` is set, and that flag exists only while the approved print runs.

**Clean tiles.** For an approved clean print, the viewer refetches image tiles with `?clean=1`. `GET /api/segment/:id?clean=1` serves un-watermarked tiles only to the person who just spent a clean approval, inside a 2-minute window (`server/server/utils/print-requests.ts:25-40`, `CLEAN_WINDOW_MS`). The on-screen rendering stays watermarked throughout; only the printed page is clean.

**Decline.** The request ends as `declined`, Bob is told by the same SSE push, and nothing prints. He may ask again later — no open request blocks a fresh one. The creator never needs to accept print requests she does not want: the tier's `canRequestPrint` is the outer gate.

## What Bob gets back

- Pending: &quot;asked; waiting for the owner&quot; — a duplicate ask is a 409 with that message.
- Approved: a toast and a Print button; one print (watermarked, or clean if approved clean), then the approval is gone.
- Declined: a toast; no print path ever opened.

## The three views

Architecture — who may ask, who decides, what `?clean=1` unlocks:

<figure class="diagram-zoom">
  <img src="/scenarios/print-arch.svg" alt="Architecture: Bob to server, SSE to Alice, decide, viewer use then print, clean segment route to RustFS">
  <figcaption>The approval is a capability: named to one person, spent once, re-checked at spend time. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — ask, decide, spend:

<figure class="diagram-zoom">
  <img src="/scenarios/print-seq.svg" alt="Sequence: Bob requests, server checks and pushes to Alice, approve, push back, Bob spends, prints; decline branch shown">
  <figcaption>The decline branch is a first-class end state, not an error. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — two decisions and one spend:

<figure class="diagram-zoom">
  <img src="/scenarios/print-wf.svg" alt="Activity: request, allowed check, pending, approve or decline, spend approval, print once">
  <figcaption>Only the approve branch reaches the printer. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [creator and admin console (printing)](/guide/architecture), threat model in [Security](/security/threat-model).
