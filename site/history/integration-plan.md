# Integration API (OpenAPI), read receipts and a creator MCP

Plan approved 2026-12-31. Built: phases 0 to 4, 6, 7, 8 and 10. Not yet built: phases 5 ([design](./integration-oauth-design), waiting for review), 9 ([Windows directions](./word-send-directions)) and 11.

## Context

Phases 6–9 add groups, invitations, new versions and a Word send button. They build on phase 1 and don't need phase 5. Phases 10–11 extend the MCP.

External editors and scripts should be able to send content into RUDRM, set its rules and address it, check whether a person can be addressed, and learn who has read it.

**API or MCP?** API first, described with OpenAPI, then a thin creator-only MCP over it.

Decided with the user:
- Phases 0–1: people's keys are exportable (the portal's `.p12`), and they authenticate over the web with scripts they write. **`rudrm-agent` is not used as a connector.**
- "Read" means actual reading (parts seen, time), on top of opened or not.
- Phase 5, a server system acting for people: standard **OAuth 2**, where an admin approves the service and then each user authorizes it. It was design only; phase 11 needs it built, so it is implemented just before phase 11.

**What exists already:** `POST /api/content` creates, sets rules and addresses; `PATCH /api/content/:id` changes rules and recipients or revokes; `GET /api/content/:id/access` lists licenses and shares; `GET /api/users/directory` lists people who can receive. Authentication is the client certificate (mTLS), so scripts need no new login.

## Phase 0: scripts and OpenAPI

- **OpenAPI 3.1** file, hand-written, at `server/openapi/openapi.yaml`, covering the integration routes (content, recipient check, readers, directory, session), with schemas, errors and the `mutualTLS` security scheme.
  - Served at `GET /api/openapi.json`, plus a self-hosted Swagger UI page (no CDN; check it under `middleware/csp.ts`). Also published in the docs site.
  - A contract test validates real responses against it, so it can't drift. Every later phase adds its routes to it.
  - The app's internal routes (leases, segments, devices, admin) stay in `site/reference/api.md` only.
- **Script guide** `site/reference/scripting.md`, with tested examples in `examples/` (curl, Python, Node):
  - Needs OpenSSL 3.5+ (the server accepts only `X25519MLKEM768`). The Windows built-in TLS stack and the `curl` shipped with Windows can't connect.
  - How to turn the `.p12` into PEM where the tool needs it, and keeping that key file private (owner-only, passphrase).
  - Send JSON, and no `Origin` header (`middleware/cross-site.ts`).

## Phase 1: recipient check and safe submission

- `POST /api/recipients/check` `{ emails?, userNumbers? }` (max 100) returns `{ query, status: "ok" | "unknown" | "cannot_receive" }`, with email, name and number when `ok`. Rate limited in `middleware/rate-limit.ts`.
- One resolver in `utils/recipients.ts` (reusing `canBeAddressed`), used by the check, `content.post.ts` and `content/[id].patch.ts`. It lowercases emails and refuses duplicates; today only PATCH does.
- `externalRef` (unique per creator) on `POST /api/content`: a retry returns the existing item. `GET /api/content?externalRef=` finds it.
- `hold: true` creates the item as `draft` (`license.post.ts` already refuses it). The creator releases it in the console or with `PATCH status:"active"`; PATCH then sends `new-content` to every recipient. Add a Release button to `content/[id].vue`.

## Phase 2: opened or not

- `GET /api/content/:id/readers`, creator only: one row per addressed or shared-to person, including those who never opened it, with via, first and last opened, count, channel (viewer, Word, PowerPoint, Outlook) and printed. Built from `licenses`, `clip_grants`, `shares`, `content_recipients` and used `print_requests`.
- "Who has read it" table on `content/[id].vue`, and a `first-opened` event to the creator.

## Phase 3: actual reading

- New table `reading_activity` (content, user, segment index, seconds, first and last seen).
- `POST /api/content/:id/reading` `{ leaseId, seen: [{ segmentIndex, seconds }] }`, checked with `utils/live-lease.ts`: only leased segments count, seconds capped at real elapsed time.
- `app/pages/viewer/[id].vue` reports about every 15 s while visible and focused, reusing the block list behind `savePlace`.
- `readers` adds `secondsViewed`, `partsSeen`, `partsTotal`.
- The reader is told the sender can see this; `READ_TRACKING=off` disables it. Deleted with the item, purged after a retention period.
- Stated limits: reported by the reader's browser, so it can be faked; "seen" isn't "understood"; Office and Outlook give only "opened".

