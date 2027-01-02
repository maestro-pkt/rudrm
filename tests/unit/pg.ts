/**
 * @module tests/unit/pg
 * A real Postgres in this process (PGlite) with the server's migrations, for unit tests of code
 * whose rules are partly in its queries. Use it in place of server/db:
 *
 *   vi.mock("../../server/server/db/index.ts", async () => ({ db: (await import("./pg.ts")).db }));
 *
 * Each test file gets its own database. No stack, no Docker.
 */
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "../../server/node_modules/drizzle-orm/pglite/index.js";
import * as schema from "../../server/server/db/schema.ts";

const MIGRATIONS = new URL("../../server/drizzle/", import.meta.url);

const client = new PGlite();
for (const file of readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .sort()) {
  await client.exec(
    readFileSync(new URL(file, MIGRATIONS), "utf8").replaceAll(
      "--> statement-breakpoint",
      "",
    ),
  );
}

export const db = drizzle(client, { schema });
export { schema };

const HOUR = 3_600_000;
export const inHours = (hours: number): Date =>
  new Date(Date.now() + hours * HOUR);

type Insert<T extends keyof typeof schema> = (typeof schema)[T] extends {
  $inferInsert: infer I;
}
  ? Partial<I>
  : never;

async function one<T>(rows: Promise<T[]>): Promise<T> {
  return (await rows)[0]!;
}

let nextUserNumber = randomInt(1_000_000, 8_000_000);

export function makeUser(fields: Insert<"users"> = {}) {
  const name = randomUUID().slice(0, 8);
  return one(
    db
      .insert(schema.users)
      .values({
        email: `${name}@rudrm.test`,
        displayName: name,
        userNumber: String(nextUserNumber++),
        ...fields,
      })
      .returning(),
  );
}

/** An active item, open from an hour ago for a day, with rules for tiers D and E that allow viewing only. */
export async function makeContent(
  createdBy: string,
  fields: Insert<"content"> = {},
  rights: Insert<"policies"> = {},
) {
  const item = await one(
    db
      .insert(schema.content)
      .values({
        title: "item",
        contentType: "text",
        createdBy,
        notBefore: inHours(-1),
        notAfter: inHours(24),
        allowedTiers: ["D", "E"],
        status: "active",
        ...fields,
      })
      .returning(),
  );
  for (const tier of item.allowedTiers) {
    await db
      .insert(schema.policies)
      .values({ ...rights, contentId: item.id, tier });
  }
  return item;
}

export function address(
  contentId: string,
  userId: string,
  by: string,
  fields: Insert<"contentRecipients"> = {},
) {
  return one(
    db
      .insert(schema.contentRecipients)
      .values({
        contentId,
        userId,
        addressedBy: by,
        allowedTiers: ["D"],
        ...fields,
      })
      .returning(),
  );
}

export function share(
  contentId: string,
  by: string,
  to: string,
  fields: Insert<"shares"> = {},
) {
  return one(
    db
      .insert(schema.shares)
      .values({
        contentId,
        sharedBy: by,
        sharedTo: to,
        tier: "D",
        sourceRangeKind: "whole",
        notAfter: inHours(12),
        ...fields,
      })
      .returning(),
  );
}

export function makeLicense(
  contentId: string,
  userId: string,
  fields: Insert<"licenses"> = {},
) {
  return one(
    db
      .insert(schema.licenses)
      .values({
        contentId,
        userId,
        tier: "D",
        certFingerprint: "F".repeat(64),
        rightsSnapshot: {},
        signature: "s",
        expiresAt: inHours(12),
        ...fields,
      })
      .returning(),
  );
}
