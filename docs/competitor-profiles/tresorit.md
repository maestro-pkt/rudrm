# Tresorit (incl. Tresorit Send / FileSharing) - Competitor Profile

> **Dated snapshot — generated 2026-12-18.** Pricing, roadmaps and product facts are time-sensitive and several rest on search snippets; re-check the vendor's current page before citing anything here. Evidence lives in `raw/<slug>/2026-12-18/`. The comparison record is [_summary.md](_summary.md).

**URL:** https://tresorit.com
**Generated:** 2026-12-18
**Depth:** Deep (homepage, pricing pages, PQC blog, support snippets, reviews via snippets). Price figures not extractable from pages.

## At a Glance

| Item               | Value                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What it is         | End-to-end encrypted cloud storage and collaboration, data rooms (Engage), link sharing (FileSharing), eSign, email encryption; owned by Swiss Post (per Tresorit press release text) |
| Stated scale       | "Trusted by 11,000+ organizations" (homepage, vendor claim)                                                                                                                           |
| Post-quantum       | Blog 2025-11-26: "gradually integrating" hybrid PQC; ML-KEM-1024 named in a search snippet; what is live is not stated                                                                |
| Self-host          | Not observed; Enterprise offers "custom deployment" and "bring your own Azure"                                                                                                        |
| Customer-held keys | Zero-knowledge E2EE (vendor-described); BYOK not observed                                                                                                                             |
| Reviews            | G2 about 4.5 (257-260); Capterra: figure not captured                                                                                                                                 |
| SEO metrics        | unavailable (no SEO data source connected)                                                                                                                                            |

## Positioning & Messaging

**Observed:** "secure file exchange & collaboration made easy"; nav pages for Zero Knowledge, Data Residency; compliance list GDPR, HIPAA, NIS2, CCPA, FINRA, Swiss DSG; industry pages (healthcare, finance, legal, IT, HR).
**Inferred:** Privacy-first European/Swiss brand selling to regulated SMB and mid-market; sharing is an extension of an encrypted drive.

## Product & Features

**Observed:** SecureCloud (Professional, Business, Business Pro, Enterprise); Engage data rooms; FileSharing (Pay As You Go, Business, Enterprise); eSign add-on; Outlook/Gmail plugins; Tresorit Send (free, sign-up-less encrypted link transfer, older sources: up to 5 GB, optional password and expiry); S3-compatible API.

### Required answers

| Question                | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Post-quantum claims     | Blog "post quantum cryptography. the future of encryption has begun", 2025-11-26: "we are gradually integrating post-quantum cryptography into our proven security architecture"; hybrid classical + PQ; ECC-based E2EE "remains at the core". No product detail or timeline; which features are live is not stated. A search snippet quotes a Tresorit post: "uses ML-KEM-1024... to be deployed in a hybrid setup" (future tense, not read in full). Homepage and pricing pages: not observed. |
| Self-hosting            | Not observed on homepage or pricing, as of 2026-12-18. Data residency options (EU or 12 locations); Enterprise "custom deployment", "bring your own Azure".                                                                                                                                                                                                                                                                                                                                      |
| Key ownership           | Zero-knowledge E2EE is the stated model (nav page not read). BYOK/HSM of customer's own: not observed.                                                                                                                                                                                                                                                                                                                                                                                           |
| Post-open controls      | FileSharing: link expiry, password, open limit, notifications; allowed viewers, require email, "disabling download and print"; "revoke access anytime"; dynamic watermarks (Business Pro / Enterprise); advanced link tracking. Remote or local wipe on devices (homepage). Screenshot blocking: not observed. Once a recipient downloads (where allowed), file-level control: not observed.                                                                                                     |
| Office / PDF / image    | Office editing in SecureCloud (Professional+); viewer formats for link sharing not observed.                                                                                                                                                                                                                                                                                                                                                                                                     |
| Browser without install | Web access and links; recipients of FileSharing/Send open links in a browser (inferred from link model; install requirement for viewing not observed).                                                                                                                                                                                                                                                                                                                                           |

## Pricing

| Plan                              | Price                                                                        | Notes                                      |
| --------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------ |
| SecureCloud Professional          | amount not extracted                                                         | 1 user, 4 TB, 10 GB files                  |
| Business                          | amount not extracted, per user per month                                     | min 3 users, 15 GB files                   |
| Business Pro                      | amount not extracted, per user                                               | min 5 users, dynamic watermarks, analytics |
| Enterprise                        | not public                                                                   | custom                                     |
| FileSharing Pay As You Go         | "Start at EUR0 and pay only for what you share" (10 credits per transaction) | 14-day trial                               |
| FileSharing Business / Enterprise | not extracted / not public                                                   | Enterprise from 50 users                   |
| Engage                            | Business listed on Capterra at $174.60/month (third-party)                   | 14-day trial                               |
| Tresorit Send                     | free (older sources, unverified currently)                                   | 5 GB                                       |

Pricing pages exist; the fetch tool omitted the numeric values. Unverified.

## Customers & Social Proof

Homepage logos (from image file names): DB Schenker, Konica, The NotCo, DRK, Trade Republic, Northwave, AMATAS. Reviews (snippets; G2 403): G2 about 4.5 from 257-260 reviews; comparison pages 4.5 vs pCloud 4.3, ShareFile 4.2. Capterra: reported higher than G2, number not captured.

## SEO & Content Strategy

Traffic/rank/backlinks/keywords: unavailable (no SEO data source connected). Observed: active blog with PQC posts (2025-11-26 and a standards explainer), product news, podcast, knowledge base, comparison page, German version.

## Strengths & Weaknesses

**Strengths**

- Public hybrid-PQC commitment (2025-11-26) with a named NIST-standard direction.
- Mature E2EE product, Swiss Post ownership, data residency, strong rating counts.
- Free Send and a pay-as-you-go FileSharing entry.

**Weaknesses (as observed)**

- PQC scope and timeline not stated; no self-hosted option observed.
- Post-open control is link-level (download/print disabled, expiry, revoke), not shown as file-level after download; no capture protection observed.
- Per-seat storage model, not a rights-management product per se.

## Competitive Implications for RUDRM

- **Observed:** Tresorit publicly claims PQC integration since Nov 2025. **Implication:** RUDRM cannot claim to be the only PQ-aware sharing product; its distinction is open source, PQ on every link of a viewer-based DRM, and specific post-open tiers.
- Tresorit Send is the "free, simple" alternative: RUDRM should not compete on convenience of one-off transfer.
- Concede: managed polish, compliance program, support. Do not say Tresorit "lacks" PQ or self-hosting without the dated qualifier.

## Raw Data Sources

`docs/competitor-profiles/raw\tresorit\2026-12-18\` : scrapes/homepage-products.md, pricing.md, pqc.md; reviews/reviews.md. Failed: G2 (403); numeric prices not extracted; support.tresorit.com Send FAQ fetch returned 403 (Send details from search snippets). No embedded instructions to AI observed.
