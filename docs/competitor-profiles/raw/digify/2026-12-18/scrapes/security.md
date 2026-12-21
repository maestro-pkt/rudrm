Source: https://digify.com/security.html | Fetched: 2026-12-18 | Method: WebFetch

- "We use AES-256 Encryption algorithm to encrypt your files."
- In transit: TLS, 2,048-bit keys.
- Envelope scheme: data key encrypted with master key; keys in AWS KMS; "Encryption and decryption of file keys happen in Hardware Security Modules (HSM) in the KMS." "The KMS is certified for FIPS-2 level of security." (vendor wording)
- "Digify is ISO 27001 certified" (ISO/IEC 27001:2022).
- Hosted on AWS globally; "99.9% SLAs"; no specific regions on this page.
- Not addressed on page: post-quantum, on-prem. Screen Shield behaviour not described.
- Search (WebSearch, site digify.com, "post-quantum"/"quantum"): no quantum mention found in results; a file-sharing page states AES-256 and RSA-2048.

Failed fetches (404): digify.com/security, /persistent-protection-after-download, /screen-shield.html. /pricing and /pricing/ and /pricing.html returned empty (likely JS-rendered).
