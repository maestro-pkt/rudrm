# Competitor Summary: RUDRM

> **Dated snapshot — generated 2026-12-18.** Pricing, roadmaps and product facts are time-sensitive and several rest on search snippets; re-check the vendor's current page before citing anything here. Evidence lives in `raw/<slug>/2026-12-18/`. The comparison record is [_summary.md](_summary.md).

**Generated**: 2026-12-18 · **Depth**: deep profile, 10 profiles (Adobe DRM covers three products) · **Method**: WebFetch and WebSearch only. G2, Capterra and Gartner returned 403 for most vendors, so ratings are search snippets. SEO metrics are unavailable (no SEO data source connected). Fasoo's own sites returned 403, so its profile rests on snippets and third-party pages. Raw data is in `raw/<slug>/2026-12-18/`; some raw files are summarized extractions, not verbatim pages.

Observed facts below come from the individual profiles. "Not observed" never means "absent".

## Landscape

The field splits in three. Enterprise IRM (Seclore, Fasoo, Microsoft Purview) is broad and sold through sales. Publisher and PDF DRM (Locklizard, Vitrium, FileOpen, Adobe) is narrower and mostly PDF-centered. Secure sharing and data rooms (Digify, Virtru, Tresorit) are SaaS-first. None is open source in what was checked. Post-quantum claims have started to appear, mostly as roadmap statements.

## Comparison

| Vendor            | Self-host / on-prem           | Customer-held keys                                                    | Post-quantum (observed)                                                         | Post-open controls                                         | Pricing                                             |
| ----------------- | ----------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------- |
| Seclore           | Cloud, on-prem, air-gapped    | BYOK/HSM not observed                                                 | Names ML-KEM, ML-DSA, SLH-DSA as a commitment; no dates or shipped component    | Watermark, screenshot/print/copy limits, remote revoke     | Not public                                          |
| Fasoo             | On-prem listed (snippet)      | Not observed                                                          | News report: Enterprise DRM v6 phased PQC from early 2027; no algorithms        | 230+ formats (snippet)                                     | Not public                                          |
| Microsoft Purview | Cloud service                 | BYOK, Double Key Encryption (breaks several Office features)          | Microsoft targets PQC by 2029; none observed for RMS/Purview                    | Revoke-after-share and screenshot controls not verified    | M365 E3 $39, E5 $60 per user/month (search summary) |
| Locklizard        | "Own server" license          | Keystore on user's machine; vendor hosts licensing unless self-hosted | None (AES remark only)                                                          | PDF only on pages checked                                  | Quote-only                                          |
| Vitrium           | Not observed                  | Not documented                                                        | None observed                                                                   | Office, images, video/audio; browser viewer                | Not captured                                        |
| FileOpen          | On-premise                    | Under licensee control                                                | None observed                                                                   | Office and PDF; plugin or BrowserUX                        | Not captured                                        |
| Adobe DRM         | ACS (ebooks)                  | n/a                                                                   | None observed                                                                   | LiveCycle RM end of support 2020 (search summary)          | Acrobat from $14.99/month                           |
| Digify            | SaaS only observed            | Vendor-held KMS                                                       | None observed                                                                   | Stated revoke after download; screen capture "discouraged" | Conflicting third-party figures                     |
| Virtru            | Self-managed, air-gapped, VPC | Private Keystore; HSM via PKCS#11/KMIP (snippet)                      | Blog 2026-12-10: ML-KEM, hybrid keys, hybrid TLS 1.3; part live, part "Q1 2027" | Not assessed in detail                                     | $119/$219/$499 per month                            |
| Tresorit          | Not observed                  | Not observed                                                          | Blog 2025-11-26: "gradually integrating" hybrid PQ                              | Link controls, dynamic watermarks on higher tiers          | From EUR 0 (pay as you go)                          |

## Positioning map (inferred)

- **Open and auditable versus closed**: RUDRM alone sits at "open and self-hosted by default". FileOpen and Locklizard are the closest on self-hosting but are commercial and closed.
- **Breadth versus focus**: Seclore, Fasoo and Purview cover many formats and workflows. RUDRM is narrow (text, images, documents, Word and PowerPoint clips).

## Takeaways

1. **The "no vendor documents post-quantum" line is no longer safe.** Seclore, Fasoo, Virtru and Tresorit each have a public PQ statement, mostly roadmap. Use dated, narrow wording and re-check before the January 2027 launch.
2. **Open source plus self-hosting is the clearest remaining gap in what was checked.** Closest self-host options are commercial. Treat as a hypothesis until confirmed in vendor docs or trials.
3. **Customer-held keys are common among enterprise and some publisher tools** (Purview DKE, Virtru, FileOpen), so key ownership alone will not differentiate RUDRM. End-to-end auditability may.
4. **Competitors' capture controls are mostly deterrence.** Digify states screen controls "when needed" and "discourages" capture. RUDRM's Tier E capture exclusion is concrete, but RUDRM's own limits (T-20) must be stated alongside.
5. **Adobe is not a live competitor in the usual sense.** Ebook DRM moved to Wipro Engineering (July 2025), and LiveCycle RM support ended per a search summary.

## Gaps and unverified items

- Ratings (G2, Capterra, Gartner) are snippets only.
- Virtru's live-versus-planned PQ split, Tresorit Send limits, Purview revoke and screenshot controls, Vitrium and FileOpen pricing, and Adobe's lifecycle table were not confirmed on primary pages.
- Customer logos were not obtained for Fasoo.
- No page contained instructions aimed at AI.

## Suggested replacement for the PQ line in `.agents/product-marketing.md` (applied in substance)

"As of 2026-12-18, among the vendors we checked, we found public post-quantum statements from Seclore, Fasoo, Virtru and Tresorit, mostly as roadmaps. RUDRM ships ML-KEM-768 lease key delivery and ML-DSA-65 licenses today." Verify each vendor's current page before publishing. (Applied in substance at `.agents/product-marketing.md`'s 2026-12-18 note, which is the live wording.)
