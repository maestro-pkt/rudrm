/**
 * @module tests/unit/secret-env.test
 * Passwords read from files (server/server/utils/secret-env.ts).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { databaseUrl, secretEnv } from "../../server/server/utils/secret-env";

const dir = mkdtempSync(join(tmpdir(), "rudrm-secret-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (text: string) => {
  const path = join(dir, `${text.length}`);
  writeFileSync(path, text);
  return path;
};

describe("secretEnv", () => {
  it("prefers the file, without its line break, and falls back to the variable", () => {
    expect(secretEnv("A", { A: "old", A_FILE: file("new\n") })).toBe("new");
    expect(secretEnv("A", { A: "old", A_FILE: file("") })).toBe("old");
    expect(secretEnv("A", { A: "old" })).toBe("old");
    expect(() => secretEnv("A", { A_FILE: join(dir, "missing") })).toThrow();
  });

  it("puts the password into a DATABASE_URL that has none", () => {
    const DATABASE_PASSWORD_FILE = file("s3cret");
    const bare = "postgresql://app@postgres:5432/drm?sslmode=verify-full";
    expect(databaseUrl({ DATABASE_URL: bare, DATABASE_PASSWORD_FILE })).toBe(
      "postgresql://app:s3cret@postgres:5432/drm?sslmode=verify-full",
    );
    const own = "postgresql://app:mine@db:5432/drm";
    expect(databaseUrl({ DATABASE_URL: own, DATABASE_PASSWORD_FILE })).toBe(
      own,
    );
    expect(databaseUrl({ DATABASE_URL: bare })).toBe(bare);
  });
});
