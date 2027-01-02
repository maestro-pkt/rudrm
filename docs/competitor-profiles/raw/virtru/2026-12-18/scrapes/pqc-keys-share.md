Fetched: 2026-12-18

1. https://www.virtru.com/blog/post-quantum-cryptography-virtru (WebFetch). Published Dec 10, 2026, John Ackerly, "Post-Quantum Cryptography: Where Virtru Stands as Encryption's Shelf Life Shrinks".

- Assessment completed across shipping and planned products on Data Harbor and Virtru Cloud. Search snippet: some capabilities live, remaining scheduled Q1 2027. Page does not date individual items.
- Names: ML-KEM (FIPS 203), ML-KEM-1024 per CNSA 2.0; hybrid keys pairing ML-KEM with classical; AES-256-GCM content encryption; TLS 1.3 hybrid post-quantum.
- Products covered: Data Harbor Platform, Virtru Cloud, Email (Virtru-managed keys), Share, Collaborate (+SDK), Private Keystore.
- No PQ statement about OpenTDF specifically. TDF described as open standard separating content encryption from key protection; per-object AES-256-GCM key protected separately; customers can rewrap existing key under a PQ key or re-encrypt.
- The fetch tool's summary elided some lines; which items are live today was not extracted.

2. Private Keystore (search snippets; page fetch 404 at /data-protection-platform/private-keystore): datasheet describes HSM-managed private keys via PKCS #11 and KMIP; validated with Atos TrustWay HSM. Virtru comparison page describes OpenTDF as "Self-Hosted / DIY" with community support, no SLA.

3. https://www.virtru.com/data-security-platform/virtru-secure-share (WebFetch): share files from desktop/cloud storage; integrations OneDrive, SharePoint, Teams, Google Drive, Zendesk; owners can watermark after sharing, revoke any time, set expiry; up to 15 GB, recipients need no account; runs on Virtru Cloud (managed SaaS); "pair Virtru Secure Share with the Virtru Private Keystore for true end-to-end encryption"; optional FIPS 140-3. File types and view-only not stated on page.
   Search snippets (support article): with watermarking on, recipients open only in Secure Reader, email address watermarked, no local decrypted copy; webinar: download option saves a link back to the reader; watermark supported for .docx .pptx .xlsx.
