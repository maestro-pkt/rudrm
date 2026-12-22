/**
 * Drizzle config for migrations (server only; the schema lives in
 * server/db/schema.ts, output to drizzle/). Connection comes from
 * DATABASE_URL — set by dotenvx in dev or the compose stack in prod.
 */
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./server/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
});
