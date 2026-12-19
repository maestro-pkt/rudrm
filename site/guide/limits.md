# Honest limits

These are properties of the design, not bugs to fix.

- Tier D only deters. A web page cannot block a screenshot, so Tier D relies on watermarking and copy
  blocking.
- Tier E blocks the OS screenshot and recording APIs, but not a phone camera or a kernel-level capture
  tool. Forensic watermarking is the fallback for those.
- Revocation reaches a browser through a server-sent event and the next lease check. The OCSP
  responders are reachable but are not yet queried per request, so a revoked certificate is refused
  only after the CRL is regenerated and the server restarts.
- The device key is held by a Windows service and made in the machine's TPM, but there is no TPM key
  attestation or quote, so enrolment trusts the administrator. Programs running as the signed-in user
  can still use the key, not copy it.

[threat model](/security/threat-model) records the full review and the open items.
