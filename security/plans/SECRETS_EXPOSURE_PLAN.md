# SECRETS_EXPOSURE Fix Plan

## Changes

No code changes required for the audit finding (PASS).

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] `git ls-files` shows no tracked `.env.keys`, `deploy/.env`, `deploy/keys`, or private key material
- [x] `server/.env` contains only dotenvx-encrypted values plus the public key
- [x] `grep -rn` for secret patterns across source returns no real secrets (only test strings/credentials in tests)
- [x] No `NEXT_PUBLIC_`, `VITE_`, or `REACT_APP_` env var exists holding a secret
- [x] `server/.env.example` exists with documented local-dev values only
- [x] CI reads `DOTENV_PRIVATE_KEY` from repository secrets, not inline

## Manual verification (for the human)

- Confirm the CI secret `DOTENV_PRIVATE_KEY` is configured in the Forgejo repository settings.
- Confirm no real deployment uses `RUDRM_SECRETS_DIR=./secrets-dev`.
