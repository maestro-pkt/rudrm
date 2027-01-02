# Architecture

How the parts of RUDRM connect, what happens when someone opens a protected item, and where each piece of code lives.

## The idea in one paragraph

The server never hands out a readable file. It stores content as small encrypted segments. To read one, a person proves who they are with a certificate, gets a **license** (what they may do), then a **lease** (the keys, for a few minutes). When the lease runs out, or the license is revoked, the reader's screen is wiped.

## The parts

```mermaid
flowchart TB
  subgraph endpoint["Reader's machine"]
    browser["Chrome / Edge<br/>Vue viewer<br/>Tier D: decrypts in a Web Worker"]
    ext["Browser extension<br/>(opens the protected viewer)"]
    office["Word / PowerPoint / Outlook add-ins<br/>(C#, VSTO)"]
    agent["rudrm-agent (Rust)<br/>protected viewer, named pipe"]
    service["RudrmDevice service<br/>holds the device key (TPM)"]
  end

  subgraph front["Front door"]
    proxy["nginx :443<br/>passes TLS through untouched"]
  end

  subgraph server["Nuxt 4 / Nitro on Node 24 (server.mjs)"]
    mw["middleware: certificate, origin, limits"]
    api["API routes"]
    core["rules · key service · watermark · audit"]
  end

  pg[("Postgres<br/>people, rules, licenses, audit")]
  s3[("RustFS / S3<br/>encrypted segments")]
  kms["KEK: a file, KMIP or OpenBao"]

  browser -- "mTLS" --> proxy
  agent -- "mTLS or device signature" --> proxy
  proxy --> mw --> api --> core
  core --> pg
  core --> s3
  core --> kms
  browser --> ext -- "native messaging" --> agent
  office -- "named pipe" --> agent
  agent -- "named pipe" --> service
```

| Part           | Language                | Job                                                                                                                                                                    |
| -------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server         | TypeScript (Nuxt 4)     | Serves the web UI and the API; the only place rules are decided.                                                                                                       |
| Viewer page    | Vue + Web Worker        | Decrypts and draws content.                                                                                                                                            |
| Extension      | JavaScript (MV3)        | Asks the agent to open its own viewer window. It never carries keys or tokens.                                                                                         |
| Agent          | Rust                    | A window excluded from screen capture, and the bridge to Office.                                                                                                       |
| Device service | Rust, runs as SYSTEM    | Holds the machine's key and signs on the agent's behalf.                                                                                                               |
| Office add-ins | C# (.NET Framework 4.8) | Word and PowerPoint: show clips inside locked regions and strip them before saving. Outlook: shows protected clips in a pane, read-only (not yet run in real Outlook). |

## Two tiers

The creator chooses per item.

|                     | Tier D (deterrence)   | Tier E (enforced)                         |
| ------------------- | --------------------- | ----------------------------------------- |
| Needs               | Chrome or Edge        | Windows with the agent and device service |
| Where content shows | A browser tab         | Only the agent's protected viewer         |
| Screenshots         | Not blocked           | Blocked for OS capture APIs               |
| Keys live in        | The page's Web Worker | The agent process                         |
| Lease length        | At most 5 minutes     | As set on the item                        |

Neither stops a camera. See [Honest limits](/guide/limits).

## Following one item through

```mermaid
sequenceDiagram
  participant A as Alice (creator)
  participant S as Server
  participant B as Bob (reader)
  A->>S: POST /api/content (text, rules, recipients)
  S->>S: split, encrypt each segment with its own key, wrap the keys
  B->>S: POST /api/license (item, tier)
  S-->>B: signed license bound to Bob's certificate
  B->>B: make a fresh ML-KEM key pair
  B->>S: POST /api/lease (public key, segment ids)
  S-->>B: segment keys, wrapped for that key pair, with an expiry
  B->>S: GET /api/segment/:id
  S-->>B: ciphertext (images watermarked)
  A->>S: POST /api/license/:id/revoke
  S-->>B: "revoke" event: the viewer wipes itself
```

Every flow has its own diagram in [Message flows](/guide/message-flows).

### Who may see an item

There are three ways in, decided in one place (`utils/access.ts`):

1. **Creator**: made the item.
2. **Addressed recipient**: the creator named them, with tiers and a lease length.
3. **Share**: someone with access passed some or all of it on, never more than they had.

Then the time window (`utils/extensions.ts`), then the tier's rules (the `policies` table).

### How the keys are layered

| Layer                                 | Protects                 | Where                                 |
| ------------------------------------- | ------------------------ | ------------------------------------- |
| One AES-256-GCM key per segment (DEK) | The segment              | Stored only in wrapped form           |
| Key-encrypting key (KEK)              | The segment keys         | A file, a KMIP server or OpenBao      |
| ML-KEM-1024 per lease                 | Segment keys in transit  | The reader makes a new pair each time |
| ML-DSA-87 signature                   | Licenses and clip grants | The license-signing key               |

More in [Authentication and cryptography](/guide/crypto).

## Networks between the containers

In the Compose stack every tier has its own network, so a container reaches only the services it shares
one with. The front door, for example, can't resolve the database. `deploy/tls/make-internal-certs.sh`
makes the certificates, with a separate CA for each link.

