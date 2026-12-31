# Design: outside services acting for users (OAuth 2)

Phase 5 of the [integration plan](./integration-plan). Written 2026-12-31. **Not built.** The
[decisions for you](#decisions-for-you) at the end have a recommendation each; the design assumes
the recommendations.

## The problem

Today a script acts for a person by holding that person's certificate and key
([scripting](/reference/scripting)). It can then do everything they can, including open protected
content, until the certificate is revoked. That suits your own script on your own machine. It is
wrong for a service someone else runs.

A service must instead get: its own identity, approval by an administrator, permission from each
person, a narrow list of what it may do, and an end that takes effect at once.

## Roles

| OAuth role | Here |
|---|---|
| Resource owner | A RUDRM user |
| Client | The outside service: a server with its own certificate |
| Authorization server and resource server | RUDRM |

Standards used: authorization code with PKCE (RFC 6749, RFC 7636), security best practice
(RFC 9700), issuer in the reply (RFC 9207), mutual TLS client authentication and certificate-bound
tokens (RFC 8705), server metadata (RFC 8414), revocation (RFC 7009), resource indicators (RFC 8707).
No implicit flow, no password flow, no client secrets, no dynamic registration.

## The service's identity

The service presents a certificate from a CA with the `users` role, in the TLS handshake, like any
caller. **Issuing it is the organization's PKI business, not RUDRM's.** Registration pins it:

- `certs.owner_type` gains `service`; `owner_id` is the service. It is matched by fingerprint, as
  every certificate is, so it can never sign in as a person.
- An administrator uploads the certificate. It must be from a `users` CA, allow `clientAuth`, be in
  date, not be revoked, and not already be enrolled. It is refused if its name is the email address
  of an existing person.
- Demo enrollment and invitations only ever see certificates that are not enrolled, so a registered
  service never becomes a person.
- A service may have several certificates, so that it can change one without a gap. CRL checks apply
  as for any certificate.

`MtlsContext` gains `ownerType: "service"`. Routes test `ownerType !== "user"` and so refuse it, but
`mtls.ts` doesn't rely on that: a service certificate is let through **only** to the paths below.

## Scopes

| Scope | Allows | On which items |
|---|---|---|
| `recipients:check` | `POST /api/recipients/check` | none |
| `content:submit` | `POST /api/content` | a new one, **always held** |
| `content:change` | `PATCH /api/content/:id`, `PUT /api/content/:id/body` | ones this service submitted, **while held** |
| `content:revoke` | `PATCH` with `status: "revoked"` only | ones this service submitted |
| `readers:read` | `GET /api/content/:id/readers` | ones this service submitted |

With any `content:*` or `readers:read` scope, the service may also `GET /api/content` and
`GET /api/content/:id` (metadata) for the items it submitted.

No scope reaches `/api/license`, `/api/lease`, `/api/segment`, clips, sharing, printing, drafts,
annotations, groups, invitations, `/api/events`, `/api/me` or `/api/admin`. There is no delete.

Consequences, on purpose:

- **Nothing a service submits is seen by anyone until the person releases it.** The server forces
  `hold: true` and refuses `status: "active"`.
- After release the item is the person's: the service can only revoke it or see who read it.
- A service can name recipients on a held item. The person sees them before releasing. The console
  marks a held item **Sent by \<service\>**.
- `draftId` and `{ groupId }` recipients are refused.

## Flow

```mermaid
sequenceDiagram
  participant S as Service
  participant B as Person's browser
  participant R as RUDRM
  S->>B: redirect to /oauth/authorize (client_id, redirect_uri, scope, state, code_challenge)
  B->>R: GET, with the person's certificate
  R->>B: consent page
  B->>R: POST /api/oauth/consent (same origin, JSON)
  R->>B: redirect_uri?code&state&iss
  B->>S: code
  S->>R: POST /oauth/token (service certificate, code, code_verifier)
  R->>S: access token, refresh token
  S->>R: API call (service certificate, Authorization: Bearer)
```

### Authorization request and consent

`/oauth/authorize` is a console page (`app/pages/oauth/authorize.vue`). It needs a user certificate.
The page asks the server to check the request (`GET /api/oauth/request?...`), because server-side
rendering has no certificate.

Parameters: `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`,
`code_challenge`, `code_challenge_method=S256`, and optionally `resource`.

- An unknown or disabled `client_id`, or a `redirect_uri` that isn't **exactly** a registered one:
  show an error on the page. **Never redirect.**
- Any other fault: redirect with `error`, `state` and `iss`.
- The page shows the service's name and description **as the administrator registered them**, the
  host it returns to, each requested scope in plain words with a checkbox, and how long it lasts
  (default 90 days, at most 365). Nothing is pre-approved, and an earlier grant doesn't skip the page.
- **Allow** posts to `/api/oauth/consent`. `cross-site.ts` already requires same origin and JSON
  there, and `utils/csp.ts` already sends `frame-ancestors 'none'`, so it can't be framed or forged.
- The server checks the whole request again, then makes a code: 256 random bits, stored as a SHA-256
  hash, good once, for 60 seconds.

### Token endpoint

`POST /oauth/token`, `application/x-www-form-urlencoded`, in `server/server/routes/oauth/`.

The client is authenticated by its certificate: the certificate must be enrolled to the service
`client_id` names (`token_endpoint_auth_method: tls_client_auth`).

- `grant_type=authorization_code`: the code must be unused, unexpired, issued to this service for
  this `redirect_uri`, and `code_verifier` must match. A used code presented again ends the grant.
- `grant_type=refresh_token`: rotates. The old token is marked used; presenting a used one ends the
  grant. `scope` may narrow, never widen.
- Tokens are 256 random bits, stored as hashes, and bound to the certificate that asked
  (`cnf.x5t#S256`, RFC 8705). Access: 10 minutes. Refresh: 30 days, never past the grant.
- A service that changes certificate keeps its grants: a refresh with another of its enrolled
  certificates binds the new pair to that one. Access tokens stay bound to the old until they expire.
- Errors use RFC 6749 names (`invalid_grant`, `invalid_client`, ...), with `Cache-Control: no-store`.

`POST /oauth/revoke` (RFC 7009) revokes a refresh token's grant, or one access token. It answers 200
for an unknown token.

These two paths are outside `/api`, so `cross-site.ts` doesn't guard them. They guard themselves:
they refuse a request carrying `Origin` or `Sec-Fetch-Site`, and any certificate that isn't a
registered service. A browser holds no service certificate. This replaces the plan's proposal to
loosen `cross-site.ts`.

`GET /.well-known/oauth-authorization-server` is public (added to `PUBLIC_PATHS`): it holds only
addresses and supported methods.

### Each API call

In `mtls.ts`, when the certificate belongs to a service and the path is an integration route:

1. `Authorization: Bearer` is present and its hash matches an unexpired, unused access token.
2. The token is bound to **this** certificate.
3. The grant is neither revoked nor expired.
4. The service is active and the scope still within what the administrator allows.
5. The person is active, can still create, and has a usable certificate.
6. The method and route are in the table for one of the token's scopes.

Then the request runs as the person:
`{ ownerType: "user", userId, fingerprint, viaService: { serviceId, grantId, scopes } }`. Existing
routes and `access.ts` decide what the person may do; `viaService` can only narrow it. Every check is
a database read on every request, so ending takes effect on the next call. Failures answer 401
(`WWW-Authenticate: Bearer error="invalid_token"`) or 403 (`insufficient_scope`).

A new `utils/service-scope.ts` holds the table and `requireOwnItem(event, contentId)`. The routes in
the table call it. A route not in the table is unreachable with a token, so a new route is closed
until someone opens it.

Rate limits are keyed by grant for service calls, not by certificate, so that one person's traffic
doesn't throttle another's. A second limit per service bounds its total.

## Data

One migration.

| Table | Columns |
|---|---|
| `services` | id, name, description, contact, redirect_uris, allowed_scopes, status, created_by, created_at |
| `oauth_grants` | id, service_id, user_id, scopes, created_at, expires_at, revoked_at, revoked_by |
| `oauth_codes` | hash, grant_id, redirect_uri, code_challenge, resource, expires_at, used_at |
| `oauth_tokens` | hash, grant_id, kind, cert_fingerprint, resource, scopes, expires_at, used_at |

And `content.service_id`, empty for everything made any other way. The unique index on `external_ref`
becomes (creator, service, reference), so a service's references never collide with the person's own
or another service's. Expired codes and tokens are purged hourly, beside annotation retention.

The grant row is written at consent and the code points at it. A grant whose code is never exchanged
has no tokens and is purged with the code.

## Ending

| Who | Where | Effect |
|---|---|---|
| The person | **Connected services** (new page) | their grant ends |
| An administrator | **Admin → Services** | disables the service: every grant stops at once |
| An administrator | **Admin → People → Remove** | that person's grants end |
| The service | `POST /oauth/revoke` | that grant ends |
| The server | code or refresh token used twice | that grant ends |

Items already submitted stay, and are the person's. Held ones remain held.

## Audit

New events: `service.registered`, `service.disabled`, `service.cert_added`, `oauth.granted`,
`oauth.revoked`, `oauth.reuse_detected`. Every audited change made through a token records
`detail.serviceId` and `detail.grantId` beside the person. No token or code is ever logged. Lift
`serviceId` in `audit-shipper.sh` and `template-audit.json`.

## Console and API description

- **Admin → Services**: register, add a certificate, set redirect addresses and allowed scopes,
  disable. Redirect addresses are `https` only, without wildcards or fragments.
- **Connected services**: each grant with its scopes, when it ends, last use, and **Withdraw**.
- `shared/openapi.json`: an `oauth2` security scheme (authorization code) on the allowed operations,
  beside `mutualTLS`, and the token, revocation and metadata paths.
- `examples/integration/`: a small service that runs the whole flow against the test stack.

## Left out

- **Webhooks.** The server would make outbound requests to addresses others name, with its own
  attack surface. A service polls `readers`; add webhooks when polling is shown to be too slow.
- **CIBA** (approval without a browser redirect). A service with no browser step is a script, and
  scripts already use the person's own certificate.
- **OpenID Connect.** The service learns no identity: no ID token, no user info. It gets permission,
  not a sign-in.
- **The remote MCP server** (phase 11). It will be one registered service. The MCP authorization
  specification current then decides what else it needs (protected resource metadata, RFC 9728).

## Threats

| Threat | Answer |
|---|---|
| Stolen token | Useless without the service's private key; short lived |
| Stolen service key | Gets only what people granted, on held items and its own submissions; disable the service or revoke the certificate |
| Stolen code | Needs the service certificate and the PKCE verifier; single use, 60 s |
| Mix-up or open redirect | Exact redirect match, `iss`, no redirect on a bad client or address |
| Cross-site consent | Same-origin JSON only; no framing |
| Consent phishing | Only services an administrator registered exist; the page shows the registered name |
| Service fills a person's quota | Per-grant and per-service rate limits; items carry the service, so they can be found and removed |
| Misleading content released by habit | Held items are marked with the service's name; releasing is the person's act |

The threat model gets this as T-58 when built.

## Build order and tests

1. Schema, service registration (**Admin → Services**), `service` certificates refused everywhere.
2. Consent page and codes; token and revocation endpoints; metadata.
3. Token checks in `mtls.ts`, scopes, own-item rule, rate limits, audit.
4. **Connected services**, OpenAPI, example service, documentation.

API tests (`tests/api/p24-oauth.test.ts`) must show each refusal, not only the happy path: a service
certificate on every existing route (walk the route files, so a new one is covered), a token with
another certificate, a used code and a used refresh token ending the grant, a wrong verifier and
redirect address, each scope refused what it doesn't list, another person's or an unsubmitted item,
release refused, and immediate effect of withdrawal, disabling and removal. A browser test covers
consent. All of it runs on the Linux development machine.

## Decisions for you

| Question | Recommended | The alternative |
|---|---|---|
| Which items may a service touch? | Only ones it submitted | All the person's items: more useful for reporting, much more exposed |
| May a service release an item? | No, always held | A `content:release` scope: unattended publishing, and a stolen key can then send content to people |
| May it change an item after release? | No, revoke only | Allow new versions: an external editor could republish, without anyone looking |
| Is a certificate required of services? | Yes | Signed JWT client authentication: easier for hosted services, but a second trust root. This also decides phase 11 |

The second and third matter most for an external editor. If yours must publish without a person
pressing **Release**, say so before this is built.
