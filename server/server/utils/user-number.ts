/**
 * @module utils/user-number
 * Every person has a unique random 7-digit user number (1000000-9999999).
 * It's an identifier for people to read (console, watermark), not a secret:
 * nothing authenticates with it. The unique index is the real guarantee;
 * this picks a free one and retries if two inserts race for the same value.
 * Called by the seed (server/db/seed.ts) and api/admin/users/index.post.ts.
 * Every person has a unique random 7-digit user number (1000000-9999999).
 */
import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { users } from "../db/schema.ts";

// Every person has a unique random 7-digit user number (1000000-9999999).
// It's an identifier for people to read (console, watermark), not a secret:
// nothing authenticates with it. The unique index is the real guarantee;
// this picks a free one and retries if two inserts race for the same value.

/** A random 7-digit user number (1000000-9999999), as a string. */
export function randomUserNumber(): string {
  return String(randomInt(1_000_000, 10_000_000));
}

/** Whether `v` is a 7-digit user number string. */
export function isUserNumber(v: unknown): v is string {
  return typeof v === "string" && /^[1-9][0-9]{6}$/.test(v);
}

/** Whether `err` is the unique-index clash on users.user_number (the retryable race). */
function isNumberClash(err: unknown): boolean {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const c = e.cause ?? e;
  return c.code === "23505" && c.constraint === "users_user_number_idx";
}

/**
 * Insert a user row with a fresh user number; other unique clashes (email) are rethrown. (async)
 * Retries up to 10 times on a number race; each attempt is its own (sub)transaction.
 * @param values - the user fields, without a number.
 * @param exec - the DB handle (or a caller's transaction surface).
 * @throws when no free number is found in 10 attempts, or on any other DB error.
 */
export async function insertUserWithNumber(
  values: Omit<typeof users.$inferInsert, "userNumber">,
  exec: Pick<typeof db, "select" | "transaction"> = db,
): Promise<typeof users.$inferSelect> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const userNumber = randomUserNumber();
    const [taken] = await exec.select({ id: users.id }).from(users).where(eq(users.userNumber, userNumber)).limit(1);
    if (taken) continue;
    try {
      // Its own (sub)transaction: inside a caller's transaction this is a
      // savepoint, so a clash rolls back only this attempt, not the caller's work.
      const [row] = await exec.transaction((sp) => sp.insert(users).values({ ...values, userNumber }).returning());
      return row;
    } catch (err) {
      if (!isNumberClash(err)) throw err;
    }
  }
  throw new Error("couldn't find a free user number");
}
