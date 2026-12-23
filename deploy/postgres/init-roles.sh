#!/bin/sh
# Applies the database passwords in deploy/.env at every start, so changing one there and running
# `docker compose up -d` is all it takes, on a new or an existing database.
#
# Runs in the postgres container's network namespace: the image trusts 127.0.0.1, so this works
# without knowing the password being replaced. Nothing else shares that namespace.
#
#   drm            the app and migrations (owner)
#   rudrm_audit    deploy/logging/audit-shipper.sh: reads the audit log and three user columns
#   rudrm_metrics  postgres-exporter: reads server statistics, no tables
set -eu

for name in POSTGRES_PASSWORD AUDIT_DB_PASSWORD METRICS_DB_PASSWORD; do
  eval "value=\$$name"
  case "$value" in
    '' | *[!A-Za-z0-9._-]*) echo "$name may hold only letters, digits, '.', '_' and '-' (it goes into a URL)" >&2; exit 1 ;;
  esac
done

psql -X -q -h 127.0.0.1 -U drm -d drm -v ON_ERROR_STOP=1 <<'SQL'
\getenv owner_pw POSTGRES_PASSWORD
\getenv audit_pw AUDIT_DB_PASSWORD
\getenv metrics_pw METRICS_DB_PASSWORD
set log_statement = 'none';
begin;
select 'create role ' || r from unnest(array['rudrm_audit', 'rudrm_metrics']) r
where not exists (select from pg_roles where rolname = r) \gexec
alter role drm password :'owner_pw';
alter role rudrm_audit login password :'audit_pw';
alter role rudrm_metrics login password :'metrics_pw';
grant pg_monitor to rudrm_metrics;
-- On a new database the tables don't exist yet: migration 0023 grants the same.
select 'grant select on audit_log to rudrm_audit; grant select (id, email, user_number) on users to rudrm_audit'
where to_regclass('public.audit_log') is not null \gexec
commit;
SQL
echo "database passwords applied"
