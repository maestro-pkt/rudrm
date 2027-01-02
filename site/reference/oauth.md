# Outside services (OAuth 2)

A service that someone else runs can act for your people without holding their certificates. It gets
its own certificate, an administrator registers it, and each person decides whether to let it act for
them. To script your own account on your own machine, use [scripting](./scripting) instead.

## What a service can and can't do

| Scope              | Allows                                                           |
| ------------------ | ---------------------------------------------------------------- |
| `recipients:check` | Checking whether people can be sent items                        |
| `content:submit`   | Creating items. They are **held** until the person releases them |
| `content:change`   | Changing the person's held items: rules, people, a new version   |
| `content:revoke`   | Revoking any of the person's items                               |
| `readers:read`     | Who has read the person's items                                  |

With any `content:*` or `readers:read` scope the service also sees the list and details of the
person's own items. "Own" means items they created, however they created them.

A service can never open content, release an item, change an item after release, delete anything,
share, print or clip. It sees nothing of items sent or shared to the person.

Because a service may change a held item, including one the person made, the item page says **Sent by**
or **Changed by** with the service's name before **Release**.

## Turning it on

OAuth is on when `RUDRM_PUBLIC_URL` is set ([settings](/configure/settings)): it is the `issuer`.

## Registering a service

**Admin → Services → Register service…**: its name and description (people see both when asked), a
contact, its redirect addresses (`https`, exact, no `*` or `#`) and the scopes it may ask for. Then
**Add certificate** with its `.crt`, issued by your users CA. The certificate must be nobody's already
and must not be named with a person's email address. A service may have several, to change one without
a gap. Its **Client ID** is shown in the list.

## The flow

Authorization code with PKCE (`S256`), with mutual TLS as the client authentication and
certificate-bound tokens (RFC 8705). Server metadata is at
`/.well-known/oauth-authorization-server`, which needs no certificate.

1. Send the person's browser to
   `/oauth/authorize?response_type=code&client_id=...&redirect_uri=...&scope=...&state=...&code_challenge=...&code_challenge_method=S256`.
2. They choose the scopes and how long (90 days unless they change it, at most 365). The browser
   returns to your address with `code`, `state` and `iss`, or `error`.
3. Within 60 seconds, `POST /oauth/token` with your certificate:
   `grant_type=authorization_code`, `client_id`, `code`, `code_verifier`, `redirect_uri`.
4. Call the API with the same certificate and `Authorization: Bearer <access token>`.
5. An access token lasts 10 minutes. Get another with `grant_type=refresh_token`. Each refresh token
   works **once**: keep the new one. Using one twice ends the permission.

The token and revocation endpoints refuse anything sent by a browser.

A working example: `examples/integration/oauth-service.mjs`.

## Ending it

| Who              | Where                                     | Effect                                 |
| ---------------- | ----------------------------------------- | -------------------------------------- |
| The person       | **Connected services**                    | Their permission ends                  |
| An administrator | **Admin → Services → Disable**            | Every permission for that service ends |
| An administrator | **Admin → People → Remove**               | That person's permissions end          |
| The service      | `POST /oauth/revoke` with a refresh token | That permission ends                   |

Each takes effect on the service's next call. Items it already sent stay the person's; held ones stay
held.

## Limits

Requests are counted per permission, and also per service across everyone
(`SERVICE_RATE_BURST`, `SERVICE_RATE_PER_MIN`, both 600).
