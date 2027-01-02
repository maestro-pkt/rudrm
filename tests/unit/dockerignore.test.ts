/**
 * @module tests/unit/dockerignore.test
 * The production image is built with `COPY . .` from server/ (server/Dockerfile), so a local secrets
 * file that git ignores but .dockerignore doesn't would be baked into a release (threat model T-62).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const lines = (file: string) =>
  readFileSync(resolve(__dirname, "../../server", file), "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));

describe("server/.dockerignore", () => {
  const ignored = lines(".dockerignore");

  it("keeps out every env file git ignores, and .env.key", () => {
    const wanted = [
      ...lines(".gitignore").filter((l) => l.startsWith(".env")),
      ".env.key",
    ];
    expect(wanted).toContain(".env.local");
    for (const pattern of wanted) expect(ignored).toContain(pattern);
  });
});
