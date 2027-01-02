# SECRETS_EXPOSURE Security Report

## Status: PASS

## Findings

Investigated environment files, `.gitignore` rules, source code, git history, CI config, deploy
manifests, and scripts for hardcoded credentials and leaked secrets.

**Environment files**

- `server/.env` is tracked by git, but every value is dotenvx-encrypted (`encrypted:...`,
  `DOTENV_PUBLIC_KEY=...`). No plaintext secret is committed. The private key lives in
  `server/.env.keys`, which is matched by `server/.gitignore` (`.env.keys*`) and is not tracked.
- `server/.env` is deliberately tracked in encrypted form; `server/.env.example` is the
  plaintext template (database URL `drm:drm`, S3 keys matching the unpublished local Compose
  services, documented in `site/install/quick-start.md`).
- `server/.env.key` is a 0-byte tracked file, harmless (no content).
- `deploy/.env`, `deploy/keys/`, `deploy/data/`, `deploy/tls/*`, `deploy/backups/`,
  `deploy/data-test/` are all ignored by the root `.gitignore`.
- `server/.gitignore` ignores `.env.keys*`, `.env.local`, and `.kms/` (dev file-backed KMS KEK).

**Published development passwords**

- `deploy/secrets-dev/*` contains intentionally published development passwords (`drm`,
  `drm-app`, `drm-rustfs-root`, `Rudrm-Dev-2026`, etc.). Every scenario file that points at it
  (`local.env`, `test.env`, `local-kms.env`, `local-openbao.env`) carries an explicit warning that
  these are published development values and never for a real instance.
- `deploy/docker-compose.yml` requires `RUDRM_SECRETS_DIR` (`${RUDRM_SECRETS_DIR:?...}`) and mounts
  all passwords as files (Docker secrets), not environment variables. The server supports
  `*_FILE` settings through `server/server/utils/secret-env.ts`.
- `setup.ps1` generates random passwords (`New-Secret`) for real deployments, treats published
  defaults (`^drm(-|$)`) as unset (commit `fc2c9e8`), writes password files into
  `$RUDRM_KEYS_DIR/secrets` with restricted permissions, and warns/fixes the published OpenSearch
  and Grafana defaults.
- The test PKI's `.p12` password `drm-dev` is explicitly documented as test-only
  (`site/install/quick-start.md`, `site/install/pki.md`).

**Source / CI / history scan**

- No `sk_live_`, `sk_test_`, `AKIA...`, Slack/GitHub tokens, or private key material in source.
- No `NEXT_PUBLIC_` / `VITE_` / `REACT_APP_` variables exist; the frontend is server-driven.
- CI passes `DOTENV_PRIVATE_KEY` via a repository secret into an `umask 077` file; no secret is
  inlined in the workflow.
- Git history scan (`git log -S`) found no committed private keys or dotenv private keys; the only
  "BEGIN PRIVATE KEY" match is a negative test fixture in `tests/unit/server-utils.test.ts`.

## What's at risk

No exploitable secret exposure found. Residual risk is limited to:

- A developer following the manual local quick-start gets the published dev passwords, which are
  appropriate only for a loopback test stack (documented and warned).
- A real deployment that mistakenly sets `RUDRM_SECRETS_DIR=./secrets-dev` would run with public
  passwords; `setup.ps1` prevents this by replacing the value with a generated secrets folder.

## What's already secure

- Password files (Docker secrets) instead of environment variables.
- dotenvx-encrypted tracked `.env` with gitignored private key.
- Comprehensive `.gitignore` for runtime data, keys, certs, and local Compose settings.
- `setup.ps1` generates strong secrets and rejects published defaults.
- CI handles the decryption key as a masked repository secret.

## Recommendations

1. (Manual) Never use `deploy/secrets-dev` or `server/.env.example` credentials outside a loopback
   development/test stack; `setup.ps1` enforces this for generated deployments.
2. (Manual) Keep `server/.env.keys` out of any shared VM/backup; it is correctly gitignored and
   dockerignored (`server/.dockerignore`).
