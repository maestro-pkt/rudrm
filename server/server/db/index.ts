/**
 * @module db/index
 * The Postgres connection: a pg Pool (DATABASE_URL) behind Drizzle, with the
 * schema from db/schema.ts. Everything server-side talks to the DB through
 * `db` (utils/*, api/*); transactions passed around as the Tx type in
 * utils/audit.ts come from here. Pool size/SSL are pg defaults by design.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.ts";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

/** The shared Drizzle client (pool created once at startup). */
export const db = drizzle(pool, { schema });
