# Architecture

```mermaid
flowchart TB
  subgraph endpoint["Reader's machine"]
    browser["Chrome / Edge<br/>Nuxt viewer (Vue)<br/>Tier D: decrypts in a Web Worker"]
    ext["MV3 extension<br/>(Tier E)"]
    office["Word / PowerPoint<br/>VSTO add-in (C#, .NET 4.8)<br/>locked content controls, ribbon repurposing"]
    agent["rudrm-agent (Rust, user-session helper)<br/>device keys, ML-KEM / ML-DSA,<br/>capture exclusion, attestation,<br/>protected viewer (WebView2)"]
  end

  subgraph server["Nuxt 4 / Nitro on Node 24 (server.mjs, custom HTTPS entry)"]
    api["/api/content /api/license /api/lease /api/clip<br/>/api/share /api/attest /api/admin"]
    engine["policy engine · KMS envelope keys · watermarking<br/>glyph-font generator · audit log"]
  end

  pg[("Postgres<br/>(Drizzle)")]
  s3[("Object store<br/>encrypted blobs, RustFS / S3")]

  browser -- "mTLS, hybrid PQ TLS" --> api
  browser --> ext
  ext -- "native messaging" --> agent
  office -- "named pipe" --> agent
  agent -- "mTLS, hybrid key exchange" --> api
  api --- engine
  engine --> pg
  engine --> s3
```

The sequence diagrams for every flow are in [message flows](/guide/message-flows).

# Repository layout

| Path | What it holds |
|---|---|
| [`pki/`](/install/pki) | The test PKI build. Two hierarchies (classical ECDSA P-384 and PQ ML-DSA-65), sample identities, CRLs, OCSP responder identities. |
| `server/` | The Nuxt 4 app. `app/` is the Vue UI, `server/` is the Nitro API, the Drizzle schema, mTLS middleware, content pipeline, licenses, leases, viewer, sharing, audit, attestation, and clip grants. Commands are in `CLAUDE.md`. |
| `deploy/` | `docker-compose.yml` for the dev stack and the mTLS profile, plus policy templates and the WiX MSI. |
| [`agent/`](/install/agent) | The Rust `rudrm-agent`: device attestation, capture exclusion, the WebView2 protected viewer, and the named-pipe API for the Office add-ins. User-session helper only. |
| [`extension/`](/install/extension) | The MV3 browser extension and its native-messaging host manifest. It opens the agent's protected viewer and never relays an attestation token to a page. |
| [`office-addin/`](/install/office-addins) | The VSTO add-ins for Word and PowerPoint, and the Office-independent core they share. |
| [`tests/`](/verify/automated-tests) | The Vitest API suite, the shared mTLS and PQ-crypto client, and the manual browser and Office scripts. |
| `docs/` | [`test-plan.md`](/verify/test-plan), [`threat-model.md`](/security/threat-model), [`user-management.md`](/configure/people), the flow diagrams, and the presentation build. |
