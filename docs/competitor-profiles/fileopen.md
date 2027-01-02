# FileOpen - Competitor Profile

> **Dated snapshot — generated 2026-12-18.** Pricing, roadmaps and product facts are time-sensitive and several rest on search snippets; re-check the vendor's current page before citing anything here. Evidence lives in `raw/<slug>/2026-12-18/`. The comparison record is [_summary.md](_summary.md).

**URL:** https://www.fileopen.com  
**Generated:** 2026-12-18  
**Depth:** Deep (homepage, pricing, encryption, why-FileOpen, blog; /browserux 404; reviews via search snippets)

## At a Glance

| Item        | Observed                                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| Category    | Document security via PDF security-handler plugin plus cloud/on-prem permission servers (RightsManager, RightsServer, SDK) |
| History     | Software since 1997 (vendor); "over 20 years"                                                                              |
| Hosting     | Hosted or on-premise (Enterprise tier)                                                                                     |
| Pricing     | Tiers named; no amounts; quote                                                                                             |
| Reviews     | G2 seller page: 4.0 from 1 review (2022), search snippet                                                                   |
| SEO metrics | unavailable (no SEO data source connected)                                                                                 |

## Positioning & Messaging

**Observed:** "Control access to valuable information, at scale." Targets businesses, high-volume digital publishers, library systems (Controlled Digital Lending). Claims zero software installation or passwords for end users, while the nav also offers "Get the Plugin". Extends identity controls (SAML/SSO) to files wherever hosted.  
**Inferred:** An infrastructure component that publishers and enterprises wire into existing systems, via a developer toolkit.

## Product & Features

**Observed:**

- Formats: PDF, plus Word, Excel, PowerPoint in native formats (Office support listed under Enterprise). Standalone images: not observed.
- Crypto: PDF Security Handler (ISO 32000); AES algorithm/key length not observed in the extraction. **Post-quantum: not observed** (encryption page, blog).
- **Key ownership:** keys "always under the licensee's control", per-document unique keys recommended, HSM possible; in hosted mode FileOpen says it "never has access to customers' documents". This is the clearest key-custody statement of the three vendors.
- **Self-hosting:** yes, on-premise operation (Enterprise tier), controlled by licensee.
- **Post-open controls:** print restriction and metered printing, screenshot blocking (named on homepage; no detail seen), dynamic watermarking, expiry, embargo, revocation any time, annotations, usage monitoring, offline permission.
- **Browser without install:** BrowserUX announced; Basic tier lists in-browser viewing. Desktop use needs a FileOpen client plugin in Acrobat/Reader (client builds released: B1020, 2026-11-23). Sharebot adds Slack.

## Pricing

| Plan       | Price      | Notes                                                                                                   |
| ---------- | ---------- | ------------------------------------------------------------------------------------------------------- |
| Basic      | Not public | Cloud encryption, in-browser viewing, email/PIN auth, watermarks, print/copy toggles, expiry/revocation |
| Pro        | Not public | + policy sets, downloads, metered print, custom watermarks, annotations                                 |
| Enterprise | Not public | + on-premise, SSO, MS Office, multiple admins, unlimited end-users                                      |

Annual subscription; no per-seat cost or royalty for most one-to-many publishing; resale of the encryption service not permitted.

## Customers & Social Proof

**Observed:** one named testimonial (The ITB Group, "over a decade"). Adobe and Microsoft digitally sign the clients (vendor claim). No customer logos observed. G2 4.0 from 1 review (2022, snippet); no Capterra listing found by search (not proof of absence).

## SEO & Content Strategy

SEO metrics: unavailable (no SEO data source connected). **Blog observed:** mostly client build releases (Nov 23 2026, Apr 29 2025 etc.), plus Sharebot for Slack, a Disney/Slack breach post, preventing AI scraping of PDFs, BrowserUX. Low cadence of thought-leadership; quantum: no mention.

## Strengths & Weaknesses

**Strengths:** key custody with the licensee, documented; on-premise; 25-year track record; Office plus PDF; no per-seat fees; works with any compliant PDF viewer; Slack and library (CDL) niches.

**Weaknesses (as of 2026-12-18):** no post-quantum claim observed; Acrobat/Reader plugin dependency for the strongest mode; page contradicts itself on "zero installation" vs "Get the Plugin"; negligible public reviews; pricing hidden; closed source; no image support observed; screenshot blocking unexplained.

## Competitive Implications for RUDRM

- **Observed:** FileOpen already offers self-hosted, licensee-held keys and Office support, so those are not RUDRM differentiators on their own.
- **Inferred:** Its model depends on Adobe's plugin ecosystem; RUDRM's own viewer avoids that.
- **Implication:** Differentiate on open source and audit, post-quantum key delivery, images, and a purpose-built capture-protected viewer; respect their longevity and key-custody story. Use dated wording ("not observed on fileopen.com pages checked 2026-12-18").

## Raw Data Sources

`docs/competitor-profiles/raw\fileopen\2026-12-18\scrapes\{home-pricing,encryption-why-blog}.md`, `...\reviews\reviews.md`. 404: /browserux. Not fetched: about, access controls, watermarking, developer toolkit, Capterra/G2 pages directly.
