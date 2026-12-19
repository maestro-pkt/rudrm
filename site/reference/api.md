# HTTP API routes

Every route needs the caller's client certificate except `/`, `/api/session`, `/favicon.ico`, `/_nuxt/*` and the device routes `/api/attest`, `/api/attest/nonce`, `/api/enrol` and `/api/enrol/nonce` (those authenticate with a device signature instead). State-changing requests must be JSON and same-origin.

| Area | Routes |
|---|---|
| Session | `GET /api/session`, `GET /api/whoami`, `GET /api/events` (SSE) |
| Content | `POST /api/content`, `GET /api/content`, `GET /api/content/received`, `GET`/`PATCH /api/content/:id`, `GET /api/content/:id/access` |
| Licenses and leases | `POST /api/license`, `GET /api/license/signer`, `POST /api/license/:id/revoke`, `POST /api/lease`, `GET /api/lease/:id/font`, `GET /api/segment/:id` |
| Sharing | `POST /api/share`, `POST /api/share/:id/revoke`, `GET /api/shares/inbox`, `GET /api/users/directory` |
| Requests | `/api/extension-requests` (create, list, `/:id/decide`, `/pending-count`), `/api/print-requests` (create, list, `/:id/decide`, `/:id/use`) |
| Office clips | `POST /api/clip`, `/api/clip/pending`, `/api/clip/redeem`, `/api/clip/lease` |
| Devices | `POST /api/attest/nonce`, `POST /api/attest`, `POST /api/enrol/nonce`, `POST /api/enrol` |
| Admin | `/api/admin/users` (list, create, `/:id` patch and delete, `/:id/certs`), `/api/admin/devices` (list, `/:id/retire`), `/api/admin/device-enrolments/:id/approve` and `/reject`, `/api/admin/revocations`, `/api/admin/audit` and `/audit/verify` |

The message sequences behind these are on [Message flows](/guide/message-flows). `tests/manual/drm-client.mjs` is a command-line client for the same API.
