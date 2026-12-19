# pki

`make-pki.sh` builds the test PKI (a classical ECDSA P-384 hierarchy and a post-quantum ML-DSA-65 one, with sample identities, CRLs and OCSP responder identities) into `pki/out`. `user-pki.sh` and `user-pki.ps1` issue and revoke a person's certificate.

Build it, import it into a browser, rebuild it, and move to a real PKI: see [Certificates and the test PKI](../site/install/pki.md), [Rebuild or remove the PKI](../site/maintain/rebuild-pki.md) and [PKI for production](../site/install/production-pki.md).
