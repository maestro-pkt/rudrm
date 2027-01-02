#!/bin/sh
# Ships new audit_log rows to Vector (deploy/logging/vector.yaml, source audit_in) as
# newline-delimited JSON over HTTP; Vector sends them on to OpenSearch. Runs in the
# postgres image for its psql (and busybox wget); reads the database, never writes it.
#
# Each line carries the row, the actor's email and user number, the email of the person the
# action was aimed at (share recipient, license owner, extension requester) and chain_ok:
# whether the row's prev_hash matches the hash of the row before it. That checks the links
# only; GET /api/admin/audit/verify recomputes the hashes and stays the authority.
#
# A batch only counts as shipped once Vector answers 200, which it does only after OpenSearch
# has stored it (end-to-end acknowledgements); until then it is retried. The last shipped id is
# kept in /state so a restart doesn't resend everything. Resending is harmless anyway:
# OpenSearch uses the audit id as the document id. To re-ship everything, write 0 to /state/last-id.
# Status messages go to stderr.
#
# Inputs/outputs/failure: reads audit_log + users (subject to the
# AUDIT_SHIP_TOKEN secret for the Vector call), writes only /state/last-id
# and /tmp/batch. The cursor is advanced ONLY after Vector's 200 and BEFORE
# the next batch is fetched; a crash between the two resends one batch,
# which the document id makes idempotent - a crash before the 200 loses
# nothing, because the cursor never moved. Query failures retry after
# SHIP_INTERVAL (default 2 s) without advancing anything.
#
# Run by: the audit-shipper service (compose profile opensearch); it runs until stopped.
# Environment: AUDIT_SHIP_TOKEN (required), the PG* variables psql reads its connection from, and
# SHIP_INTERVAL, SHIP_URL and SHIP_BATCH (rows per request), which have defaults.

# -e: stop at the first command that fails. -u: an unset variable is an error.
set -eu
# Compose names a file for each password (NAME_FILE); it fills NAME.
for name in PGPASSWORD AUDIT_SHIP_TOKEN; do
  eval "file=\${${name}_FILE:-}"
  [ -z "$file" ] || export "$name=$(cat "$file")"
done

STATE=/state/last-id
INTERVAL="${SHIP_INTERVAL:-2}"
TARGET="${SHIP_URL:-https://vector:8687/audit}"
: "${SHIP_CA:?the CA of the audit link}"
# Vector's audit input takes this password.
AUTH="Authorization: Basic $(printf 'audit-shipper:%s' "$AUDIT_SHIP_TOKEN" | base64 | tr -d '\n')"
BATCH="${SHIP_BATCH:-500}"
mkdir -p "$(dirname "$STATE")"
last=$(cat "$STATE" 2>/dev/null || echo 0)
echo "audit-shipper: starting after id $last" >&2

# Wait for the database. psql options: -X ignore any .psqlrc, -A plain output, -t rows only (no
# header), -q quiet, -c run this command.
until psql -XAtqc "select 1" >/dev/null 2>&1; do sleep 2; done

# chain_ok's coalesce: the first row has no predecessor, so it must chain
# to the all-zeroes genesis hash - without coalesce its comparison would be
# NULL and row 1 would always look like a break. (Comment lives here, not
# in the SQL below: psql would send '#' lines to Postgres as query text.)
#
# -v passes values that the SQL uses as :last and :batch; ON_ERROR_STOP makes psql exit non-zero on an
# SQL error. ->> reads a field of a JSON column as text. The joins find the emails; a "left" join keeps
# the audit row when there is no such person.
while :; do
  out=$(psql -XAtq -v ON_ERROR_STOP=1 -v last="$last" -v batch="$BATCH" <<'SQL'
select json_build_object(
  'kind', 'audit',
  'id', a.id,
  'ts', to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'hour_utc', extract(hour from a.created_at at time zone 'UTC')::int,
  'event_type', a.event_type,
  'actor_email', u.email,
  'actor_number', u.user_number,
  'content_id', a.content_id,
  'target_email', t.email,
  'tier', a.detail->>'tier',
  'channel', a.detail->>'channel',
  'target_app', a.detail->>'targetApp',
  'via', a.detail->>'via',
  'reason', a.detail->>'reason',
  'action', a.detail->>'action',
  'clean', a.detail->>'clean' = 'true',
  'service_id', a.detail->>'serviceId',
  'waited_seconds', (a.detail->>'waitedSeconds')::int,
  'segment_count', (a.detail->>'segmentCount')::int,
  'chain_ok', a.prev_hash = coalesce(
    (select p.hash from audit_log p where p.id < a.id order by p.id desc limit 1),
    repeat('0', 64)),
  'detail', a.detail
)
from audit_log a
left join users u on u.id = a.actor_user_id
left join users t on t.id::text = coalesce(a.detail->>'sharedTo', a.detail->>'licenseOwner', a.detail->>'requestedBy')
where a.id > :last
order by a.id
limit :batch;
SQL
  ) || { echo "audit-shipper: query failed, retrying" >&2; sleep "$INTERVAL"; continue; }

  if [ -n "$out" ]; then
    printf '%s\n' "$out" > /tmp/batch
    # -m: Vector answers only once OpenSearch has the batch, so bound the wait.
    if ! curl -fsS -m 60 -o /dev/null --cacert "$SHIP_CA" -H 'Content-Type: application/x-ndjson' -H "$AUTH" --data-binary @/tmp/batch "$TARGET"; then
      echo "audit-shipper: $TARGET refused or unreachable, retrying after id $last" >&2
      sleep 5
      continue
    fi
    # The id is the first number in the line ("kind" comes before it and holds none).
    last=$(printf '%s\n' "$out" | tail -n 1 | sed -n 's/^[^0-9]*"id" *: *\([0-9][0-9]*\).*/\1/p')
    echo "$last" > "$STATE"
    echo "audit-shipper: shipped up to id $last" >&2
  else
    sleep "$INTERVAL"
  fi
done
