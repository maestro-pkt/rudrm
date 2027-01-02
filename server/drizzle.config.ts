/**
 * @module drizzle.config
 * Drizzle config for migrations (server only; the schema lives in
 * server/db/schema.ts, output to drizzle/). Connection comes from
 * DATABASE_URL — set by dotenvx in dev or the compose stack in prod.
 * Read by drizzle-kit, for `npm run db:generate` (which needs no database),
 * `db:migrate` and `db:studio`; the running server doesn't use it.
 */
import { defineConfig } from "drizzle-kit";
import { databaseUrl } from "./server/utils/secret-env";

export default defineConfig({
  schema: "./server/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: databaseUrl()!,
  },
});
