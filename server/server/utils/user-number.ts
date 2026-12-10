import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { users } from "../db/schema.ts";

// Every person has a unique random 7-digit user number (1000000-9999999).
// It's an identifier for people to read (console, watermark), not a secret:
// nothing authenticates with it. The unique index is the real guarantee;
// this picks a free one and retries if two inserts race for the same value.

export function randomUserNumber(): string {
  return String(randomInt(1_000_000, 10_000_000));
}

export function isUserNumber(v: unknown): v is string {
  return typeof v === "string" && /^[1-9][0-9]{6}$/.test(v);
}

function isNumberClash(err: unknown): boolean {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const c = e.cause ?? e;
  return c.code === "23505" && c.constraint === "users_user_number_idx";
}

/** Insert a user row with a fresh user number; other unique clashes (email) are rethrown. */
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
