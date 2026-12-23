#!/bin/sh
# Applies the database passwords in deploy/.env at every start, so changing one there and running
# `docker compose up -d` is all it takes, on a new or an existing database.
#
# Runs in the postgres container's network namespace: the image trusts 127.0.0.1, so this works
# without knowing the password being replaced. Nothing else shares that namespace.
#
#   drm            migrations (owner), and the server unless OpenBao changes its password
#   rudrm_app      the server when it does: reads and writes rows, can't change tables or edit the
#                  audit log. Only OpenBao knows its password (deploy/openbao/openbao-init.sh)
#   rudrm_rotator  OpenBao: can set rudrm_app's password, and reads nothing
#   rudrm_audit    deploy/logging/audit-shipper.sh: reads the audit log and three user columns
#   rudrm_metrics  postgres-exporter: reads server statistics, no tables
set -eu

for name in POSTGRES_PASSWORD AUDIT_DB_PASSWORD METRICS_DB_PASSWORD OPENBAO_DB_PASSWORD; do
  eval "value=\${$name:-}"
  [ "$name" = OPENBAO_DB_PASSWORD ] && [ -z "$value" ] && continue   # only with OpenBao
  case "$value" in
    '' | *[!A-Za-z0-9._-]*) echo "$name may hold only letters, digits, '.', '_' and '-' (it goes into a URL)" >&2; exit 1 ;;
  esac
done

psql -X -q -h 127.0.0.1 -U drm -d drm -v ON_ERROR_STOP=1 <<'SQL'
\getenv owner_pw POSTGRES_PASSWORD
\getenv audit_pw AUDIT_DB_PASSWORD
\getenv metrics_pw METRICS_DB_PASSWORD
\getenv openbao_pw OPENBAO_DB_PASSWORD
set log_statement = 'none';
begin;
select 'create role ' || r from unnest(array['rudrm_audit', 'rudrm_metrics', 'rudrm_app', 'rudrm_rotator']) r
where not exists (select from pg_roles where rolname = r) \gexec
alter role drm password :'owner_pw';
alter role rudrm_audit login password :'audit_pw';
alter role rudrm_metrics login password :'metrics_pw';
grant pg_monitor to rudrm_metrics;
\if :{?openbao_pw}
\else
  \set openbao_pw ''
\endif
select :'openbao_pw' <> '' as openbao \gset
\if :openbao
  alter role rudrm_app login;
  alter role rudrm_rotator login createrole password :'openbao_pw';
  grant rudrm_app to rudrm_rotator with admin true, inherit false, set false;
\else
  alter role rudrm_app nologin;
  alter role rudrm_rotator nologin nocreaterole password null;
\endif
grant select, insert, update, delete on all tables in schema public to rudrm_app;
grant usage on all sequences in schema public to rudrm_app;
alter default privileges for role drm in schema public grant select, insert, update, delete on tables to rudrm_app;
alter default privileges for role drm in schema public grant usage on sequences to rudrm_app;
-- On a new database the tables don't exist yet: migrations 0023 and 0024 do the same.
select 'revoke update, delete on audit_log from rudrm_app' where to_regclass('public.audit_log') is not null \gexec
select 'grant select on audit_log to rudrm_audit; grant select (id, email, user_number) on users to rudrm_audit'
where to_regclass('public.audit_log') is not null \gexec
commit;
SQL
echo "database passwords applied"
