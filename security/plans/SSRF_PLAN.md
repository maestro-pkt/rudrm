# SSRF Fix Plan

## Changes

No code changes required (PASS / N/A — no user-supplied URL fetching exists).

## New files

None. Optional future guard utility: `server/server/utils/safe-fetch.ts` (private-IP blocklist +
scheme allowlist + DNS resolution check) if URL fetching is ever added.

## Verification goals

After implementation, ALL of these must be true:

- [x] `grep` finds no user-supplied URL fetch (`fetch`/`http.request` on request body/query values)
- [x] All outbound integrations (`S3_ENDPOINT`, `OPENBAO_ADDR`, `KMIP_URL`, `SMTP_URL`) are admin env config
- [x] `OPENBAO_ADDR` and `KMIP_URL` require `https://`
- [x] OAuth redirect URIs require exact allowlist match and https validation; never fetched server-side

## Manual verification (for the human)

- If a URL-fetch feature is planned, add the private-IP/scheme/DNS guard and tests before merging.
