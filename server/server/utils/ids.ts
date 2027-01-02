/**
 * @module utils/ids
 * Shared id validation. Every id a client supplies - a router param like
 * /api/content/:id, or a body field like licenseId/segmentIds - is looked up
 * against a Postgres `uuid` column via Drizzle's eq(). A syntactically invalid
 * UUID makes Postgres throw "invalid input syntax for type uuid" (SQLSTATE
 * 22P02, uuid.c/string_to_uuid) *before* any row match, which, uncaught,
 * surfaces as a generic HTTP 500 instead of the 400 a bad request deserves.
 * Validate here, in one place, so a malformed id fails cleanly and a
 * valid-but-nonexistent id still falls through to the route's own 403/404.
 */
import { createError } from "h3";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether `value` is a syntactically valid UUID (shape only; existence is the caller's DB lookup).
 * Called by: assertUuid() here, parseChanges() in utils/annotations.ts and parseClipRef() in
 * utils/clip-ref.ts.
 * @param value - untrusted input.
 */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Assert `value` is a UUID, throwing a 400 (not letting it reach the DB and
 * become a 500) otherwise. `name` names the field for the error message.
 * Returns the value narrowed to string so call sites can use it directly.
 * Called by: every route that takes an id, authenticateDevice() and validateLeaseFields().
 * @param value - untrusted input.
 * @param name - field name for the error message (default "id").
 * @throws 400 when `value` is not a UUID string.
 */
export function assertUuid(value: unknown, name = "id"): string {
  if (!isUuid(value)) {
    throw createError({
      statusCode: 400,
      statusMessage: `${name} must be a valid UUID`,
    });
  }
  return value;
}

/**
 * Assert every element of an array is a UUID (e.g. segmentIds).
 * Called by: validateLeaseFields() in utils/lease-core.ts.
 * @param values - untrusted input.
 * @param name - field name for the error message (default "id").
 * @returns the same ids, narrowed to strings.
 * @throws 400 when `values` is not an array or any element fails assertUuid.
 */
export function assertUuids(values: unknown, name = "id"): string[] {
  if (!Array.isArray(values)) {
    throw createError({
      statusCode: 400,
      statusMessage: `${name} must be an array of UUIDs`,
    });
  }
  return values.map((v) => assertUuid(v, name));
}
