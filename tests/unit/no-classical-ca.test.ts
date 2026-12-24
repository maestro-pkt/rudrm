// RUDRM holds no classical CA: the RUDRM PKI (or a company CA) issues every certificate a browser,
// a person or the web server uses. This fails when a classical/ path, the old issuing scripts or a
// classical CA's creation comes back into the repository.
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const self = "tests/unit/no-classical-ca.test.ts";
const banned: [string, RegExp][] = [
  ["a classical/ path", /(?<![\w-])classical[\/\\](ca|intermediate|server|users|ca-bundle\.pem|generations\.json)\b/],
  ["the old issuing script", /user-pki\.(sh|ps1)/],
  ["a classical CA being made", /CN=[^"\n]*Classical (Root|Intermediate) CA/],
];
// The agent's fixture is a public certificate of an old CA, for telling old from new; history pages
// describe what was, and the move runbook names what to remove.
const skipped = /^(agent\/tests-fixtures\/|site\/history\/|docs\/history\/|server\/drizzle\/|site\/maintain\/move-to-rudrm-pki\.md$)/;

describe("no classical CA", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((f) => f && f !== self && !skipped.test(f) && !/\.(png|jpe?g|gif|ico|pdf|pptx|woff2?|webm|mp4|zip|cab|dll)$/i.test(f));

  it.each(banned)("no tracked file has %s", (_, pattern) => {
    const found = files.flatMap((f) => {
      const path = join(repo, f);
      if (!existsSync(path)) return [];
      return readFileSync(path, "utf8").split("\n").flatMap((line, i) => (pattern.test(line) ? [`${f}:${i + 1}`] : []));
    });
    expect(found).toEqual([]);
  });
});
