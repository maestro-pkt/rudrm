# pki

`make-pki.sh` builds the post-quantum half of the test PKI (ML-DSA hierarchy, sample device, CRL and OCSP responder identity) into `pki/out`. Certificates for browsers, the web server and people come from the RUDRM PKI: for testing its `testkit`, written to `pki/out/web`; for real use a running PKI. RUDRM makes no classical CA.

Build it, import it into a browser, rebuild it, and move to a real PKI: see [Certificates and the test PKI](../site/install/pki.md), [Rebuild or remove the PKI](../site/maintain/rebuild-pki.md) and [PKI for production](../site/install/production-pki.md).
