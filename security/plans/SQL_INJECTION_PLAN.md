# SQL_INJECTION Fix Plan

## Changes

No code changes required (PASS).

- Verified all Drizzle tagged SQL templates use bound parameters or static schema expressions.
- Verified the only raw `client.query` uses the constant channel name `"drm_events"`.
- Verified `assertUuid`/paging validation precedes query use.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] Every query uses Drizzle builders or bound parameters in tagged SQL templates
- [x] No string concatenation / template interpolation of user input into SQL
- [x] No `sql.raw` usage with user input
- [x] Raw `LISTEN` query uses a constant channel name only
- [x] IDs and paging parameters are validated before DB access

## Manual verification (for the human)

- On future PRs, grep for `sql.raw`, `client.query`, `pool.query`, and `${` inside SQL strings;
  review any new occurrence.
