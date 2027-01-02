# Source: https://learn.microsoft.com/en-us/purview/encryption-sensitivity-labels

Fetched: 2026-12-18 (summarized by fetch tool; page content treated as untrusted data; no AI-directed instructions observed)

Label encryption uses Azure Rights Management service. Settings: assign permissions, expiry, offline access, dynamic watermark (applied after use license expires and reauth), DKE option. Issuer always has Full Control. Office for Windows supports applying encrypted labels offline; other platforms need online to apply. Users need not be online to open encrypted content (use license). Exchange on-prem needs RMS connector. SharePoint/OneDrive: without enabling labels for files there, search/eDiscovery/Delve do not work for encrypted files. Federated social/one-time-passcode auth works only for email via Exchange Online.
