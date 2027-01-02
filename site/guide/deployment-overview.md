# How a RUDRM deployment fits together

This page shows the pieces of a deployment and the rules that hold in every setup. Read it before
choosing how to install. There are three setups:

| Setup                 | What it is                                                                              | Read                                                           |
| --------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Development           | One machine, Docker Compose, the test PKI. The only setup that has been run end to end. | [Quick start](/install/quick-start)                            |
| Production, hardware  | A physical HSM for keys, TPM-bound device keys, your organization's CA.                 | [HSM, TPM, enterprise PKI](/install/production-hardware)       |
| Production, simulated | SoftHSM instead of the HSM, a PKI you run yourself.                                     | [SoftHSM, file keys, local PKI](/install/production-simulated) |

> **Read this first.** Only the development setup has been run end to end. The key backend (KMIP or
> OpenBao, see [Key backends](/install/key-backends)) and trusted issuers from configuration are
> built, but the production setups still need some code changes that **haven't been made**.
> [What each setup still needs](/install/production-gaps) lists the gaps. The open items in the
> [threat model](/security/threat-model) (T-11 KEK file, T-15 device key file)
> are the same gaps seen from the security side. Don't call a deployment "production" until you've
> closed the ones that apply.

## The parts

```mermaid
flowchart LR
  subgraph pc["Each managed Windows PC (one MSI)"]
    ext["Browser extension<br/>Chrome / Edge<br/>opens Tier E items in the protected viewer"]
    agent["rudrm-agent<br/>Tier E attestation, protected viewer,<br/>Office pipe"]
    addins["Office add-ins<br/>Word, PowerPoint and Outlook clips"]
  end

  subgraph host["Server side"]
    server["Server<br/>Nuxt 4 / Nitro on Node ≥ 24.7<br/>server/server.mjs: mTLS, hybrid PQ key exchange<br/>Linux container, port 8443"]
    kms["KMS<br/>wraps each DEK under a KEK, signs licenses<br/>(server/server/utils/kms.ts)<br/>a file in dev, or a KMIP or OpenBao server"]
    pg[("Postgres 17<br/>users, certs, content metadata,<br/>licenses, the audit chain<br/>container or managed service")]
    s3[("Object store<br/>encrypted content blobs, any S3 API<br/>RustFS in dev, or managed S3")]
  end

  pki["PKI<br/>classical: server TLS, people's certificates<br/>PQ: license signing (devices enroll certless, with their own keys)<br/>pki/ in dev, your CAs in production"]

  ext -- "native messaging" --> agent
  addins -- "named pipe" --> agent
  ext -. "viewer page" .-> server
  agent -- "people's mTLS cert + signed device requests" --> server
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
  (layer 4), or put nothing in front of the server. The `proxy` service in the default stack
  is a working example ([Single front door](/install/front-door)).
- **More than one server process hasn't been tried** (threat model T-12). Revocation push
  (`/api/events`) and attestation nonces go through Postgres, so they reach every process. Rate
  limits and the per-person limit on open event streams are still counted per process, so each
  replica allows the full amount. Two processes behind a load balancer have not been run.
- **Back up the KEK together with the database.** Every content key is wrapped under it. If you
  lose the KEK, you lose all content. If someone gets the KEK and the database, they can read
  all content.

## Next

Pick the setup in the table above, then follow its page. For the order of steps inside each, see [Install for real](/install/production-gaps).
