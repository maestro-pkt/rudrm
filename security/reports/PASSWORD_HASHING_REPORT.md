# PASSWORD_HASHING Security Report

## Status: N/A (no password-based authentication)

## Findings

- RUDRM authenticates people with mTLS client certificates issued by its PKI (or a company CA); the
  README states "People sign in with certificates, not passwords." There is no user password
  registration, login, reset, or password database column.
- Searched `server/server` for `bcrypt`, `argon2`, `scrypt`, `pbkdf2`, `md5`, `sha1`, password
  columns, and password verification: none exist for user passwords.
- SHA-256 uses found are **not** password hashing and are appropriate:
  - `utils/oauth.ts` `hashSecret()` — hashes high-entropy random opaque OAuth tokens/codes (32
    random bytes) for at-rest storage; SHA-256 is suitable for random tokens, and tokens are also
    sender-constrained to the service certificate.
  - Certificate fingerprints, TPM/boot-log digests, audit chain hashes, device key fingerprints, CSP
    script hashes, HMACs for forensic marks, PKCE `S256` challenge.
- PKI `.p12` export files use the documented test password `drm-dev` for local test PKI only; the
  server never handles or stores that password (issued to users by the external PKI/testkit).
- Database/object-store service passwords are random high-entropy secrets stored in Docker secret
  files and managed by Postgres/OpenBao; they are not user passwords and are not hashed by the app.

## What's at risk

Nothing relevant: no password database to crack or weak password hash to exploit. The security of
sign-in rests on private-key protection and PKI/CRL validation (audited elsewhere).

## What's already secure

- No password authentication surface; mTLS certificates with CRL/issuer checks.
- Random opaque OAuth tokens stored only as SHA-256 hashes and bound to the service certificate.
- Test-only PKI password is documented as test-only; production uses a real PKI.

## Recommendations

1. If password-based auth is ever introduced (not recommended), hash with Argon2id, bcrypt, or
   scrypt only — never MD5/SHA-1/plain SHA-256 — and add rate limiting + password reset controls.
2. (Manual) Keep test PKI `.p12` files (password `drm-dev`) out of production; use the RUDRM PKI
   portal or company CA.
