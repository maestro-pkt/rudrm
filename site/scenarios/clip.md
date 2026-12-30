# 4 · Clip a snippet to Word or PowerPoint

<DiagramZoom />

Bob is reading Alice's item in the viewer (Tier D or Tier E) and selects a paragraph, or takes the whole item. He chooses **Copy to…** → **Word** or **PowerPoint**. The snippet lands in Office as a locked, renewable, capture-excluded region; the saved file never contains plaintext.

Word and PowerPoint share the entire server flow. They differ only in the policy flag checked (`canClipWord` / `canClipPpt`), the target noted on the grant, and how the add-in renders pictures. Word embeds them as XML. PowerPoint drops a temp file that is zeroed and deleted at once (threat model T-29).

## What Bob does

1. In the viewer, selects text (Chromium `ShadowRoot.getSelection()`), or presses Copy for the whole item. A snippet carries UTF-16 offsets into its first/last segment.
2. In the add-in pane (**Authorized clips**), sees the new grant, and inserts it. Already-clipped regions in the file can be inserted again without a new grant.

## Behind the scenes

**Grant (viewer → server).** `POST /api/clip` (`server/server/api/clip.post.ts`) runs the full policy check: effective access, tier available, the tier's `canClipWord`/`canClipPpt`, share range, and picture limits (at most 10 pictures, 25 MB of tiles). It then issues an ML-DSA-signed, single-use **ClipGrant** bound to Bob's certificate (`cnf.x5t#S256`), redeemable for 10 minutes and never past his own access end. No keys and no plaintext move here; the grant is only a hand-off token. A `clip.granted` audit row commits with the grant row.

**Redeem (agent → server).** The pipe server (`\\.\pipe\rudrm-agent.&lt;USERNAME&gt;`, owner-only DACL, Word, PowerPoint and Outlook only unless `--allow-any-client`) lists pending grants and redeems the chosen one. Redeeming takes **two identities** (`server/server/utils/clip-caller.ts`): Bob's person certificate from the Windows store (non-exportable key, signed through CNG) and the enrolled device's signature over `clip-redeem\n&lt;grantId&gt;`. `POST /api/clip/redeem` (`server/server/api/clip/redeem.post.ts`):

- atomically claims the grant (conditional UPDATE; two redemptions cannot both win) and records `redeemedByDeviceId`;
- **re-runs the policy check**. Access may have changed since the grant was issued;
- issues a clip license bound to both identities (`cnf.x5t#S256` person, `cnf[dev#S256]` device) and returns segment ciphertext, with picture tiles watermarked with the clipper's email address, the time and the license ID, and re-encrypted under the same DEKs. DEKs come later, per lease.

**Lease + decrypt (agent-local).** `POST /api/clip/lease` goes through the same `issueLease` as the browser (`server/server/utils/lease-core.ts`), device-signed with a `clip-lease` purpose digest, refused on the browser channel, and range-bound to what was clipped. The agent decapsulates, HKDFs, decrypts, applies the snippet trim (`agent/src/clip.rs`), and drops every key before returning plaintext over the named pipe. Rich text keeps bold/italic/underline/strike/code by character; headings and lists are laid out by `RichLayout.cs`. Pictures are stitched back together by `PictureStitcher.cs`.

**In Office.** The add-in renders into a locked content control (Word) or tagged shapes (PowerPoint, movable/resizable since 2026-12-10, text editing still refused). It stores a key-free package in CustomXMLPart / shape tags, renews its lease at 80% of TTL, and reverts to a placeholder if renewal fails. Saving replaces Word's save with strip–save–restore: regions are stripped synchronously before the file is written and restored after, so no plaintext is ever on disk in the .docx/.pptx. The add-in itself calls `SetWindowDisplayAffinity` on Office's own windows: the only process that can.

## What Bob gets back

A region he can read and move (PowerPoint) but not edit or copy out of, that renews silently while his license lives, blanks itself when it lapses or is revoked, and disappears from the saved file. If the policy said no, the viewer button was disabled and the grant request is refused with 403, checked twice (grant and redeem) because access can change in between.

## The three views

Architecture. Office never talks to the server:

<figure class="diagram-zoom">
  <img src="/scenarios/clip-arch.svg" alt="Architecture: viewer to server for the grant; Word and PowerPoint add-ins to the pipe server; agent to device service and server; RustFS blobs">
  <figcaption>The agent is the only bridge, and it holds every key only for the duration of one `open` call. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence. Grant, redeem, lease, render:

<figure class="diagram-zoom">
  <img src="/scenarios/clip-seq.svg" alt="Sequence: viewer asks for a clip, server grants, add-in lists pending via pipe, agent signs and redeems, leases, decrypts, returns region">
  <figcaption>The grant moves no keys. Redeem is where ciphertext first leaves the server, and it re-checks everything. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity. Five handoffs:

<figure class="diagram-zoom">
  <img src="/scenarios/clip-wf.svg" alt="Activity: select snippet, grant issued, pending list, redeem, lease keys, decrypt and trim, locked region">
  <figcaption>Word vs PowerPoint is one flag on the grant and one render path in the add-in; the server flow is identical. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Word and PowerPoint add-ins](/install/office-addins), [rich content into Office (design)](/history/rich-clip-design).