## Phase 4: creator MCP

- A small Node package `mcp/` (stdio), calling the API with the person's `.p12` or PEM (path and passphrase from the environment). Needs Node 24.7+; any OS.
- Tools: `check_recipients`, `submit_document`, `list_my_items`, `who_has_read`, `set_recipients`, `revoke_item`. No delete, and **no license, lease, segment or clip calls**: it never reads protected content.
- `submit_document` takes a file path by preference, so the text need not pass through the model. It holds by default, and a person releases it.
- Docs say that titles, names, emails and reading figures go to the AI provider. A script or MCP holding the key can do anything the person can.

## Phase 5: external services acting for users, with OAuth 2

Write the design first; build it before phase 11.

`site/history/integration-oauth-design.md`. RUDRM is the authorization server and the resource server.

- **Register and approve:** a service has its own certificate from a user CA, enrolled as a `service` owner that never maps to a person. An admin registers it (Admin → Services) with exact redirect addresses and the most it may ask for: scopes `recipients:check`, `content:submit`, `content:change`, `content:revoke`, `readers:read`. No scope reads protected content.
- **User authorization:** authorization code flow with PKCE (S256). `GET /oauth/authorize` shows a consent page to the person signed in with their own certificate; they allow some or all scopes until a date. The reply returns `code`, `state` and `iss` (RFC 9207). Codes are single use and short lived.
- **Tokens:** `POST /oauth/token` with mutual TLS client authentication (RFC 8705). Access and refresh tokens are opaque, stored hashed and bound to the service's certificate. Refresh tokens rotate, and reuse ends the grant.
- **Each call:** `Authorization: Bearer` plus the service certificate. The server checks the binding, the grant, admin approval, scope and that the user is active, so withdrawal is immediate. The service never gets more than the user's own rights.
- **Standard extras:** metadata (RFC 8414) and token revocation (RFC 7009). OpenAPI adds an `oauth2` security scheme beside `mutualTLS`.
- **Ending:** the admin disabling the service, the user withdrawing on "Connected services", or the user being removed. Audit records both the service and the user.
- **Changes to existing defenses:**
  - `middleware/cross-site.ts` accepts form bodies on the exact token and revocation paths only; both refuse any caller that isn't a registered service.
  - `middleware/mtls.ts` lets a service certificate reach only those paths, the metadata and the integration routes with a valid token.
  - Consent is a same-origin JSON POST, and the page can't be framed.

The design also settles: items held by default, webhooks, and whether a redirect-free flow (CIBA) is needed for services with no browser step.

## Phase 6: groups as recipients

Personal lists, copied at the time of sending.

- Tables `recipient_groups` (owner) and `recipient_group_members`. `GET/POST/PATCH/DELETE /api/groups`, visible only to the owner.
- `recipients` on create and PATCH also takes `{ groupId, allowedTiers }`. The server expands it into ordinary `content_recipients` rows through the phase 1 resolver, so `utils/access.ts` is unchanged. Later changes to a group don't touch old items.
- Members who can't receive are skipped and listed in the reply. A person named directly wins over the group's settings.
- UI: manage groups and pick one in `components/RecipientsEditor.vue`.

## Phase 7: inviting an unknown address

Automatic enrollment for allowed domains, with an email from RUDRM.

- `POST /api/invitations` `{ email, contentId?, allowedTiers? }`, for people with create permission, only to domains the admin lists (`INVITE_DOMAINS`, empty means off). Capped and rate limited.
- Table `invitations` with the items waiting for that person. It expires.
- RUDRM emails the portal link (`SMTP_URL`, `MAIL_FROM`). The mail names the sender, never the item's title or content.
- On the first visit with a user-CA certificate for that address, create the person (receive only), enroll the certificate and add the waiting recipient rows, re-checking the sender's rights. Generalize `utils/demo-enroll.ts`, which `middleware/mtls.ts` already calls.
- **Precondition:** the CA must issue a certificate for an address only to its owner. Confirm this for the RUDRM PKI portal before building.
- Admin sees and cancels invitations; each step is audited. A removed (disabled) person is never re-enrolled.

