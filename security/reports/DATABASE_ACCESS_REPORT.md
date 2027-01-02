# DATABASE_ACCESS Security Report

## Status: PASS (RLS/anon-key checks N/A — no Supabase/Firebase)

## Findings

**Architecture**

RUDRM does not use Supabase, Firebase, or any hosted database REST API. It runs its own Postgres
container, reached only by the server process over the internal Docker network, with a Drizzle/pg
ORM layer (`server/server/db/index.ts`, `server/server/db/schema.ts`, 35 tables). There is no anon
key, no `service_role`, and no public table endpoint. Requests can only reach data through the
authenticated Nitro API routes audited in categories 3 and 4.

**Database roles and privileges (`deploy/postgres/init-roles.sh`, migrations 0023/0024)**

- `drm` — owner; migrations and the unpublished dev UI only.
- `rudrm_app` — the server. `SELECT/INSERT/UPDATE/DELETE` on tables in `public` and sequence usage,
  plus `REVOKE UPDATE, DELETE ON audit_log` so the audit log is append-only for the app
  (migration `0024_app_role_audit_append_only.sql`).
- `rudrm_audit` — log shipper; only `SELECT` on `audit_log` and `(id, email, user_number)` on
  `users` (migration `0023_audit_shipper_role.sql`).
- `rudrm_metrics` — postgres-exporter; `pg_monitor` only, no table grants.
- `rudrm_rotator` — OpenBao; `createrole`, can administer `rudrm_app`'s password but cannot inherit
  or `SET ROLE` to it. Only enabled with OpenBao.
- Passwords are delivered via Docker secret files (`*_FILE`), read by `secret-env.ts`.
- OpenBao deployments rotate `rudrm_app`'s password every 24 hours.

**Row Level Security**

There are no `ENABLE ROW LEVEL SECURITY` statements or policies in the schema/migrations. This is
intentional: the database is not exposed to clients, and authorization is enforced in the server's
parameterized queries and explicit ownership checks (`server/server/utils/access.ts`, audited in
category 4). The Supabase-specific verification goals (anon key returns empty/403, `USING (true)`
policies) do not apply.

**Connection security**

- `DATABASE_CA` / internal TLS is used by Compose; certificate and host name are checked.
- Postgres has no published host port in `deploy/docker-compose.yml` (the debug override binds
  `127.0.0.1` only).

## What's at risk

No external anonymous path to the database exists. Residual risk: because `rudrm_app` has broad
table privileges and there is no second layer of RLS, any SQL injection in the application would
give read/write access to all user data (except editing `audit_log`). Mitigated by the parameterized
query audit in category 11.

## What's already secure

- Least-privilege roles per consumer (app, audit shipper, metrics, OpenBao rotator).
- Append-only `audit_log` for the application role.
- Database on an internal network; passwords in files, not env vars.
- OpenBao password rotation with fallback/self-heal in `db/index.ts`.

## Recommendations

1. (Informational) Consider RLS as defense-in-depth for high-sensitivity tables (`users`,
   `oauth_tokens`, `content`) if the app role ever becomes reachable by more code paths; not
   required for the current internal-only topology.
2. (Manual) Keep the `postgres` host port unpublished in production; the debug override must not
   be used on a shared host.
