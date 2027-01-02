import { createHash } from "node:crypto";
import { asc, desc, sql } from "drizzle-orm";
import { db } from "../db/index.ts";
import { auditLog } from "../db/schema.ts";
import { metrics, timed } from "./metrics.ts";

/**
 * @module utils/audit
 * Append-only, hash-chained audit log. Every grant, lease and revocation
 * appends through appendAudit (usually in the same transaction as the change,
 * threat model T-13); api/admin/audit/verify.get.ts walks the chain with
 * verifyAuditChain. Invariants: each row's hash covers its fields plus the
 * previous row's hash (forging history means rewriting the chain forward);
 * appends are serialized by a Postgres advisory lock so concurrent writers
 * cannot fork the chain; hashing uses canonicalJson because Postgres jsonb
 * does not preserve key order and would otherwise false-alarm on intact rows.
 */

/**
 * JSON with object keys recursively sorted, so the hash is independent of
 * Postgres jsonb key reordering (see module note). Exported for unit tests.
 * Called by: rowHash().
 * @param value - any JSON-shaped value (objects, arrays, primitives, null).
 * @returns the canonical JSON string.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  // An undefined field is not stored, so hashing it would make an untouched row look tampered with.
  const keys = Object.keys(value)
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .sort();
  const entries = keys.map(
    (k) =>
      `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`,
  );
  return `{${entries.join(",")}}`;
}

/** The prevHash of the first audit row: there is no row before it. */
export const GENESIS_HASH = "0".repeat(64);

/**
 * SHA-256 over canonicalJson of the row fields (eventType, actor, content,
 * detail, prevHash) - the chain link computed at append and recomputed at verify.
 * Called by: appendAudit() and verifyAuditChain().
 * @param row - the fields to hash; `detail` may be any JSON value.
 * @returns the hex digest.
 */
export function rowHash(row: {
  eventType: string;
  actorUserId: string | null;
  contentId: string | null;
  detail: unknown;
  prevHash: string;
}): string {
  return createHash("sha256").update(canonicalJson(row)).digest("hex");
}

/** Arbitrary constant naming the audit log's advisory lock. */
const AUDIT_LOCK_KEY = 0x50514452; // "PQDR"

/** A Drizzle transaction handle (what db.transaction passes its callback). */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Appends one audit row. Pass `tx` to write it in the same transaction as the
 * change it records (threat model T-13): then a crash or error rolls back the
 * change and its audit row together, so there's never an unaudited change.
 * Append last in the transaction - the advisory lock below is held until
 * commit and serializes every appender.
 * Called by: every route and utility that changes access, content, people or devices.
 * @param eventType - what happened, e.g. "license.revoked".
 * @param actorUserId - who did it, or null for a device or the system.
 * @param contentId - the item concerned, or null.
 * @param detail - event-specific facts; never secrets or content.
 * @param tx - the transaction of the change being recorded; without it the row gets its own.
 */
export async function appendAudit(
  eventType: string,
  actorUserId: string | null,
  contentId: string | null,
  detail: Record<string, unknown>,
  tx?: Tx,
): Promise<void> {
  // Read-the-last-hash-then-insert must be atomic: two concurrent appends
  // both chained onto the same row and forked the chain (found 2026-12-08,
  // "prevHash mismatch" with no tampering). A transaction-scoped advisory
  // lock serializes appenders, across server processes too.
  /**
   * Takes the lock, chains onto the last row and inserts.
   * Called by: timedWrite().
   */
  const write = async (t: Tx) => {
    await timed("audit_lock_wait", () =>
      t.execute(sql`select pg_advisory_xact_lock(${AUDIT_LOCK_KEY})`),
    );
    const [prev] = await t
      .select({ hash: auditLog.hash })
      .from(auditLog)
      .orderBy(desc(auditLog.id))
      .limit(1);
    const prevHash = prev?.hash ?? GENESIS_HASH;
    const hash = rowHash({
      eventType,
      actorUserId,
      contentId,
      detail,
      prevHash,
    });
    await t
      .insert(auditLog)
      .values({ eventType, actorUserId, contentId, detail, prevHash, hash });
  };
  const timedWrite = (t: Tx) => timed("audit_append", () => write(t));
  if (tx) await timedWrite(tx);
  else await db.transaction(timedWrite);
  metrics().auditEvents.inc({ type: eventType });
}

/** The outcome of verifyAuditChain: which row broke the chain, if any. */
export interface AuditVerifyResult {
  ok: boolean;
  rowsChecked: number;
  brokenAtId?: number;
  reason?: string;
}

/**
 * Walks the whole table in id order and recomputes every hash (async). O(n), and all rows are read
 * into memory: for operators, not a per-request check. Rows cut off the end leave an intact chain,
 * so this can't notice them.
 * Called by: api/admin/audit/verify.get.ts.
 * @returns ok, or the first row that breaks the chain and why. `rowsChecked` is the size of the
 *   table either way.
 */
export async function verifyAuditChain(): Promise<AuditVerifyResult> {
  const rows = await db.select().from(auditLog).orderBy(asc(auditLog.id));
  let prevHash = GENESIS_HASH;
  for (const row of rows) {
    if (row.prevHash !== prevHash) {
      return {
        ok: false,
        rowsChecked: rows.length,
        brokenAtId: row.id,
        reason: "prevHash mismatch",
      };
    }
    const expected = rowHash({
      eventType: row.eventType,
      actorUserId: row.actorUserId,
      contentId: row.contentId,
      detail: row.detail,
      prevHash: row.prevHash,
    });
    if (expected !== row.hash) {
      return {
        ok: false,
        rowsChecked: rows.length,
        brokenAtId: row.id,
        reason: "hash mismatch",
      };
    }
    prevHash = row.hash;
  }
  return { ok: true, rowsChecked: rows.length };
}