**Settled 2026-12-31:** getting a certificate is separate from using RUDRM, and every user is
expected to have one already. So the invitation links to RUDRM, not to the PKI portal, and RUDRM
sends it itself (nodemailer). Built that way; where the text above says "portal link", read this.

## Phase 8: a new version of an item

Latest only.

- `PUT /api/content/:id/body` (creator), same body fields and limits as create. `content.version` counts up. Rules and recipients stay.
- Segments are written, then swapped in one transaction; old blobs are deleted. An unchanged segment keeps its row, so annotations and shares on it survive.
- Revoke live licenses, clips and print approvals (`utils/revoke.ts`), and notify recipients. Old reading figures are marked with their version.
- Drop selected-paragraph shares and private annotations whose text changed; tell the creator how many shares.
- **Email clip references point at paragraph numbers** (`utils/clip-ref.ts`), so they must carry the version. An old reference shows nothing rather than different text.
- A leaked picture from a replaced version can no longer be matched, as its original is gone. Say so before replacing.

## Phase 9: "Send to RUDRM" in Word

- A ribbon button in `office-addin/Rudrm.Word` sends the open document as a **held** item, then opens its console page to set rules and people and release it.
- This goes through `rudrm-agent`'s existing pipe (new `submit` op), because the add-in runs on .NET 4.8, which can't make the post-quantum connection. It is the add-in's existing path, not a connector for outside editors.
- A converter in `Rudrm.Office.Core` turns Word's XML into the HTML `utils/document.ts` accepts (the reverse of `RegionXml.cs`), and lists what it drops before sending.
- **Refuse a document that contains a RUDRM clip region**, so protected content can't be re-sent under a new owner.
- Tell the sender the Word file itself stays unprotected.

## Phase 10: MCP tools for phases 6–8

Extend `mcp/` once those routes exist: `list_groups`, `manage_group`, address a group, `invite_person`, `replace_content`.
- `invite_person` sends email, and `replace_content` revokes open copies. Both say so in their description, so the client's permission prompt is meaningful.
- Replacing takes a file path, like submitting.

## Phase 11: remote MCP server with OAuth

A hosted MCP endpoint that AI services connect to, with the same tools and the same rule: no protected content.

- **Needs phase 5 built**, so phase 5 goes from design only to implemented before this phase.
- Each AI service is a registered service: an admin approves it, then each user consents (phase 5). A tool call can't exceed the scopes allowed.
- Follow the MCP authorization spec current at build time (OAuth based, with protected resource metadata, RFC 9728).
- Items submitted this way are always held. `invite_person`, `replace_content` and revocation need their own scopes.
- **Check first:** RUDRM requires `X25519MLKEM768` and, in phase 5, a client certificate from the service. Confirm that the intended AI services can do both. Hosted ones may not, and relaxing either rule would be a separate decision for you, not part of this phase.

## Docs and threat model

- `site/reference/api.md`; threat model T-54 (reading data: staff monitoring, fakeable) T-56 (invitations: enrollment rests on the CA checking the address; mail abuse), T-57 (replacing content: stale copies and references), and T-55 (exported keys in scripts and MCP: file theft, prompt injection, metadata to the provider). The phase 5 design lists its own OAuth threats (redirects, code and token theft, consent phishing).
- New rows in `site/verify/test-plan.md`, a diagram in `site/public/message-flows.html`, and `CLAUDE.md`.

## Verification

- `tests/api/p23-integration.test.ts`: recipient statuses and limits; retried `externalRef`; held item refused then released; readers for unopened, opened, shared and clip cases; non-creator 403; reading refused without a live lease or outside it; seconds capped; tracking off stores nothing.
- OpenAPI contract test: the file is valid and responses match it.
- Run each script example against the test stack, including a `.p12` issued the way the portal issues it.
- Phase 6: expansion, skipped members, others can't see a group. Phase 7: only allowed domains; wrong address or expired invite doesn't enroll; mail checked against a local catcher. Phase 8: old licenses, clips and email references refused; unchanged annotations survive. Phase 9: converter unit tests, refusal of clip regions, and a real-Word script on Windows.
- `tests/unit` (resolver, capping), `tests/app` (readers table, viewer reporting), one `tests/e2e` spec, MCP tool tests against the test stack.
- From `tests/`: `npm test`, `npm run test:unit`, `npm run test:app`, `npm run test:e2e`.
