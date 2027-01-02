/**
 * @module db/index
 * The Postgres connection: a pg Pool (DATABASE_URL, its password maybe from a file) behind Drizzle, with the
 * schema from db/schema.ts. Everything server-side talks to the DB through
 * `db` (utils/*, api/*); transactions passed around as the Tx type in
 * utils/audit.ts come from here. Pool size/SSL are pg defaults by design.
 *
 * DATABASE_CA (Compose sets it) is the CA file of the database's certificate: the connection is then
 * TLS, and the certificate and host name are checked.
 *
 * With an account and no password in DATABASE_URL and OpenBao configured (deploy/local-openbao.env),
 * each new connection asks OpenBao for the password it last set. Open connections survive a change.
 *
 * Called by: nearly every API route and server util, db/seed.ts and db/rewrap-keys.ts. Importing it
 * creates the pool but connects to nothing until the first query.
 */
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool, type PoolClient } from "pg";
import {
  openbaoConfigured,
  openbaoDatabasePassword,
  openbaoRotateDatabasePassword,
} from "../utils/openbao.ts";
import { databaseUrl } from "../utils/secret-env.ts";
import * as schema from "./schema.ts";

const connectionString = databaseUrl();
const url = connectionString ? new URL(connectionString) : undefined;
const ca = process.env.DATABASE_CA
  ? readFileSync(process.env.DATABASE_CA, "utf8")
  : undefined;
/**
 * Whether passwords come from OpenBao: DATABASE_URL names a user without one, and OpenBao is
 * configured.
 */
const fromOpenbao = Boolean(
  url?.username && !url.password && openbaoConfigured(),
);

// Not a connection string: pg lets the empty password in one override `password`.
const account = fromOpenbao
  ? {
      host: url!.hostname,
      port: Number(url!.port || 5432),
      user: decodeURIComponent(url!.username),
      database: decodeURIComponent(url!.pathname.slice(1)),
      ssl: ca
        ? { ca }
        : !["disable", null].includes(url!.searchParams.get("sslmode")),
    }
  : undefined;

/** The last password OpenBao gave, for connections made while it is unreachable. */
let lastPassword: string | undefined;
/**
 * checkPassword()'s one run, shared by connections opened at the same time; cleared if it fails, to
 * retry.
 */
let checked: Promise<void> | undefined;

/**
 * Once per process: tries the password, and has OpenBao set a new one if Postgres refuses it, which
 * is the case after either of the two was restored from a backup.
 * Called by: password(), before the first connection.
 * @throws any connection error but a refused password, and OpenBao's own errors.
 */
async function checkPassword(): Promise<void> {
  const client = new Client({
    ...account,
    password: await openbaoDatabasePassword(),
  });
  try {
    await client.connect();
  } catch (e) {
    // 28P01: Postgres's invalid_password.
    if ((e as { code?: string }).code !== "28P01") throw e;
    await openbaoRotateDatabasePassword();
    console.warn(
      "db: Postgres refused OpenBao's database password; OpenBao set a new one",
    );
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * The password for one new connection (async). Falls back to the last one while OpenBao is unreachable.
 * Called by: OpenbaoClient.connect().
 * @throws when OpenBao can't be reached and there is no earlier password.
 */
async function password(): Promise<string> {
  checked ??= checkPassword().catch((e) => {
    checked = undefined;
    throw e;
  });
  await checked;
  try {
    lastPassword = await openbaoDatabasePassword();
  } catch (e) {
    if (lastPassword === undefined) throw e;
  }
  return lastPassword!;
}

/**
 * Fetches the password before connecting, not through pg's `password` callback: Postgres loads the
 * stored hash when a sign-in starts, so a password set during one is checked against the old hash.
 * Called by: the pool below, which makes one per connection.
 */
class OpenbaoClient extends Client {
  /**
   * Sets the password, then connects as pg does, in either of its styles.
   * Called by: the pg pool.
   * @param callback - node-style callback; without one, a promise is returned.
   */
  // @ts-expect-error pg types connect() as two overloads; this one implementation serves both.
  override connect(callback?: (err: Error) => void): any {
    const ready = password().then((p) => {
      this.password = p;
    });
    if (!callback) return ready.then(() => super.connect());
    ready.then(() => super.connect(callback), callback);
  }
}

const pool = new Pool(
  account
    ? { ...account, Client: OpenbaoClient as unknown as new () => PoolClient }
    : {
        connectionString,
        ...(ca && { ssl: { ca } }),
      },
);

/** The shared Drizzle client (pool created once at startup). */
export const db = drizzle(pool, { schema });
