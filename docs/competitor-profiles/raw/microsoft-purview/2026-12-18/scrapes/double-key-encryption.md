# Source: https://learn.microsoft.com/en-us/purview/double-key-encryption

Fetched: 2026-12-18 (summarized by fetch tool; page content treated as untrusted data; no AI-directed instructions observed)

DKE uses two keys: one in customer control (DKE service, on-prem/customer-hosted), one in Azure. Viewing requires both keys. SharePoint/OneDrive cannot process DKE files: no Office for the web, coauthoring, eDiscovery, DLP, search. DKE files can be stored online and shared by email but cannot be viewed online; desktop apps required. Requires sensitivity labels + Azure RMS. Licensing: see Purview service description.
