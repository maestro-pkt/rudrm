# 8 · Extension request when access times out

<DiagramZoom />

Bob's window closes. **Shared with me** offers **Request extension**; Alice approves with a date on the **Requests** page — but only Bob's path moves. Everyone else's window stays exactly where it was.

## What Bob does

His addressed item's window has passed (or a share to him expired). He opens **Shared with me**, presses **Request extension**, optionally adds a message (max 500 chars), and waits. The creator hears about it live; so does he when she answers.

## Behind the scenes

**Only time-ended access qualifies.** `POST /api/extension-requests` (`server/server/api/extension-requests/index.post.ts:27-80`) refuses everything else: revoked shares (&quot;this share was revoked, not timed out&quot;), removed recipients, inactive items, and access that is still live (&quot;hasn't timed out&quot;, 409). One open request per person and item (a partial unique index catches races). The creator is pushed an SSE `extension-request` event; the nav badge counts pending requests live.

**Per-path approval.** The creator decides (`[id]/decide.post.ts`): approve with a date (1 minute to 1 year out), decline, or later **End now**. An approval moves only the requested path (`server/server/utils/extensions.ts`): a *recipient* approval extends Bob's addressed access only; a *share* approval moves only that share's `notAfter` — which may then run past the item's window. This per-path rule (T-22) replaced an earlier version where any approval extended every path Bob had. Decisions are conditional on the expected status (a second answer is a 409) and audited (`extension.requested/approved/declined/ended`).

**Where the end is read.** License and lease never read `content.notAfter` directly for a window check; they call `accessWindowEnd(item, user, access)` — max(item end, same-path extension). Clipping and re-sharing still use the item's own window: an extension is view-only. **End now** on a share sets its end back to now (never restores the item's end — the share had already timed out when asked for) and revokes Bob's live licenses if his access is over, with the usual SSE push.

## What Bob gets back

On approval: an `extension-decided` toast, and the item opens again until the approved date. On decline: a toast and nothing opens. If Alice later presses **End now**, his open view ends like a revocation.

## The three views

Architecture — the window lives per access path:

<figure class="diagram-zoom">
  <img src="/scenarios/extend-arch.svg" alt="Architecture: Bob requests, Alice decides, extension row recorded, accessWindowEnd feeds license and lease gates">
  <figcaption>The item's window is unchanged for everyone else; only the requester's path end moves. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — ask, decide, view again:

<figure class="diagram-zoom">
  <img src="/scenarios/extend-seq.svg" alt="Sequence: Bob requests an extension, creator notified by SSE, approves with a date, Bob notified, license and lease use the extended end">
  <figcaption>Nothing is granted until decided; the decision moves one path's end, not the item's. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — ask, decide, spend the approval by viewing:

<figure class="diagram-zoom">
  <img src="/scenarios/extend-wf.svg" alt="Activity: access timed out, request, pending, approve or decline, view again; End now closes it later">
  <figcaption>Decline is a real end state; End now re-closes an approval and revokes if access is over. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Sharing a snippet](/scenarios/share), [Print requests](/scenarios/print).
