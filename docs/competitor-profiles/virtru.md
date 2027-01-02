# Virtru - Competitor Profile

> **Dated snapshot — generated 2026-12-18.** Pricing, roadmaps and product facts are time-sensitive and several rest on search snippets; re-check the vendor's current page before citing anything here. Evidence lives in `raw/<slug>/2026-12-18/`. The comparison record is [_summary.md](_summary.md).

**URL:** https://www.virtru.com
**Generated:** 2026-12-18
**Depth:** Deep (homepage, pricing, PQC blog, Share page, Keystore via search snippets, reviews via snippets).

## At a Glance

| Item               | Value                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| What it is         | Data-centric security platform: Data Harbor Platform on OpenTDF, plus apps (email encryption, Share, Collaborate)              |
| Stated scale       | "6,100+ customers" (homepage, vendor claim)                                                                                    |
| Post-quantum       | Blog dated 2026-12-10 describes a PQ assessment and ML-KEM hybrid plan; some live, rest "scheduled to be delivered in Q1 2027" |
| Self-host          | Yes for the platform: "self-managed, fully air-gapped, VPC, or the managed Virtru Cloud" (homepage)                            |
| Customer-held keys | Private Keystore (customer-held keys, HSM via PKCS#11 and KMIP, per search snippets)                                           |
| Price entry        | $119/month billed annually, 5 licenses (Starter)                                                                               |
| Reviews            | G2 4.4 (about 418, email product), Capterra 4.6 (about 38) - search snippets                                                   |
| SEO metrics        | unavailable (no SEO data source connected)                                                                                     |

## Positioning & Messaging

**Observed:**

- Homepage headline: "Control what others do with your data. Including AI agents." Tagline: "Govern the data, not the app or the agent."
- Compliance-led (CMMC, ITAR, CJIS, HIPAA, FedRAMP) and government/enterprise logos.
- Developer angle: SDKs, gRPC/HTTP, CLI, MCP, OpenTDF open source.

**Inferred:** Moving from email encryption toward an AI-agent data-governance platform. Core buyer is IT/compliance in regulated and public-sector organizations.

## Product & Features

**Observed:** Data Harbor Platform (policy, identity, key layer); Virtru Share (encrypted files up to 15 GB, no recipient account); Collaborate (FedRAMP-authorized workspaces, SharePoint and desktop); Email for Gmail, Outlook, Microsoft 365, mobile; Email Gateway; Secure Reader; Private Keystore; ABAC policy.

### Required answers

| Question                | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Post-quantum claims     | Blog "Post-Quantum Cryptography: Where Virtru Stands as Encryption's Shelf Life Shrinks", John Ackerly, 2026-12-10 (virtru.com/blog/post-quantum-cryptography-virtru). Names ML-KEM (FIPS 203; ML-KEM-1024 per CNSA 2.0), hybrid keys pairing ML-KEM with a classical algorithm, AES-256-GCM, hybrid PQ TLS 1.3. Covers Data Harbor, Cloud, Email (Virtru-managed keys), Share, Collaborate, Private Keystore. "Remaining capabilities are scheduled to be delivered in Q1 2027"; the page does not date which items are live. Customers can rewrap an existing key under a PQ key or re-encrypt. No PQ statement about OpenTDF itself. The homepage and pricing page do not mention it. Which parts are shipping today: unverified (the fetch summary elided detail). |
| Self-hosting            | Yes. Homepage lists self-managed, air-gapped, VPC and managed Cloud. Search snippet: Virtru's own comparison page calls OpenTDF "Self-Hosted / DIY" with community support and no SLA. Virtru Share runs on Virtru Cloud (managed SaaS).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Key ownership           | Private Keystore: customers hold private keys in a location of their choice (homepage); HSM via PKCS#11 and KMIP, validated with Atos TrustWay (datasheet snippet). Share page: pair with Keystore "for true end-to-end encryption". Compliance plan and Enterprise offer "private encryption key hosting" and Google Workspace CSE. Default Cloud keys are Virtru-managed ("Virtru-managed keys" in the PQ blog).                                                                                                                                                                                                                                                                                                                                                     |
| Post-open controls      | Expiry, revoke any time, watermark after sharing (Share page). Support-article snippet: with watermark on, recipients open only in Secure Reader, email watermarked, no local decrypted copy; webinar snippet says a download option saves a link back to the reader. Copy/print/screenshot controls: not observed on pages checked.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Office / PDF / image    | Watermark supported for .docx, .pptx, .xlsx (support snippet). Other formats not stated on the Share page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Browser without install | Share: recipients need no account ("without requiring an account"); Secure Reader is the viewer. Whether it needs an install: not observed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Pricing

| Plan       | Price                                  | Notes                                                              |
| ---------- | -------------------------------------- | ------------------------------------------------------------------ |
| Starter    | $119/month billed annually, 5 licenses | encrypted email and attachments, expiry and revoke, BAA            |
| Business   | $219/month annually, 5 licenses        | adds file send/receive, branding, SIEM audit data                  |
| Compliance | $499/month annually, 5 licenses        | adds FedRAMP moderate, FIPS 140-3, private key hosting, workspaces |
| Enterprise | not public (custom)                    | over 50 employees or advanced needs                                |

Source: virtru.com/pricing, 2026-12-18. "Per user" basis not stated beyond "5 licenses".

## Customers & Social Proof

**Observed:** "6,100+ customers"; logos JPMorganChase, Capital One, Salesforce, GDIT, U.S. Air Force, U.S. DoD, Berkeley, Netflix, E.ON Next, Brown University, Toast (homepage; logo presence is not proof of a given product's use).
Reviews (search snippets; G2/Capterra pages not fetched directly after sister sites returned 403): G2 4.4/5 (about 418 reviews, Email Encryption product, Sept 2026 snapshot; seller 505 reviews); Capterra 4.6 (38-39 reviews). Gartner Peer Insights hosted on virtru.com.

## SEO & Content Strategy

- Traffic, rank, backlinks, keywords: unavailable (no SEO data source connected).
- Observed: blog "Decrypted", podcast, newsroom, product updates, resource library, webinars; compliance and CMMC content; a fresh PQC post and an AI-agent governance post (search results). Cadence not measured.

## Strengths & Weaknesses

**Strengths**

- Only one of the three with a dated, algorithm-specific PQ statement and a self-managed option (evidence above).
- Open-source core (OpenTDF) and customer-held keys with HSM support.
- Government credentials (FedRAMP moderate, FIPS 140-3, CMMC/ITAR support) and large customer logos.
- Public entry pricing.

**Weaknesses**

- PQ delivery partly future (Q1 2027) and not itemized.
- Free-standing document viewing controls (copy, print, screenshot blocking) not observed; focus is email and file encryption.
- Share and Collaborate run on Virtru Cloud; self-hosting is the platform/OpenTDF route and is "DIY" per its own page.
- Hybrid pricing and product sprawl (many apps).

## Competitive Implications for RUDRM

- **Observed:** Virtru published a PQ statement on 2026-12-10. Virtru was not among the vendors in the 2026-12-12 check recorded in the context doc.
- **Implication (high priority):** The line in `.agents/product-marketing.md` ("no document-DRM vendor documents post-quantum key exchange") needs re-dating and rewording. Virtru is a secondary competitor (data-centric encryption and sharing, not a document viewer with capture protection), so a safe wording is "among document-rights-management products we checked on 2026-12-18, none we found documents post-quantum key exchange in a shipped viewer", and name Virtru and Tresorit as exceptions on adjacent products. Do not say "first" or "only".
- Differentiate on what Virtru does not show: capture-protected viewer, per-person tiers, revocation of open screens, auditable end-to-end source. Concede its stronger compliance and self-host/HSM story today. Opportunity: OpenTDF is open and Apache-licensed; RUDRM could be positioned as complementary rather than rival (not verified license; check before claiming).

## Raw Data Sources

`docs/competitor-profiles/raw\virtru\2026-12-18\` : scrapes/homepage.md, pricing.md, pqc-keys-share.md; reviews/reviews.md.
Failed: /data-protection-platform/private-keystore (404); G2 not fetched. Keystore/HSM and watermark details are search snippets. No embedded instructions to AI observed.
