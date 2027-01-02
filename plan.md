# plan.md — historical founding plan (superseded stub)

> **This file is no longer the design source of truth.** It is the original founding plan
> for RUDRM (imported 2026-12-09, written for a different machine/workspace). The full
> founding text has been archived by the owner outside the product documentation; this
> stub remains so that the many historical `plan.md §N` citations in code comments and
> docs still resolve to a pointer instead of a missing file.
>
> **Live authority:** the design decisions in `CLAUDE.md` ("Key design decisions to
> preserve"), the VitePress site in `site/`, and the code/tests. Where this plan and
> those disagree, those win — the plan predates the protected viewer, fleet enrollment,
> certificate-less devices, and several corrected decisions (e.g. `rejectUnauthorized`,
> RustFS instead of MinIO).

## Where the sections agents cite now live

| Plan section                      | Live home                                                              |
| --------------------------------- | ---------------------------------------------------------------------- |
| §1 architecture                   | `site/guide/architecture.md`, `site/guide/message-flows.md`            |
| §2 crypto                         | `site/guide/crypto.md`, `CLAUDE.md` "Crypto algorithm map"             |
| §3 licenses / leases / revocation | `CLAUDE.md` "Licenses + leases"                                        |
| §5 Tier D viewer                  | `CLAUDE.md` "Tier D viewer"                                            |
| §6 Tier E / agent                 | `CLAUDE.md` "Tier E device attestation"                                |
| §7 Office clips                   | `CLAUDE.md` "Clip grants + Office add-in"                              |
| §8 sharing / audit                | `CLAUDE.md` "Sharing & audit"                                          |
| §9 PKI                            | `site/install/pki.md`                                                  |
| §10 backend / mTLS                | `CLAUDE.md` "mTLS enforcement" (rationale also in `server/server.mjs`) |
| §12 milestones                    | `CLAUDE.md` "Build order" (historical)                                 |
| §13 verification                  | `site/verify/test-plan.md`                                             |

Unbuilt design items the original plan proposed (forensic watermark, custom context
menu, `DRM-Clip` clipboard format, capture-tool watch, enforced offline grace) remain
open gaps tracked in `site/security/threat-model.md` — not features to assume exist.