```mermaid
flowchart LR
  proxy["proxy"] -- "front: passes TLS through" --> app["server (nuxt-mtls)"]
  proxy -- "front" --> dash["OpenSearch Dashboards"]
  app -- "db: TLS + password, rudrm_app" --> pg[("Postgres")]
  app -- "store: TLS + storage key" --> s3[("RustFS")]
  app -- "keys: mTLS" --> kms["OpenBao or KMIP server"]
  kms -. "db: TLS, OpenBao only" .-> pg
  shipper["audit-shipper"] -- "db: TLS + password" --> pg
  shipper -- "audit: TLS + password" --> vector["Vector"]
  vector -- "metrics: mTLS" --> app
  prom["Prometheus"] -- "metrics: mTLS" --> app
  vector -- "search: TLS + password" --> os[("OpenSearch")]
  dash -- "search" --> os
  exporter["postgres-exporter"] -- "db: TLS + password" --> pg
  prom -- "monitoring" --> exporter
  grafana["Grafana"] -- "monitoring" --> prom
```

Still inside one trust boundary: whoever controls the Docker host controls all of it, Vector reads
container logs through a proxy that filters the Docker API, and the traffic from Grafana to Prometheus and from
Prometheus to postgres-exporter is plain HTTP (statistics only).

## What every request passes through

`server.mjs` accepts the TLS connection and asks for a client certificate. It does not reject bad ones itself, so that the application can answer a proper 401. Nitro then runs `server/server/middleware/` in file-name order:

| Middleware         | Does                                                                        |
| ------------------ | --------------------------------------------------------------------------- |
| `body-limit`       | Caps request size.                                                          |
| `cross-site`       | Refuses state-changing calls from other websites.                           |
| `csp`              | Sets the Content-Security-Policy.                                           |
| `mtls`             | Checks the certificate and revocation list, finds the person.               |
| `rate-limit`       | Limits calls per certificate. Runs after `mtls` so it knows who is calling. |
| `security-headers` | HSTS, no-store on API replies, and similar.                                 |

## Stored data

The tables are defined in `server/server/db/schema.ts`.

```mermaid
erDiagram
  users ||--o{ certs : holds
  users ||--o{ content : creates
  content ||--o{ segments : "split into"
  content ||--o{ policies : "rules per tier"
  content ||--o{ content_recipients : "addressed to"
  content ||--o{ shares : "passed on by"
  content ||--o{ licenses : "used through"
  licenses ||--o{ leases : "keys delivered by"
```

Also: `devices` and `device_enrollments` (machines), `clip_grants`, `extension_requests`, `print_requests`, `annotation_layers` and `annotations`, `revocations`, and `audit_log`. Each audit row carries the hash of the one before it, so an edit breaks the chain.

## Where the code is

| Path                                   | What it holds                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| `server/server.mjs`                    | The HTTPS entry point.                                                        |
| `server/app/`                          | The web UI: `pages/`, `components/`, `utils/`, `workers/decrypt-worker.ts`.   |
| `server/server/api/`                   | One file per route.                                                           |
| `server/server/middleware/`            | The request checks above.                                                     |
| `server/server/utils/`                 | The rules and the crypto.                                                     |
| `server/server/db/`, `server/drizzle/` | Schema, seed data, migrations.                                                |
| `agent/`                               | The Rust agent and device service ([install](/install/agent)).                |
| `extension/`                           | The browser extension ([install](/install/extension)).                        |
| `office-addin/`                        | The Word, PowerPoint and Outlook add-ins ([install](/install/office-addins)). |
| `pki/`                                 | The test certificate authorities ([build](/install/pki)).                     |
| `deploy/`                              | Docker Compose, logging, policy templates, the Windows installer.             |
| `tests/`                               | Unit, API and browser tests ([how to run](/verify/automated-tests)).          |
| `site/`                                | This documentation site.                                                      |

### Start reading here

| To understand         | Open                                                                   |
| --------------------- | ---------------------------------------------------------------------- |
| Sign-in               | `server/server/middleware/mtls.ts`                                     |
| Upload and encryption | `server/server/api/content.post.ts`                                    |
| Key delivery          | `server/server/utils/lease-core.ts` (the only place leases are issued) |
| Access rules          | `server/server/utils/access.ts`                                        |
| Revocation            | `server/server/utils/revoke.ts`                                        |
| The browser viewer    | `server/app/pages/viewer/[id].vue`                                     |
| The protected viewer  | `agent/src/viewer.rs`                                                  |

## Design decisions

| Decision                                                     | Why                                                                        |
| ------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Client certificates, no passwords                            | Nothing to phish, and a license can be bound to the certificate.           |
| Classical certificates for browsers, post-quantum above them | Browsers cannot present ML-DSA certificates.                               |
| Devices sign in the request body                             | The agent's TLS library cannot present an ML-DSA certificate either.       |
| Proxy passes TLS through                                     | Ending TLS at the proxy would hide the client certificate from the server. |
| Segments, not whole files                                    | A share or clip can cover part of an item.                                 |
| No Microsoft Purview                                         | Protection is this system's own, independent of Microsoft 365.             |

## Changing things

| To add                   | Do this                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| A route                  | Add a file under `server/server/api/`, call `requireUser` or `requireAdmin`, and add tests in `tests/api/`. |
| An audited change        | Call `appendAudit(..., tx)` inside the change's transaction.                                                |
| A new way to have access | Extend `getEffectiveAccess`; do not check inline in a route.                                                |
| A key backend            | Add it inside `utils/kms.ts`.                                                                               |

Endpoint details are in the [HTTP API reference](/reference/api).
