# PASSWORD_HASHING Fix Plan

## Changes

None (N/A — certificate-based authentication, no password storage).

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] No user password columns, hashing, or verification exist (mTLS auth)
- [x] No MD5/SHA-1/SHA-256 used for passwords
- [x] OAuth opaque tokens hashed with SHA-256 (appropriate for random high-entropy tokens) and
      sender-constrained

## Manual verification (for the human)

- Confirm production deployments use the RUDRM PKI or company CA, never testkit `.p12` files.
- If password auth is proposed, require Argon2id/bcrypt/scrypt with a migration plan.
