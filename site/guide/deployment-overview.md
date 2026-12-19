# How a RUDRM deployment fits together

This explains how to install and run RUDRM in three setups:

1. **[Development](#1-development)**: one machine, Docker Compose, the test PKI from `pki/make-pki.sh`.
   This is the only setup that has been run end to end.
2. **[Production with hardware and enterprise PKI](#2-production-hardware-hsm-tpm-enterprise-pki)**:
   a physical HSM for keys, TPM-bound device keys, and the organization's own CA for people's
   certificates.
3. **[Production with simulated or local trust](#3-production-simulated-hsm-tpm-local-pki)**:
   SoftHSM in place of the HSM, file-held device keys or a TPM simulator, and a PKI you run
   yourself.

> **Read this first.** The server code is written for setup 1. Setups 2 and 3 need code changes
> that **haven't been made**, except the key backend: the KEK and the license-signing key can
> live in a KMIP server ([Key backends](#key-backends-kek-and-license-signing)). Each section lists them, and so does [the summary
> table](#what-each-setup-needs-from-the-code). The open items in [threat model](/security/threat-model)
> (T-11 KEK file, T-12 single process, T-15 device key file) are the same gaps seen from the
> security side. Don't call a deployment "production" until you've closed the ones that apply.

## The parts

```mermaid
flowchart LR
  subgraph pc["Each managed Windows PC (one MSI)"]
    ext["Browser extension<br/>Chrome / Edge<br/>opens Tier E items in the protected viewer"]
    agent["rudrm-agent<br/>Tier E attestation, protected viewer,<br/>Office pipe"]
    addins["Office add-ins<br/>Word and PowerPoint clips"]
  end

  subgraph host["Server side"]
    server["Server<br/>Nuxt 4 / Nitro on Node ≥ 24.7<br/>server/server.mjs: mTLS, hybrid PQ key exchange<br/>Linux container, port 8443"]
    kms["KMS<br/>wraps each DEK under a KEK, signs licenses<br/>(server/server/utils/kms.ts)<br/>a file in dev, or a KMIP server"]
    pg[("Postgres 17<br/>users, certs, content metadata,<br/>licenses, the audit chain<br/>container or managed service")]
    s3[("Object store<br/>encrypted content blobs, any S3 API<br/>RustFS in dev, or managed S3")]
  end

  pki["PKI<br/>classical: server TLS, people's certificates<br/>PQ: devices, license signing<br/>pki/ in dev, your CAs in production"]

  ext -- "native messaging" --> agent
  addins -- "named pipe" --> agent
  ext -. "viewer page" .-> server
  agent -- "mTLS" --> server
  server --> kms
  server --> pg
  server --> s3
  pki -. "issues certs to" .-> server
  pki -. "issues certs to" .-> agent
```

The endpoint parts (agent, extension manifest, add-ins) ship as one MSI (`deploy/msi`). Group
Policy and Intune templates are in `deploy/policy`.

**Fixed points in every setup:**

- Node must be **24.7 or later**, because it bundles OpenSSL 3.5, which has ML-KEM and ML-DSA.
  Older Node or system OpenSSL can't run the server. The server image already uses a suitable
  Node.
- **mTLS has to reach the Node process.** A load balancer or reverse proxy that terminates TLS
  removes the client certificate, and then every request gets 401. Use TCP/TLS passthrough
  (layer 4), or put nothing in front of the server. The `proxy` profile is a working example
  ([Single front door](#single-front-door-passthrough-proxy)).
- **Run exactly one server process** (threat model T-12). Revocation push (`/api/events`) and
  attestation nonces are held in memory. If you run a second replica, revocations won't reach
  viewers connected to the other replica. A shared broker such as Redis would fix this, but it
  isn't built.
- **Back up the KEK together with the database.** Every content key is wrapped under it. If you
  lose the KEK, you lose all content. If someone gets the KEK and the database, they can read
  all content.

---
