/**
 * @module utils/secret-env
 * Passwords from files. Compose mounts each one under /run/secrets and names it in NAME_FILE, so
 * that it is not in the container's configuration, which anyone who can ask Docker about the
 * container reads (deploy/docker-compose.yml). Without NAME_FILE, NAME itself is used.
 *
 * Called by: db/index.ts, utils/s3.ts and drizzle.config.ts. Plain Node runs it too (db:seed,
 * kms:rewrap), so it imports nothing of Nitro's.
 */
import { readFileSync } from "node:fs";

/**
 * The value of a password setting: the content of the file NAME_FILE names, else NAME.
 * @throws when NAME_FILE names a file that can't be read.
 */
export function secretEnv(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const file = env[`${name}_FILE`];
  const value = file ? readFileSync(file, "utf8").replace(/\r?\n$/, "") : "";
  return value || env[name];
}

/**
 * DATABASE_URL, with the password of DATABASE_PASSWORD_FILE where the URL has none.
 * @returns undefined without DATABASE_URL.
 */
export function databaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const password = secretEnv("DATABASE_PASSWORD", env);
  if (!env.DATABASE_URL || !password) return env.DATABASE_URL;
  const url = new URL(env.DATABASE_URL);
  url.password ||= password;
  return url.toString();
}
