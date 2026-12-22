# Honest limits

These are properties of the design, not bugs to fix.

- Tier D only deters. A web page cannot block a screenshot, so Tier D relies on watermarking and copy
  blocking.
- Tier E blocks the OS screenshot and recording APIs, but not a phone camera or a kernel-level capture
  tool. Forensic watermarking is the fallback for those.
- Revocation of a license reaches a browser through a server-sent event and the next lease check. A
  revoked certificate is refused within a few seconds of the CRL file changing, but the server reads
  the CRL file, not the CA: someone must publish a fresh CRL to it (the test PKI's OCSP responders
  are not queried per request).  See [OCSP and CRL](/maintain/revocation-crl).
- The device key is held by a Windows service and made in the machine's TPM, but there is no TPM key
  attestation or quote, so enrollment trusts the administrator who approves the device, or the
  company machine certificate that admits it. Programs running as the signed-in user
  can still use the key, not copy it.

The [threat model](/security/threat-model) records the full review and the open items.
