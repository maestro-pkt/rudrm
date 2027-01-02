# HTTP API reference

Every endpoint the server exposes: who may call it, what to send, and what comes back.
If you are new, read [Architecture](/guide/architecture) first. It shows the order these calls happen in.

The handlers live in `server/server/api/`. The file name is the route: `lease/[id]/font.get.ts` is `GET /api/lease/:id/font`.

## Before you call anything

### Who you are: the client certificate

There are no passwords, cookies or API keys. The TLS connection carries your **client certificate**, and the server maps it to a person.

| Caller              | How it proves identity                                               | Used by                                         |
| ------------------- | -------------------------------------------------------------------- | ----------------------------------------------- |
| **User**            | A client certificate enrolled for a person                           | Almost every route                              |
| **Admin**           | A user with the admin flag                                           | `/api/admin/*`                                  |
| **Device**          | A signature made with the device's ML-DSA key, sent in the JSON body | `/api/attest*`, `/api/enroll*`                  |
| **User and device** | Both of the above                                                    | `/api/clip/pending`, `redeem`, `read`, `lease`  |
| **Anyone**          | Nothing                                                              | `/`, `/api/session`, `/favicon.ico`, `/_nuxt/*` |

The server accepts only the hybrid post-quantum key exchange `X25519MLKEM768`. Older tools, including the `curl` shipped with Windows, cannot connect. Use `tests/manual/drm-client.mjs`, a command-line client for this API:

```sh
node tests/manual/drm-client.mjs help
```

### Rules that apply to every request

| Rule             | Detail                                                                        | Refused with |
| ---------------- | ----------------------------------------------------------------------------- | ------------ |
| Same origin      | A state-changing request from another website is refused.                     | 403          |
| JSON bodies      | A body must be `application/json`.                                            | 415          |
| `Content-Length` | Chunked bodies are refused.                                                   | 411          |
| Size             | 1 MB. `POST /api/content` and a draft update allow 48 MB, a leak trace 28 MB. | 413          |
| Rate             | See below. The reply carries `Retry-After`.                                   | 429          |

Rate limits are per certificate (per address on device-signed routes).

| Routes                                                                                                                                                                 | Burst | Per minute |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------- |
| license, lease, share, clip, recipient check, reading reports, attest, enroll, revoke, print and extension requests, annotations, `POST /api/me/certs`, content delete | 60    | 120        |
| `POST /api/content`                                                                                                                                                    | 10    | 20         |
| `GET /api/segment/:id`                                                                                                                                                 | 600   | 6000       |
| `GET /api/lease/:id/font`                                                                                                                                              | 10    | 60         |
| `POST /api/drafts`, and a draft update over 256 KB                                                                                                                     | 10    | 20         |
| Other `POST` routes under `/api/drafts/`                                                                                                                               | 120   | 600        |

### Error replies

Errors use the normal HTTP status with the reason in `statusMessage`.

| Status | Meaning                                                                                   |
| ------ | ----------------------------------------------------------------------------------------- |
| 400    | A field is missing or invalid, including a malformed id.                                  |
| 401    | No usable certificate or device signature; or the license or lease is revoked or expired. |
| 403    | You are known, but not allowed to do this.                                                |
| 404    | No such thing. Some routes also answer 404 for things that are not yours.                 |
| 409    | The action conflicts with the current state, for example answering a request twice.       |

### Words used below

- **Item**: one piece of protected content (text, image or document).
- **Segment**: one separately encrypted part of an item: a paragraph, a text block or a 512 px image tile.
- **Tier**: `"E"` (enforced, needs the agent) or `"D"` (deterrence, any browser).
- **License**: a signed statement that one person, with one certificate, may use one item on one tier.
- **Lease**: a short-lived delivery of the segment keys under a license.

## Session and events

