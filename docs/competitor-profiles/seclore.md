# Seclore - Competitor Profile

> **Dated snapshot — generated 2026-12-18.** Pricing, roadmaps and product facts are time-sensitive and several rest on search snippets; re-check the vendor's current page before citing anything here. Evidence lives in `raw/<slug>/2026-12-18/`. The comparison record is [_summary.md](_summary.md).

**URL:** https://www.seclore.com
**Generated:** 2026-12-18
**Depth:** Deep (limited by blocked review sites and no SEO data; see Raw Data Sources)

Convention: **Observed** = seen on a page or snippet fetched 2026-12-18. **Inferred** = my reading. **Implication** = for RUDRM.

## At a Glance

| Item           | Observed                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| Category       | Data security platform ("Data Security Intelligence", ARMOR) with EDRM module                            |
| HQ / size      | Milpitas, CA per third-party sources; headcount estimates conflict (279-493), unverified                 |
| Funding        | $27M Series C, May 2022; total reported about $45-46M (sources differ)                                   |
| Pricing        | Not public; "Contact Sales"; EDRM tiers Essential / Enterprise / Elite                                   |
| Deployment     | Cloud, on-premises, air-gapped (EDRM page)                                                               |
| Review ratings | Search snippets only: Gartner Peer Insights 4.6 (72 reviews); G2 4.6 (15 reviews). Not verified on pages |
| SEO            | unavailable (no SEO data source connected)                                                               |

## Positioning & Messaging

**Observed:** Homepage headline "Data Security Intelligence" / "Embrace AI Fearlessly"; "Trust and control your data and achieve compliance wherever people and AI work." Flow Discover, Context, Enforce, Prove. Taglines: "Built-in, Not Bolted-on", "Ubiquitous, Not Bounded". EDRM is one module beside DSPM, AI-DLP and classification. A Glean partnership was announced Aug 2026 (press release found via search).
**Inferred:** Positioned as an AI-era data-security platform for large enterprises, not as a standalone document viewer. EDRM is a component.

## Product & Features

| Question                        | Observed                                                                                                                                                                                                                                                                                                                                                                     | Source                              |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Post-quantum claims             | PQC readiness page names ML-KEM, ML-DSA, SLH-DSA as a commitment ("committed to adopting algorithms standardized by NIST"). Shipped per page: AES-256 for files, keys stored and served separately. Favors hybrid schemes (not stated as deployed). Review of crypto use "underway". Roadmap section has no milestones or dates. Pricing page: AES 256-bit and RSA 2048-bit. | /platform/pqc-readiness/, /pricing/ |
| Self-hosting / on-prem          | "in the cloud, on-premises, and even in air gapped environments"                                                                                                                                                                                                                                                                                                             | /platform/edrm/                     |
| Key ownership (BYOK/HSM)        | Not observed on pages checked (EDRM page, pricing, PQC page, one web search). Keys "stored and served separately from protected files". Not evidence of absence.                                                                                                                                                                                                             | -                                   |
| Post-open controls              | Dynamic watermark (username, date, time); restrict screenshot, printing, copying text; instant remote revoke; geo-fencing (pricing page); audit                                                                                                                                                                                                                              | /platform/edrm/, /pricing/          |
| Office / PDF / images           | Word, Excel, PowerPoint in M365 observed. PDF and image formats: not observed on EDRM, pricing or homepage pages                                                                                                                                                                                                                                                             | /platform/edrm/                     |
| Browser viewing without install | "in-browser or native applications" (no detail on what is installed)                                                                                                                                                                                                                                                                                                         | /platform/edrm/                     |
| Integrations                    | M365, SharePoint, file servers, Broadcom/Symantec, Forcepoint, Skyhigh, Spirion, IdP/SSO, SIEM                                                                                                                                                                                                                                                                               | homepage                            |

**Not checked:** docs.seclore.com, EDRM Evaluation Checklist PDF (fetch exceeded size limit), changelog.

## Pricing

| Plan                                                          | Price      | Notes                                         |
| ------------------------------------------------------------- | ---------- | --------------------------------------------- |
| EDRM Essential / Enterprise / Elite                           | Not public | Contact Sales; feature split not captured     |
| Packages: protection, discovery and classification, analytics | Not public | Contact Sales                                 |
| Support                                                       | Not public | Standard and Platinum business support listed |

## Customers & Social Proof

**Observed:** Testimonials: a chemical manufacturer (500,000+ documents, 500+ monthly active users), capital equipment manufacturer, American Auto Co., Shilpa Medicare. Case studies named by search: Maruti Suzuki, Indian Bank, Fugro, Taikisha. Awards: Cyber Defense Awards 2024, CRN 2025, Fortress 2024; Forrester Data Security Platforms Landscape Q3 2026 (notable vendor).
**Reviews (search snippets only):** Gartner Peer Insights 4.6 (72 reviews); G2 4.6 (15, "Data-Centric Security Platform" listing). G2 and Capterra pages returned HTTP 403. Review themes: unavailable.

## SEO & Content Strategy

Traffic, domain rank, backlinks, keywords: unavailable (no SEO data source connected).
**Observed content signals:** Dedicated PQC readiness page and nav entry; customer case-study library; press releases; evaluation-checklist PDF; docs site exists (not read). Blog/changelog cadence not checked.

## Strengths & Weaknesses

**Strengths**

- Breadth: classification, DSPM and EDRM in one platform (homepage).
- Deployment range including air-gapped (EDRM page).
- Real named customers and case studies; 4.6 averages in snippets across Gartner/G2.
- Published PQC page naming the NIST algorithms, so it is further along in messaging than silence.

**Weaknesses (as observed)**

- PQC is stated as a commitment with no dates or shipped components on the page; shipped crypto cited is AES-256 and RSA 2048 (PQC page, pricing page).
- Pricing not public; trial/self-serve not observed.
- Closed source (not observed to be otherwise; repository not found in checks).

## Competitive Implications for RUDRM

- **Implication:** Do not claim "no vendor addresses PQ". Seclore publishes a PQC readiness page. Accurate dated wording: as of 2026-12-18 Seclore's page names ML-KEM, ML-DSA and SLH-DSA as a commitment and gives no shipped PQC component or dates; RUDRM ships ML-KEM-768 lease wrapping and ML-DSA-65 licenses (per CLAUDE.md). Re-check before launch.
- **Implication:** Seclore offers on-prem and air-gapped, so "self-hosted" alone does not differentiate; open source, auditable code and no sales gate do.
- **Implication:** RUDRM is not competing on breadth (DSPM, classification, formats). Do not imply parity.
- **Inferred:** The audience that wants a platform and a vendor contract is not RUDRM's audience; the overlap is teams that want to inspect the crypto.

## Raw Data Sources

Raw files: `docs/competitor-profiles/raw\seclore\2026-12-18\scrapes\homepage-pricing-pqc-edrm.md`, `...\reviews\review-sites.md`.
Fetched: seclore.com, /pricing/, /platform/pqc-readiness/, /platform/edrm/, /products/enterprise-digital-rights-management/. Blocked: G2, Capterra (403). Failed: EDRM checklist PDF (size). Search snippets: ratings, funding, case studies, headcount. No AI-directed instructions found in any page.
