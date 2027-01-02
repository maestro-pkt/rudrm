# SQL_INJECTION Security Report

## Status: PASS

## Findings

All database access goes through Drizzle ORM (`server/server/db/index.ts`) with a parameterized
`pg` pool. Searched every Drizzle SQL template, raw query, `.execute()`, `.query()`, and
string-built SQL across `server/server/`.

**Parameterized Drizzle expressions (safe)**

- `server/server/db/schema.ts` — tagged SQL templates used only for static schema/index predicates
  and column references (`${table.userNumber} ~ '...'`, `lower(${table.name})`), no user input.
- `server/server/api/content/[id]/body.put.ts:241` — `sql` template expression
  `-1 - ${segments.segmentIndex}`: SQL expression over a column, not user input.
- `server/server/api/me/certs.post.ts:57` — static interval `now() - interval '24 hours'`.
- `server/server/utils/reading.ts:90` — `sql` template `quoted ${readingActivity.seconds} + ${seconds}`:
  Drizzle binds `seconds` as a parameter.
- `server/server/utils/annotations.ts:302-303` — `excluded.ciphertext` (static) and
  `${annotations.rev} + 1` expression.
- `server/server/utils/enrollment.ts:314` — `make_interval(days => ${REQUEST_LIFETIME_DAYS})` bound
  parameter.
- `server/server/utils/enrollment.ts:538` — `hashtext(${"device-identity:" + ...})` bound parameter.
- `server/server/utils/events.ts:253` — `pg_notify(${CHANNEL}, ${id})`: both bound parameters.
- `server/server/utils/attestation-nonces.ts:47` — `hashtext(${deviceId})` bound parameter.
- `server/server/utils/audit.ts:100` — `pg_advisory_xact_lock(${AUDIT_LOCK_KEY})` bound.
- `server/server/utils/samples.ts:206` — literal constant lock id.

**Raw pg usage**

- `server/server/utils/events.ts:208` — `client.query("LISTEN " + CHANNEL)` with
  `CHANNEL = "drm_events"`, a module constant, not user input. Safe.
- No `pool.query`/`client.query` with interpolated user input anywhere else.
- No `sql.raw`, no string concatenation/f-strings/template literals building SQL with user values.
- No raw SQL in migrations with interpolation; `deploy/postgres/init-roles.sh` uses psql quoted
  variables (`:'owner_pw'`) from environment/files.

**Input validation**

- IDs validated with `assertUuid`/`isUuid` before queries (`utils/ids.ts`).
- Query parameters like limits/offsets parsed/validated in `utils/paging.ts`.
- Search/list filters use Drizzle `eq`/`like` parameterized builders; no user-controlled SQL
  fragments or sort column names.

## What's at risk

No SQL injection vector found. Residual: because the app role has broad table privileges (see
DATABASE_ACCESS), any future raw-SQL mistake would be high impact; keep using Drizzle query builders
and bound SQL template interpolations only.

## What's already secure

- Consistent parameterized Drizzle usage; no dynamic SQL construction from request data.
- Raw `LISTEN` uses a compile-time constant channel name.
- UUID/field validation before DB access; Drizzle binds template values as parameters.

## Recommendations

1. (Informational) Add a lint/CI check forbidding `sql.raw` with interpolation and `client.query`
   outside `utils/events.ts` (or requiring manual review).
2. (Informational) Continue using tagged SQL templates with bound `${}` values only; never interpolate
   SQL keywords/identifiers from user input.