| Route                      | Who                                 | Returns                                                                                                                                                                                                                                                                        |
| -------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/session`         | Anyone                              | `{ signedIn: true, outdated, email, userNumber, displayName, isAdmin, canCreate }`, or `signedIn: false` with the reason. `outdated` is true when your certificate's CA is being replaced.                                                                                     |
| `GET /api/fonts/:family`   | User                                | `sans`, `serif` or `mono`: the unscrambled DejaVu font (`font/ttf`) that the document editor uses, so its lines break where the viewer's do.                                                                                                                                   |
| `GET /api/me/certs`        | User                                | Your own certificates: `[{ subject, fingerprint, notAfter, state, current }]`. `current` marks the one this request used.                                                                                                                                                      |
| `POST /api/me/certs`       | User                                | `{ certificate }` (PEM, no private key): adds your replacement certificate, with the same checks as an admin's enrollment. Returns `{ fingerprint, subject, notAfter }`. 409 if it is already enrolled or your account is disabled; 429 if you added one in the last 24 hours. |
| `GET /api/whoami`          | User or enrolled device certificate | The certificate context: `hierarchy`, `fingerprint`, `ownerType`, `userId` or `deviceId`. A diagnostic.                                                                                                                                                                        |
| `GET /api/users/directory` | User                                | `[{ id, email, displayName, userNumber }]`: people who can receive content, not including you.                                                                                                                                                                                 |
| `GET /api/events`          | User                                | A server-sent event stream. 429 if you have too many open.                                                                                                                                                                                                                     |

`/api/events` sends `ready` first, then these events:

| Event               | Sent to                                                       | Data                                                                 |
| ------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------- |
| `revoke`            | The license holder                                            | `licenseId`, `contentId`                                             |
| `extension-request` | The item's creator                                            | `requestId`, `contentId`                                             |
| `extension-decided` | The requester                                                 | `requestId`, `contentId`, `status` (`approved`, `declined`, `ended`) |
| `print-request`     | The item's creator                                            | `requestId`, `contentId`                                             |
| `print-decided`     | The requester                                                 | `requestId`, `contentId`, `status`, `clean`                          |
| `new-content`       | A person something was just addressed to or shared with       | `contentId`                                                          |
| `first-opened`      | The item's creator, when a person opens it for the first time | `contentId`                                                          |
| `draft-invite`      | A person invited to a draft                                   | `draftId`                                                            |
| `draft`             | A draft's owner and co-writers                                | `draftId`, with what changed: see [Drafts](#drafts)                  |

Events live in the memory of one server process. A restart drops the stream and the client must reconnect.

## Integrating an editor or a script

The routes for sending content in and following it are also described in OpenAPI 3.1: `GET /api/openapi.json`, or the page `/api-docs` on your server. How to connect, with examples: [Scripts](/reference/scripting). AI assistants: [MCP server](/reference/mcp).

| Route                                             | Who                     | Body and reply                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/recipients/check`                      | User                    | `{ emails?, userNumbers? }`, 1 to 100 in all. Returns `{ results: [{ query, status }] }`, `status` one of `ok`, `unknown`, `cannot_receive`; an `ok` result also has `email`, `displayName`, `userNumber`.                                                                                                                                                              |
| `GET /api/groups`                                 | User                    | Your own groups: `[{ id, name, members: [{ email, displayName, userNumber, canReceive }] }]`.                                                                                                                                                                                                                                                                           |
| `POST /api/invitations`                           | User with **create**    | `{ email, contentId?, allowedTiers? }`: mail someone who has a certificate but no account, at a listed domain, and keep your item for them. Repeating it adds the item and renews; one mail per address per hour. Returns `{ id, email, expiresAt, status, contentIds, mailSent }`. 409 if they have an account or invitations are off, 502 if the mail server refuses. |
| `GET /api/invitations`                            | User                    | `{ enabled, domains, invitations }`. `?contentId=` for one item's; `?all=1` (administrators) for everyone's.                                                                                                                                                                                                                                                            |
| `DELETE /api/invitations/:id`                     | Sender or administrator | Cancel a waiting one.                                                                                                                                                                                                                                                                                                                                                   |
| `PUT /api/content/:id/body`                       | Creator                 | A new version: the content fields of `POST /api/content` (`contentType` unchanged; a document sent without `page` loses its page setup). See [Replacing content](#replacing-content). Returns `{ id, version, status, unchanged, segments, keptSegments, revokedLicenses, revokedShares }`. 409 if revoked or changed meanwhile.                                        |
| `POST /api/groups`                                | User with **create**    | `{ name, members? }`, `members` being email addresses of people who can receive (not yourself). 409 if you have the name. At most 100 groups of 500 people.                                                                                                                                                                                                             |
| `PATCH /api/groups/:id`, `DELETE /api/groups/:id` | Owner                   | Rename, replace `members`, or forget the group. Items already sent don't change. 404 for anyone else.                                                                                                                                                                                                                                                                   |

## Content

### `POST /api/content`

Creates an item: validates it, splits it into segments, encrypts each one and stores it. Needs a user whose **create** permission is on.

```json
{
  "title": "Board notes",
  "contentType": "text",
  "text": "First paragraph.\n\nSecond paragraph.",
  "notBefore": "2030-01-01T00:00:00Z",
  "notAfter": "2030-02-01T00:00:00Z",
  "leaseTtlDefaultSeconds": 600,
  "allowedTiers": ["D"],
  "policies": [{ "tier": "D", "canView": true, "canShare": true }],
  "recipients": [{ "email": "bob@rudrm.test", "allowedTiers": ["D"] }]
}
```

| Field                           | Required                    | Notes                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`                         | yes                         |                                                                                                                                                                                                                                                                                                                                                                                                 |
| `contentType`                   | yes                         | `text`, `image` or `document`                                                                                                                                                                                                                                                                                                                                                                   |
| `text` / `imageBase64` / `html` | one, matching `contentType` | Images inside `html` must be `data:` URLs.                                                                                                                                                                                                                                                                                                                                                      |
| `notBefore`, `notAfter`         | yes                         | The access window.                                                                                                                                                                                                                                                                                                                                                                              |
| `allowedTiers`                  | yes                         | Non-empty subset of `["E","D"]`.                                                                                                                                                                                                                                                                                                                                                                |
| `leaseTtlDefaultSeconds`        | no                          | 60 to 3600. Default 600.                                                                                                                                                                                                                                                                                                                                                                        |
| `maxOfflineGraceSeconds`        | no                          | Default 0.                                                                                                                                                                                                                                                                                                                                                                                      |
| `policies[]`                    | no                          | Per tier: `canView` (default true), `canClipWord`, `canClipPpt`, `canClipOutlook`, `canShare`, `canShareWhole`, `canRequestPrint` (default false), `canAnnotate` (default true). A tier with no policy row cannot be viewed.                                                                                                                                                                    |
| `recipients[]`                  | no                          | `email` (any case, each person once), `allowedTiers` (subset of the item's), `leaseTtlOverrideSeconds` (60 to 3600). Instead of `email`, `groupId` copies everyone on one of your groups into the item: a person also named by email keeps their own settings, and in two groups the first listed wins. Members who can't receive are left out and returned as `skipped: [{ email, groupId }]`. |
| `externalRef`                   | no                          | Your own reference, up to 200 characters, unique among your items. Repeating it returns the item already made, with `existing: true`.                                                                                                                                                                                                                                                           |
| `hold`                          | no                          | `true` creates a `draft` that only you can see. Release it with `PATCH` `status: "active"`, or on the item's page.                                                                                                                                                                                                                                                                              |
| `metadata[]`                    | no                          | `{ tag, value }` notes.                                                                                                                                                                                                                                                                                                                                                                         |

Returns `{ id, title, contentType, status, segments: [{ id, segmentIndex, kind, sizeBytes }], recipients }`.

Errors: 400 for invalid input; 403 without create permission; 413 over your item quota (`CONTENT_QUOTA_MAX_ITEMS`, default 1000) or storage quota (`CONTENT_QUOTA_MAX_BYTES`, default 10 GiB).

### Replacing content

`PUT /api/content/:id/body` keeps only the latest version; the old one can't be had back. The title, rules and recipients stay.

- Every open copy and Office clip of the item stops working, and waiting or unused print approvals are declined. Recipients are told, and see the item as new.
- A paragraph or picture that didn't change keeps its identity: annotations on it stay, and a share of it follows it to its new place. A share of paragraphs whose text changed, or that are no longer together, is revoked, and annotations on changed text are deleted.
- An email clip made before shows nothing; the sender copies it again. A reference to version 2 or later needs the current Outlook add-in and rudrm-agent.
- A leaked picture of the replaced version can no longer be [traced](/maintain/trace-a-leak): the original it is compared with is gone.
- Sending what the item already holds changes nothing (`unchanged: true`), so a retry is safe.

### Reading and changing items

| Route                             | Who                            | Notes                                                                                                                                                                                                                                                                                    |
| --------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/content`                | User                           | Items you created, or with `?externalRef=` the one with that reference. Paged. Each row has segment, recipient, live license and live share counts.                                                                                                                                      |
| `GET /api/content/received`       | User                           | Items addressed to you, with status (`active`, `not yet`, `closed`, `revoked`, `draft`) whether you can ask for an extension, and until when your annotations are kept (`annotationsKeptUntil`). Paged.                                                                                  |
| `GET /api/content/unopened-count` | User                           | `{ count }`: items you can open now and never have.                                                                                                                                                                                                                                      |
| `GET /api/content/:id`            | Anyone with access to the item | Metadata, policies, your tiers and the segment list. Never plaintext or keys. Snippet-share holders see only their segments.                                                                                                                                                             |
| `PATCH /api/content/:id`          | Creator                        | Edit `title`, window, lease TTL, tiers, `policies`, `recipients`, or `status` (`active`, `revoked`). Access, shares and clips that no longer fit, or whose right was turned off, are revoked. Returns `{ id, changed, status, revokedLicenses, revokedShares }`. 409 if already revoked. |
| `DELETE /api/content/:id`         | Creator                        | Removes the encrypted blobs and everyone's annotations, and revokes everything; the row stays for the audit log. Returns `{ id, deleted, revokedLicenses, revokedShares, blobsRemoved }`. 502 if blob removal failed: repeat the call.                                                   |
| `PUT /api/content/:id/position`   | Anyone with access to the item | `{ segmentIndex }`: remembers where you are in the item, returned as `position` by `GET /api/content/:id`. The viewer saves it as you scroll and opens there next time.                                                                                                                  |
| `GET /api/content/:id/access`     | Creator or admin               | Who holds licenses and shares, and whether each is live, expired or revoked.                                                                                                                                                                                                             |
| `GET /api/content/:id/readers`    | Creator                        | `{ tracking, readers }`: everyone addressed or shared to, opened or not, with `firstOpened`, `lastOpened`, `openCount`, `channels`, `printed`, `secondsViewed`, `partsSeen`, `partsTotal`.                                                                                               |
| `POST /api/content/:id/reading`   | Viewer, with a live lease      | `{ leaseId, seen: [{ segmentIndex, seconds }] }`: what has been on screen. Seconds are capped at the time since the last report. Returns `{ tracking, added }`.                                                                                                                          |

**Paging:** `?limit=1..100` (default 25) and `?offset=0..`. The reply is `{ rows, total }`.

## Licenses and leases

Viewing takes three steps: get a **license**, get a **lease** for its keys, fetch the **segments**.

### `POST /api/license`

```json
{ "contentId": "…", "tier": "D", "attestation": "…only for tier E…" }
```

Returns `{ licenseId, license, expiresAt, viewCode }`. `viewCode` is six random digits that the visible marks show beside the user number; don't log it. `license` is an ML-DSA-87 signed token bound to your certificate. `attestation` is the token from `POST /api/attest`.

Errors: 403 if the item is inactive, outside its window, not yours to view on that tier, or (tier E) the attestation is missing or wrong; 404 unknown item.

### `GET /api/license/signer`

Returns `{ certPem }`, the certificate that verifies license tokens.

### `POST /api/license/:id/revoke`

Creator or admin. Returns `{ licenseId, revoked: true }` and pushes a `revoke` event to the holder.

### `POST /api/lease`

```json
{
  "licenseId": "…",
  "clientKemPub": { "kty": "AKP", "alg": "ML-KEM-1024", "pub": "base64url…" },
  "segmentIds": ["…"],
  "previousLeaseId": "…optional, when renewing…",
  "deviceProof": {
    "deviceId": "…",
    "nonce": "…",
    "signature": "…",
    "tpmSignature": "…"
  }
}
```

`deviceProof` is required for tier E.

Returns:

```json
{
  "leaseId": "…",
  "kemCiphertext": "base64",
  "expiresAt": "…",
  "segments": [{ "segmentId": "…", "wrappedKey": "base64" }],
  "annotations": { "layerId": "…", "wrappedKey": "base64", "keptUntil": "…" }
}
```

`annotations` is there only on a browser lease, and only if you have [annotations](#annotations) on the item.

To open the keys: decapsulate `kemCiphertext` with your ML-KEM private key, derive an AES-256-GCM key with HKDF-SHA-384 (info: the lease id), then decrypt each `wrappedKey`. `tests/lib/drm.mjs` does this.

There is no renew route: call `POST /api/lease` again before `expiresAt`. Every call rechecks the license, window, tier, View right and share range. Tier D leases last at most 300 seconds.

Errors: 401 revoked, expired or bound to another certificate; 403 not yours, a segment outside your range, or a clip license used from a browser; 404 unknown license.

### `GET /api/segment/:id?leaseId=…`

Returns binary `application/octet-stream`: the segment encrypted with the key from your lease, laid out as `iv || tag || ciphertext`. The header `X-Segment-Kind` says what it is. Image tiles carry your visible watermark. Add `&clean=1` only after using an approved clean print.

Errors: 401 lease or license revoked or expired; 403 segment not in the lease, or no approved clean print; 404 unknown.

### `GET /api/lease/:id/font`

Returns `{ fontWoff2Base64, charMap }`: the scrambled font for this lease. The page shows text in scrambled code points that only this font draws correctly.

## Annotations

Your own notes and drawings on an item. No route returns anyone else's, not even to the creator or an administrator.

| Route                                | Who                                            | Notes                                                                                                                                                                                                                                   |
| ------------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/annotations?leaseId=…`     | Lease holder                                   | `{ layerId, blob }`. `blob` is base64 of `iv \|\| tag \|\| ciphertext` under the layer key from the lease: a JSON array of `{ id, rev, data }`. Both are `null` if you have none. Leaves out annotations on segments outside the lease. |
| `POST /api/annotations`              | Lease holder, where the tier has `canAnnotate` | `{ leaseId, put: [{ id, data }], remove: [{ id, rev }] }`. Returns `{ layerId, revs, keptUntil }`. You choose each `id` (a UUID). The last `put` wins. A `remove` with an old `rev` is ignored, so an edit beats a deletion.            |
| `DELETE /api/annotations/:contentId` | The author                                     | Deletes all of yours on the item. Needs no lease. Returns `{ deleted }`.                                                                                                                                                                |

`data` is one of the kinds in `server/shared/annotations.ts`: `mark`, `callout`, `note`, `ink`, `space` or `margins`. Places in it are a segment id and a character offset.

Saving is accepted for 2 minutes after the lease ends or the license is revoked. Reading is not.

Limits: 500 changes and 1 MB per call, 64 KB per annotation, and 5,000 annotations or 5 MB per item.

Errors: 400 malformed, or about a segment outside the lease; 401 lease or license over; 403 not yours, or annotating is off; 404 unknown lease, or the item is deleted; 413 too many annotations.

## Drafts

A draft is a document that invited people write together before it is protected. It is one
[Yjs](https://yjs.dev) document: the server merges and relays updates and never reads meaning into
them. **The server can read a draft**, unlike protected content
([threat model](/security/threat-model), T-50).

The **owner** created the draft; **members** are the people the owner invited. To anyone else a draft
doesn't exist (404). An invitation counts only while the person is active and may receive content.

| Route                                        | Who                                    | Body and reply                                                                                                                                                                                                           |
| -------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/drafts`                           | User whose **create** permission is on | `{ title }` (up to 200 characters; `Untitled draft` if empty). Returns `{ id }`.                                                                                                                                         |
| `GET /api/drafts`                            | User                                   | Drafts you own or were invited to, newest change first: `[{ id, title, updatedAt, owner, isOwner, unopened }]`.                                                                                                          |
| `GET /api/drafts/unopened-count`             | User                                   | `{ count }`: drafts you were invited to and haven't opened.                                                                                                                                                              |
| `GET /api/drafts/:id`                        | Owner and members                      | `{ id, title, isOwner, members: [{ userId, email, displayName }], state }`. `state` is the merged Yjs update in base64, empty for a new draft.                                                                           |
| `DELETE /api/drafts/:id`                     | Owner                                  | Deletes the draft. Returns `{ deleted }`.                                                                                                                                                                                |
| `POST /api/drafts/:id/updates`               | Owner and members                      | `{ client, update?, awareness?, title? }`. `client` is your Yjs client id, `update` a base64 Yjs update to merge, `awareness` your cursor position, under 10,000 characters, passed on but not stored. Returns `{ ok }`. |
| `POST /api/drafts/:id/members`               | Owner                                  | `{ email }`. Returns `{ userId }`. 400 if you can't invite that person.                                                                                                                                                  |
| `DELETE /api/drafts/:id/members/:userId`     | Owner                                  | Removes a co-writer, who is out at once. Returns `{ removed }`.                                                                                                                                                          |
| `GET /api/drafts/:id/comments`               | Owner and members                      | `[{ id, threadId, author, text, resolved, mine, createdAt }]`, oldest first.                                                                                                                                             |
| `POST /api/drafts/:id/comments`              | Owner and members                      | `{ threadId, text }`: starts or answers a thread. `threadId` is a UUID you choose; `text` is 1 to 2,000 characters. Returns `{ id }`.                                                                                    |
| `PATCH /api/drafts/:id/comments/:threadId`   | Owner and members                      | `{ resolved }`: resolves or reopens the whole thread.                                                                                                                                                                    |
| `DELETE /api/drafts/:id/comments/:commentId` | Its author or the draft's owner        | Removes one comment. Returns `{ deleted }`.                                                                                                                                                                              |

A `draft` event on [`/api/events`](#session-and-events) always has `draftId`, plus one of:

| Field                                  | Meaning                                                        |
| -------------------------------------- | -------------------------------------------------------------- |
| `client`, with `update` or `awareness` | Someone's change or cursor. Ignore it if `client` is your own. |
| `reload: true`                         | The update was over 256 KB: read the draft again.              |
| `comments: true`                       | Comments changed: read them again.                             |
| `gone: true`                           | The draft was deleted, or you were removed.                    |

Limits, each answered with 413:

| Limit                              | Value |
| ---------------------------------- | ----- |
| Drafts per owner                   | 50    |
| Co-writers per draft               | 20    |
| Comments per draft                 | 500   |
| Size of a draft, pictures included | 48 MB |

## Sharing

A **share** is a recipient passing on access they already have. It can never be wider than theirs.

| Route                        | Who                                        | Body and reply                                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/share`            | User with access and a share right         | `{ contentId, sharedToEmail, tier, range?, contextNote? }`. `range` is `{ "kind": "whole" }` (default) or `{ "kind": "range", "startIndex": 0, "endIndex": 1 }`. Returns `{ shareId, sharedTo, tier, range, notAfter }`. |
| `POST /api/share/:id/revoke` | The sharer, the item's creator or an admin | Returns `{ shareId, revoked, revokedLicenses, revokedShares }`. Shares made from this one fall with it.                                                                                                                  |
| `GET /api/shares/inbox`      | User                                       | Shares to you, with status `active`, `expired` or `revoked`. Paged.                                                                                                                                                      |

## Requests to the creator

Both kinds land on the creator's **Requests** page.

### Extensions: more time after access ran out

| Route                                       | Who                       | Body and reply                                                                                                                                                     |
| ------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/extension-requests`              | Recipient or share holder | `{ contentId, shareId?, message? }`. Returns `{ requestId, kind, status, createdAt }`. 409 if access has not run out or you already asked.                         |
| `GET /api/extension-requests`               | User                      | Requests to you and requests from you (newest 200 each).                                                                                                           |
| `POST /api/extension-requests/:id/decide`   | Creator                   | `{ decision: "approve" \| "decline" \| "end", until? }`. `until` is required to approve, from one minute to one year ahead. `end` stops an approved extension now. |
| `GET /api/extension-requests/pending-count` | User                      | `{ pending }`: extension and print requests waiting for you.                                                                                                       |

### Printing

| Route                                 | Who                                  | Body and reply                                                                                                                                                 |
| ------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/print-requests`            | Viewer, where the tier allows asking | `{ contentId, justification, clean? }`. `clean: true` asks for no visible watermark; the hidden mark stays. Returns `{ requestId, clean, status, createdAt }`. |
| `GET /api/print-requests`             | User                                 | `{ incoming, outgoing }`. Optional `?contentId=`.                                                                                                              |
| `POST /api/print-requests/:id/decide` | Creator                              | `{ decision: "approve" \| "decline" }`.                                                                                                                        |
| `POST /api/print-requests/:id/use`    | Requester                            | Spends the approval. Returns `{ requestId, clean }`. One approval is one print: a second call answers 409.                                                     |

## Office clips

A clip moves protected text and pictures into Word or PowerPoint, where the browser asks for a **grant** and the agent redeems it, or into an email, which carries only a **reference** that each reader's agent opens.

### `POST /api/clip` (user)

```json
{
  "contentId": "…",
  "tier": "D",
  "targetApp": "word",
  "range": {
    "kind": "range",
    "startIndex": 0,
    "endIndex": 2,
    "startOffset": 5,
    "endOffset": 40
  }
}
```

`range` defaults to the whole item. The offsets are optional, given together, and count UTF-16 units in the first and last segment. Returns `{ grantId, grant, expiresAt }`; the grant works once, within 10 minutes. A clip holds at most 10 pictures and 25 MB of tiles (413).

With `"targetApp": "outlook"` there is no grant: the reply is `{ ref }`, either `<contentId>:whole` or `<contentId>:<start>[+<offset>]-<end>[+<offset>]`. It is public and holds no content; the tier needs `canClipOutlook`.

### Agent routes (user certificate **and** device signature)

Each body also carries `{ deviceId, nonce, signature, tpmSignature? }`. Get the nonce from `POST /api/attest/nonce`.

| Route                    | Extra body              | Signed purpose                      | Returns                                                                                                                                       |
| ------------------------ | ----------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/clip/pending` | `targetApp`             | `clip-pending\n<app>`               | `{ grants }` waiting for this person.                                                                                                         |
| `POST /api/clip/redeem`  | `grantId`               | `clip-redeem\n<grantId>`            | `{ grantId, licenseId, license, contentId, title, tier, targetApp, expiresAt, segments }`                                                     |
| `POST /api/clip/read`    | `ref`                   | `clip-read\n<ref>`                  | What `redeem` returns, for this reader: they need access, the window, a tier of theirs with `canClipOutlook`, and the range inside any share. |
| `POST /api/clip/lease`   | the `/api/lease` fields | `clip-lease\n<licenseId>\n<digest>` | A lease plus `trim` (the snippet offsets, or `null`). 403 once the policy no longer allows clipping to that app.                              |

The digest covers the ML-KEM key, segment ids and previous lease id: see `leaseRequestDigest` in `server/server/utils/device-auth.ts`. Only the device that redeemed a grant can lease it.

## Devices

A device is a machine running the agent. It has no TLS certificate, so these routes take no client certificate and check signatures instead.

### Attestation (proving an enrolled machine)

| Route                    | Body                                                                                                                                      | Returns                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/attest/nonce` | `{ deviceId }`                                                                                                                            | `{ nonce }`, single use, 60 seconds.                                                                                             |
| `POST /api/attest`       | `{ deviceId, nonce, signature, tpmSignature? }`                                                                                           | `{ attested, deviceId, verifiedAt, attestationToken, attestationExpiresAt, attestationTtlSeconds }`                              |
| `POST /api/attest/boot`  | `{ deviceId, nonce, signature, tpmSignature, quote, log }`: the PC's boot log and a TPM quote. Sent by the device service, not by people. | `{ recorded: true, reasons }`; `reasons` lists what was wrong with the boot. 400 if the log is missing, too large or unreadable. |

Errors: 401 bad or reused nonce, bad signature, inactive device, unverified TPM, or an overdue machine certificate; 404 unknown device.

### Enrollment (a new machine)

| Route                        | Body                                                                                   | Returns                                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `POST /api/enroll/nonce`     | `{ mlDsaSpki }`                                                                        | `{ nonce }`                                                                                                          |
| `POST /api/enroll/challenge` | `{ ekChain, akPublic }`                                                                | `{ challengeId, credential, encryptedSecret }`, or `{ reason }` if the TPM cannot be verified or attestation is off. |
| `POST /api/enroll`           | `{ mlDsaSpki, tpmSpki, name, nonce, signature, tpmSignature, machine?, attestation? }` | `{ status: "enrolled", deviceId }`, `{ status: "pending", code, reason }` or `{ status: "rejected" }`                |

A valid company machine certificate enrolls at once. Otherwise the request waits for an admin, identified by `code`. TPM attestation is set by `DEVICE_ATTESTATION` ([design](/history/tpm-attestation-design)); the device service sends it.

## Admin

All need an admin's user certificate; anyone else gets 403.

### People

| Route                             | Body and reply                                                                                                                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/admin/users`            | Everyone, with their certificates.                                                                                                                                                                 |
| `POST /api/admin/users`           | `{ email, displayName, canCreate?, canReceive?, isAdmin? }`. Returns the person and `portalUrl` (`PKI_PORTAL_URL`, or null), where their certificate is issued. 409 if the email exists.           |
| `PATCH /api/admin/users/:id`      | `{ status?, canCreate?, canReceive?, isAdmin? }`. You cannot disable or demote yourself.                                                                                                           |
| `DELETE /api/admin/users/:id`     | Disables, removes roles, revokes certificates and licenses. Returns `{ id, status, revokedCerts, revokedLicenses, portalUrl }`.                                                                    |
| `POST /api/admin/users/:id/certs` | `{ certificate }` (PEM, no private key). It must be from our CA, name the person's email, be in date and not revoked.                                                                              |
| `GET /api/admin/rekey`            | For each user CA being replaced, `{ issuer, moved, waiting }`: how many active people have added a certificate from the new one, and the email addresses of those who haven't. Empty when none is. |

### Devices

| Route                                            | Body and reply                                                                |
| ------------------------------------------------ | ----------------------------------------------------------------------------- |
| `GET /api/admin/devices`                         | `{ attestation, pending, devices }`.                                          |
| `POST /api/admin/device-enrollments/:id/approve` | Admits a waiting machine. Returns `{ deviceId }`.                             |
| `POST /api/admin/device-enrollments/:id/reject`  | Returns `{ ok: true }`.                                                       |
| `POST /api/admin/devices/:id/retire`             | Revokes the machine and its licenses. 409 if already retired.                 |
| `POST /api/admin/devices/:id/exempt`             | Lets an active, unverified machine through when TPM verification is required. |

### Leak tracing

See [Trace a leak](/maintain/trace-a-leak).

| Route                         | Body and result                                                                                                                                                                                                                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/admin/leaks/items`  | `?q=` (part of a title), `?limit=`, `?offset=`. Returns `{ rows: [{ id, title, createdAt, creator }] }`.                                                                                                                                                                                                       |
| `POST /api/admin/leaks/trace` | `{ imageBase64, contentId?, crop? }`. PNG, JPEG or WebP, up to 20 MB; `crop` is `{ left, top, width, height }` in shares of the picture, 0 to 1. Returns `{ verdict, person, altered, item, otherItem, openedAt, hidden, morse, sides, suggestions }`. 429 while another trace runs, 504 if it takes too long. |

### Audit and revocations

| Route                         | Returns                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `GET /api/admin/revocations`  | What was revoked, by whom and why.                                                   |
| `GET /api/admin/audit`        | `{ rows, nextBefore }`. `?limit=` (default 50) and `?before=<id>` page backwards.    |
| `GET /api/admin/audit/verify` | Walks the hash chain: `ok`, `rowsChecked`, and on failure `brokenAtId` and `reason`. |
