# ACCESS_CONTROL Security Report

## Status: PASS

## Findings

Every API route that takes a resource ID (path, query, or body) was reviewed. Authentication
(category 3) and resource ownership/authorization are separate checks: `requireUser()` establishes
_who_ the caller is; each handler then resolves _what_ they may act on.

**Content items (`/api/content/...`)**

| Route                           | Authorization check                                                                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/content`              | Filters `createdBy = caller.userId`                                                                                                                                                         |
| `GET /api/content/received`     | Filters `contentRecipients.userId = caller.userId`                                                                                                                                          |
| `GET /api/content/:id`          | `getEffectiveAccess(item, caller.userId)` (creator / addressed / standing share); hides draft & viaService non-creator                                                                      |
| `PATCH /api/content/:id`        | 403 unless `createdBy === caller.userId`; service token also limited by scope + released-item state                                                                                         |
| `DELETE /api/content/:id`       | 403 unless `createdBy === caller.userId`                                                                                                                                                    |
| `PUT /api/content/:id/body`     | 403 unless `createdBy === caller.userId`; service scope/released checks                                                                                                                     |
| `GET /api/content/:id/access`   | 403 unless creator or admin                                                                                                                                                                 |
| `GET /api/content/:id/readers`  | 403 unless creator (not even admin)                                                                                                                                                         |
| `PUT /api/content/:id/position` | `getEffectiveAccess` + range clamp for snippet shares                                                                                                                                       |
| `POST /api/content/:id/reading` | `requireLiveLease` (lease owned by caller + cert-bound), lease must be for this `contentId`                                                                                                 |
| `POST /api/share`               | `getEffectiveAccess`; share bounded by sharer's tier/range/expiry; recipient validated; no self-share                                                                                       |
| `POST /api/share/:id/revoke`    | 403 unless sharer, creator, or admin                                                                                                                                                        |
| `POST /api/license/:id/revoke`  | 403 unless creator or admin                                                                                                                                                                 |
| `POST /api/license`             | `getEffectiveAccess` + window + tier + policy `canView` + Tier E device binding                                                                                                             |
| `POST /api/lease`               | `utils/lease-core.ts`: license owned by caller, cert fingerprint match, channel binding, fresh access/window/policy/range checks, Tier E device proof, transaction re-check under row locks |
| `GET /api/segment/:id`          | `requireLiveLease` + segment must be in lease and belong to license's content                                                                                                               |
| `GET /api/lease/:id/font`       | `requireLiveLease` (caller's live lease)                                                                                                                                                    |
| `POST /api/clip`                | `getEffectiveAccess`, window, tier, policy clip right, range within share                                                                                                                   |
| `POST /api/clip/redeem`         | Grant `userId === caller.userId`; atomic single-use claim; device-bound; re-checks access/policy/version                                                                                    |
| `POST /api/clip/lease`          | User cert + device signature binding license/KEM/segments; grant redeemed by this device; lease-core re-checks ownership/cert/range                                                         |
| `POST /api/clip/read`           | `getEffectiveAccess`, window, version, policy Outlook right, share range                                                                                                                    |
| `POST /api/clip/pending`        | Filters grants by `userId = caller.userId`                                                                                                                                                  |

**Drafts (`/api/drafts/...`)**

All routes resolve the draft through `findDraft(id, userId)` → `canSee(userId)` (owner or active,
receivable member), returning **404** to anyone else. Destructive/managing routes (delete, member
add/remove) pass `ownerOnly = true` → **403** for non-owner members. Comment delete additionally
requires author or draft owner. Draft `updates` re-checks `canSee` inside the locked transaction.

**Other resources**

- Groups: every query/mutation is filtered by `ownerId = caller.userId`; non-owner gets 404.
- Invitations: cancel requires `invitedBy === caller.userId` or admin; create requires `contentId`
  to be an item of the caller (`createdBy === caller.userId`).
- Extension requests: list separates incoming (item creator) vs outgoing (requester). Create
  verifies addressed recipient or own share. Decide requires `item.createdBy === caller.userId`
  (404 otherwise, to avoid ID confirmation); share/recipient existence re-checked.
- Print requests: list filters children by item creator / requester; create requires
  `getEffectiveAccess` + `canRequestPrint` + not own item; decide requires item creator;
  `use` requires `requestedBy === caller.userId` and re-checks access.
- Annotations: always keyed by `caller.userId` (own layer only); read/save require live lease.
- OAuth: `/api/oauth/grants` filters `userId = caller.userId`; revoke queries
  `(id, userId = caller.userId)`; consent binds grant to caller; `authorizationRequest` validates
  registered `redirect_uri` and PKCE.
- `me/certs`: lists/inserts only the caller's own certificates (email checked against the caller).
- Directory/recipients: caller excluded; limited to active, receivable users with usable certs.
- Admin routes (`/api/admin/**`): role-gated by `requireAdmin`; intentional cross-resource access.

**Separate checks confirmed**

Authentication is via the global mTLS middleware; ownership/authorization is performed per handler
and re-checked inside transactions where races matter (`share.post.ts`, `lease-core.ts`,
`content/[id].body.put.ts`, extension decide). A caller who passes auth as a valid user still cannot
read or mutate another user's resource; non-owners receive 403 or a deliberate 404 (to avoid
resource-ID enumeration).

## What's at risk

No broken access control (IDOR) found. Residual notes:

- Admin routes intentionally bypass per-resource ownership (role-based access) — protected by
  `requireAdmin`.
- Deliberate 404 for non-owner draft/request access is correct anti-enumeration behavior; clients
  must not treat it as missing auth.

## What's already secure

- Central `getEffectiveAccess()` and `lease-core.ts` used across license/lease/clip/share/content,
  with fresh DB checks on every lease (no cached access).
- Channel binding: licenses bound to cert fingerprint; clip licenses bound to device; Tier E leases
  require device proof of the attested device.
- Share chain validation (`liveShares`) prevents access from revoked/expired/disabled sharers and
  circular re-shares.
- Transaction row locking prevents TOCTOU revocations during share creation and lease issuance.
- Atomic conditional updates for single-use clip grants and print approvals.
- Draft and request routes use 404 for non-owners to prevent ID enumeration.

## Recommendations

1. (Informational) Keep the authorization logic centralized in `utils/access.ts` and
   `utils/lease-core.ts`; new routes should call them rather than re-implement checks.
2. (Manual) When adding routes with resource IDs, add an ownership test (403/404 for another user)
   like the existing API tests.
