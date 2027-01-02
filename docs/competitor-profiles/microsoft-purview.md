# Microsoft Purview Information Protection / Azure RMS - Competitor Profile

> **Dated snapshot — generated 2026-12-18.** Pricing, roadmaps and product facts are time-sensitive and several rest on search snippets; re-check the vendor's current page before citing anything here. Evidence lives in `raw/<slug>/2026-12-18/`. The comparison record is [_summary.md](_summary.md).

**URL:** https://learn.microsoft.com/en-us/purview/information-protection (product); https://www.microsoft.com/en-us/security/business/microsoft-purview (marketing)
**Generated:** 2026-12-18
**Depth:** Deep (docs-focused; marketing pages partly unreachable, see Raw Data Sources)

## At a Glance

| Item               | Observed                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| What it is         | Label-based classification plus encryption (Azure Rights Management service), part of Microsoft Purview                  |
| Hosting            | Microsoft cloud service; AD RMS on-prem is the legacy path. Exchange on-prem needs an RMS connector to the cloud service |
| Key ownership      | Microsoft-managed (default), BYOK (Azure Key Vault), or Double Key Encryption (second key held by customer)              |
| Post-quantum claim | Not observed for Purview/RMS. Microsoft states a company-wide target of PQC by 2029                                      |
| Pricing            | Bundled in Microsoft 365 plans; list prices below; Purview Suite listed separately                                       |
| Review ratings     | G2/Capterra blocked (403). Gartner Peer Insights 4.2 (26 ratings), snippet only                                          |

## Positioning & Messaging

**Observed.** Purview is presented as a "unified data security and governance platform for the AI era". Information Protection is described as helping you "discover, classify, and protect sensitive information wherever it lives or travels". Plans named on the marketing page: Microsoft 365 E5, Purview Suite, pay-as-you-go.
**Inferred.** The buyer is an organization already on Microsoft 365 and Entra ID, treating rights management as one feature of a compliance suite rather than a standalone product.
**Implication.** RUDRM should not be framed against Purview as a suite. It compares on one narrow axis: key control and auditability for named-recipient documents.

## Product & Features

**Observed (learn.microsoft.com):**

- Sensitivity labels can apply encryption through Azure RMS: assign permissions to users or groups, set expiry and offline-access limits, add a dynamic watermark. The user who applies the label is the RM issuer and always has Full Control.
- Usage rights include View, Edit/Save, Forward, Reply, Reply All; Comment exists in the SDK but Office does not support it. Opening content grants a use license (a certificate with rights, key and optional expiry).
- Office for Windows can apply encrypted labels offline; other platforms need to be online to apply them. Users need not be online to open content (use license).
- Recipients outside the tenant: Microsoft accounts work with Office 365 apps and the Purview Information Protection viewer; Google federation and one-time passcode work only for email via Exchange Online.
- Double Key Encryption: two keys, one in customer control and one in Azure; viewing needs both. DKE files cannot be opened in Office for the web, and coauthoring, eDiscovery, DLP and search do not work on them in SharePoint/OneDrive; desktop apps are required.
- Tenant key: Microsoft-managed, BYOK, or DKE. Exporting the tenant key from Microsoft is a support case taking several days, with standard support charges.

**Post-open controls.** Copy and print are controlled as rights. Dynamic watermark observed. Screenshot blocking: not observed on pages checked, as of 2026-12-18. Revoke after sharing and document tracking: not verified in this run (the page was not fetched); do not claim either way.
**Formats.** Office files, email and PDF via the labeling client are the usual scope; this exact list was not extracted this run.
**Browser viewing without install.** Office for the web for standard labeled files where SharePoint/OneDrive labels are enabled (documented as a precondition); not for DKE. Fully verified matrix: not observed.
**Self-hosting.** Not observed for the current service. Customer-held key via DKE is the nearest option, and its key service is customer-operated.

## Pricing

| Item                    | Observed                                                                             | Source                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Microsoft 365 E3        | US$39/user/month with Teams (from 2026-07-01)                                        | Search summary of Microsoft licensing announcement; Microsoft price page timed out. Unverified |
| Microsoft 365 E5        | US$60/user/month with Teams                                                          | Same                                                                                           |
| Purview Suite           | Listed at US$4.80; unit not clear                                                    | Same, unverified                                                                               |
| Plan-to-feature mapping | Advanced features appear under E5 / Purview Suite columns in the service description | learn.microsoft.com service description (updated 2026-11-19); full matrix not extracted        |

DKE licensing: points to the service description; exact plan not extracted. Verify before quoting.

## Customers & Social Proof

Not observed on pages checked. Reviews: G2 and Capterra returned 403. Search snippets, labeled as such: G2 reviewers mention a steep learning curve and setup/admin difficulty, and praise automatic classification and Microsoft integration; Gartner Peer Insights 4.2 from 26 ratings; Capterra listing showed 0 reviews.

## SEO & Content Strategy

Traffic, keywords, backlinks: unavailable (no SEO data source connected). Content signals: extensive Microsoft Learn documentation, a security blog with a quantum-safe series (2025-08-20, 2026-06-30), Purview positioned around AI.

## Strengths & Weaknesses

**Strengths (evidence)**

- Native in Office and Outlook; bundled with plans many buyers already own (service description).
- Offers customer-held key (DKE) and BYOK (rights-management-tenant-key).
- Rich rights model plus expiry and offline controls (usage-rights page).

**Weaknesses (evidence, from Microsoft's own docs)**

- DKE removes web viewing, coauthoring, eDiscovery, DLP and search.
- Default key is Microsoft-managed; key export takes a paid support case.
- External recipients are limited by authentication method.
- No PQC statement specific to the service found (Microsoft's blog names no products).

## Competitive Implications for RUDRM

- **Observed:** Microsoft says it targets PQC by 2029 and does not name Purview/RMS. **Inferred:** nothing is documented for rights-management key exchange. **Implication:** say "we found no Purview documentation of post-quantum protection for Azure RMS, checked 2026-12-18"; never "Microsoft has none". Re-check before launch, as Microsoft is actively moving.
- Customer-held keys exist at Microsoft (DKE) but cost web viewing and search. RUDRM's server and keys are the buyer's by default.
- RUDRM does not integrate with Microsoft 365 labels; the anti-persona (all-Microsoft shops wanting turnkey) fits Purview better.
- Avoid claiming RUDRM resists screenshots in Tier D; Purview's handling of screenshots was not observed either, so no comparison claim.

## Raw Data Sources

All under docs/competitor-profiles/raw\microsoft-purview\2026-12-18\. Fetched: information-protection, double-key-encryption, encryption-sensitivity-labels, rights-management-tenant-key, rights-management-usage-rights, security/business/microsoft-purview, Microsoft quantum-safe blog (2026-06-30), Purview service description (only grepped). Failed: microsoft365 plans-and-pricing (timeout), byok-price-restrictions (404), G2/Capterra (403). No instructions aimed at AI observed in any page.
