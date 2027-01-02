# DATABASE_ACCESS Fix Plan

## Changes

No code changes required (PASS for this architecture).

- `deploy/postgres/init-roles.sh` — verified: least-privilege roles, append-only audit log.
- `server/drizzle/0023_audit_shipper_role.sql` — verified: audit shipper read-only grants.
- `server/drizzle/0024_app_role_audit_append_only.sql` — verified: revokes UPDATE/DELETE on audit_log.

## New files

None. Optional future hardening: RLS policies if the app DB role is ever exposed beyond the server.

## Verification goals

After implementation, ALL of these must be true:

- [x] No Supabase/Firebase/anon-key surface exists (N/A)
- [x] Database is not published on any host port in the default Compose stack
- [x] Application role cannot UPDATE or DELETE `audit_log`
- [x] Audit shipper role can only read `audit_log` and three `users` columns
- [x] Database passwords are mounted as Docker secrets, not env vars
- [x] DB connection uses verified TLS when `DATABASE_CA` is set

## Manual verification (for the human)

- Confirm production Postgres is not reachable from untrusted networks.
- If threat model changes to multi-tenant DB access from untrusted code, plan RLS policies scoped
  to the authenticated user.
