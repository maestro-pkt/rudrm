# Locklizard - Competitor Profile

> **Dated snapshot — generated 2026-12-18.** Pricing, roadmaps and product facts are time-sensitive and several rest on search snippets; re-check the vendor's current page before citing anything here. Evidence lives in `raw/<slug>/2026-12-18/`. The comparison record is [_summary.md](_summary.md).

**URL:** https://www.locklizard.com  
**Generated:** 2026-12-18  
**Depth:** Deep (homepage, FAQ, purchase page, Lite launch post, blog index, search snippets; some pages 404/403)

## At a Glance

| Item         | Observed                                                                               |
| ------------ | -------------------------------------------------------------------------------------- |
| Category     | PDF DRM (Safeguard Lite / Safeguard / Safeguard Enterprise)                            |
| Scale claims | "Over 30,000,000 documents secured", "Over 10,000,000 end-users" (self-reported)       |
| Hosting      | Locklizard-hosted licensing (AWS), or self-hosted ("we allow you to host it yourself") |
| Pricing      | Quote-based; no figures on vendor pages checked                                        |
| Reviews      | G2: 0 reviews (search summary); Capterra: listing exists, blocked (403)                |
| SEO metrics  | unavailable (no SEO data source connected)                                             |

## Positioning & Messaging

**Observed:** Headline theme is PDF security "without passwords", with "NO insecure plugins or passwords" and no JavaScript. Pages criticize PDF passwords, data rooms, browser viewers and plugins. Sectors named: publishing, e-learning, government, healthcare, engineering, M&A. "One price for unlimited use" perpetual licenses; free 10-day trial.  
**Inferred:** Aimed at publishers and SMBs who want to sell or distribute PDFs and keep them off the open web.

## Product & Features

**Observed:**

- Formats: PDF only on pages checked. Office files and standalone images: not observed on homepage, FAQ, Lite post (as of 2026-12-18).
- Crypto: "US Government approved AES encryption" with public-key technology; Lite post says browser encrypts with AES-256-GCM before upload. Key length for full Safeguard in vendor text: AES-256 via blog posts (search snippet).
- **Post-quantum:** Not observed. Closest text: AES "should therefore be safe for many years, even factoring in quantum computing" (FAQ). That is a symmetric-cipher remark, not a PQC claim.
- **Key ownership:** keys held in an encrypted keystore on the user's computer; "licensing system transparently manages the document decryption keys". Licensing is hosted by Locklizard unless the customer self-hosts. Whether customers hold their own master keys in the hosted option: not observed.
- **Self-hosting:** yes, "own server" license (per server, single domain, no hosting fee).
- **Post-open controls:** copy/edit/save blocked; print limits and print-to-PDF blocking; dynamic watermarks (name, company, email, date/time; Lite: text only, image watermarks not in Lite); screen-grab blocking claimed (Lite post: not possible for iOS print-screen or third-party grabbers); instant revocation per user or document; expiry by date/days/views/prints; device and location locking; offline use after an initial online check.
- **Browser viewing without install:** a Web Viewer exists but the FAQ calls it "less secure than our installed Viewers". Desktop viewers (Win, Mac, iOS, Android) are free installs; USB viewer Windows-only.
- Integrations: API, command line, Ecommerce API, Web Publisher.

**Inferred:** Strongest where recipients will install a free viewer.

## Pricing

| Plan                                 | Price                                                                                                                 | Notes                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Safeguard Lite (launched 2026-04-20) | Not public                                                                                                            | Six packs by documents/customers; contact sales                                                      |
| Safeguard Standard / Enterprise      | Not public                                                                                                            | Annual, perpetual, or own-server; support 12% of license fee (first 12 months required); 5% card fee |
| Secure PDF Viewers                   | Free                                                                                                                  |                                                                                                      |
| Third-party figures (old, labeled)   | G2 2021 "from $500 a month"; SC Magazine just under $5,000 perpetual plus $1,495/yr support; SC World $2,495 one-year | Not vendor-published; may be out of date                                                             |

"Not public" means the vendor pages checked list no amounts.

## Customers & Social Proof

**Observed:** self-reported counts above; no named customers on the homepage extraction. G2 shows 0 reviews (search summary). Capterra product 127348 exists; rating not retrieved (403). Independent magazine reviews exist (SC Magazine, itnews), not read in full.

## SEO & Content Strategy

SEO metrics: unavailable (no SEO data source connected). **Observed blog (2026):** Dec 14 document retention; Sep 9 What is AES; Aug 28 PDF redaction failures; Aug 10 public vs private key vs passwords; Jul 21 PDF viruses; Apr 2026 Safeguard Lite launch. Educational security content, roughly monthly. One earlier explainer calls AES asymmetric, which is incorrect (flagged by search summary; not verified by me on the page).

## Strengths & Weaknesses

**Strengths (with evidence)**

- Self-host option exists today (purchase page "Own server").
- Perpetual license option and no per-reader fees (free viewers).
- Mature control set: print limits, device locking, revocation, offline.
- Long-running content marketing.

**Weaknesses / gaps (as of 2026-12-18)**

- PDF-only on pages checked; no Office or image protection observed.
- No post-quantum claim observed.
- Installed viewer is the stronger mode; Web Viewer is described by the vendor as weaker.
- Closed source; pricing hidden.
- Third-party snapshot suggests a thin public review base (G2 0 reviews).

## Competitive Implications for RUDRM

- **Observed:** Locklizard already offers self-hosting, so "self-hosted" alone is not a differentiator against it; open source auditability, post-quantum key delivery, images and per-person rules are the contrast.
- **Inferred:** Their free-viewer-install model resembles RUDRM Tier E; RUDRM's browser Tier D is closer to their "less secure" Web Viewer.
- **Implication:** Do not claim "only self-hostable DRM". Say "no post-quantum claim observed on locklizard.com, checked 2026-12-18". Respect their strength: mature print/device/expiry controls and perpetual pricing. RUDRM has no paid tier, so pricing contrast is "free, Apache-2.0", not "cheaper than a number" since theirs is unpublished.

## Raw Data Sources

`docs/competitor-profiles/raw\locklizard\2026-12-18\scrapes\{home,faq-and-purchase,safeguard-lite-blog}.md`, `...\reviews\reviews.md`. Blocked: Capterra (403). 404: /pricing/, /pdf-drm-software/, /safeguard-pdf-security/. Not fetched: about, customers, docs, changelog.
