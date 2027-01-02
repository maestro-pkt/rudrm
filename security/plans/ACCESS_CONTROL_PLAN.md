# ACCESS_CONTROL Fix Plan

## Changes

No code changes required (PASS).

- `server/server/utils/access.ts` — verified central effective-access resolution.
- `server/server/utils/lease-core.ts` — verified license ownership, cert binding, fresh checks and transactional re-check.
- `server/server/api/content/[id].patch.ts`, `[id].delete.ts`, `[id]/body.put.ts`, `[id]/readers.get.ts`, `[id]/access.get.ts` — verified creator ownership checks.
- `server/server/utils/drafts.ts` — verified `findDraft`/`canSee`/ownerOnly checks.
- `server/server/api/share.post.ts`, `license/[id]/revoke.post.ts`, `share/[id]/revoke.post.ts`, `extension-requests/**`, `print-requests/**`, `groups/**`, `invitations/**` — verified resource ownership checks.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] Every content route with `:id` verifies creator/effective access separately from authentication
- [x] Every draft route restricts to owner/member via `findDraft`; owner-only actions return 403
- [x] Every lease read/save/segment/font route verifies lease ownership and certificate binding
- [x] Share/license revoke requires sharer/creator/admin as appropriate
- [x] Extension and print request decisions require the item creator; use requires the requester
- [x] Groups, invitations, OAuth grants filter by `caller.userId`; non-owners get 404/403
- [x] Admin routes require `requireAdmin`
- [x] Authorization failures return 403 or deliberate 404; never leak another user's data

## Manual verification (for the human)

- (Optional) Run the API integration tests for access control (`tests/api/`) against a test stack.
- Confirm any new resource route added later has an ownership check and a cross-user test.
