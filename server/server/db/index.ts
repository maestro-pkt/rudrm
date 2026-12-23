/**
 * @module db/index
 * The Postgres connection: a pg Pool (DATABASE_URL) behind Drizzle, with the
 * schema from db/schema.ts. Everything server-side talks to the DB through
 * `db` (utils/*, api/*); transactions passed around as the Tx type in
 * utils/audit.ts come from here. Pool size/SSL are pg defaults by design.
 *
 * With an account and no password in DATABASE_URL and OpenBao configured (deploy/local-openbao.env),
 * each new connection asks OpenBao for the password it last set. Open connections survive a change.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool, type PoolClient } from "pg";
import { openbaoConfigured, openbaoDatabasePassword, openbaoRotateDatabasePassword } from "../utils/openbao.ts";
import * as schema from "./schema.ts";

const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
const fromOpenbao = Boolean(url?.username && !url.password && openbaoConfigured());

// Not a connection string: pg lets the empty password in one override `password`.
const account = fromOpenbao
  ? {
      host: url!.hostname,
      port: Number(url!.port || 5432),
      user: decodeURIComponent(url!.username),
      database: decodeURIComponent(url!.pathname.slice(1)),
      ssl: !["disable", null].includes(url!.searchParams.get("sslmode")),
    }
  : undefined;

let lastPassword: string | undefined;
let checked: Promise<void> | undefined;

/**
 * Once per process: tries the password, and has OpenBao set a new one if Postgres refuses it, which
 * is the case after either of the two was restored from a backup.
 */
async function checkPassword(): Promise<void> {
  const client = new Client({ ...account, password: await openbaoDatabasePassword() });
  try {
    await client.connect();
  } catch (e) {
    if ((e as { code?: string }).code !== "28P01") throw e;
    await openbaoRotateDatabasePassword();
    console.warn("db: Postgres refused OpenBao's database password; OpenBao set a new one");
  } finally {
    await client.end().catch(() => {});
  }
}

/** The password for one new connection (async). Falls back to the last one while OpenBao is unreachable. */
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
 */
class OpenbaoClient extends Client {
  // @ts-expect-error pg types connect() as two overloads; this one implementation serves both.
  override connect(callback?: (err: Error) => void): any {
    const ready = password().then((p) => {
      this.password = p;
    });
    if (!callback) return ready.then(() => super.connect());
    ready.then(() => super.connect(callback), callback);
  }
}

const pool = new Pool(account ? { ...account, Client: OpenbaoClient as unknown as new () => PoolClient } : { connectionString: process.env.DATABASE_URL });

/** The shared Drizzle client (pool created once at startup). */
export const db = drizzle(pool, { schema });
