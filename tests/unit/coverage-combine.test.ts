/**
 * The CI script that makes one server coverage figure from the unit and integration reports
 * (deploy/ci/coverage-combine.mjs).
 */
import { describe, expect, it } from "vitest";
import {
  combine,
  normalize,
  parseLcov,
} from "../../deploy/ci/coverage-combine.mjs";

describe("combined coverage", () => {
  it("names a source the same however each tool wrote its path", () => {
    for (const path of [
      "server/server/utils/a.ts",
      "/ws/repo/server/server/utils/a.ts",
      "C:\\ws\\server\\server\\utils\\a.ts",
      "../app/server/utils/a.ts", // c8 in CI, where server/ is also /app
      "/app/server/utils/a.ts",
    ])
      expect(normalize(path), path).toBe("server/server/utils/a.ts");
  });

  it("counts the listed lines, covered when any run reached them", () => {
    const report = (file: string, rows: [number, number][]) =>
      parseLcov(
        `SF:${file}\n${rows.map(([line, count]) => `DA:${line},${count}`).join("\n")}\nend_of_record\n`,
      );
    const all = new Map([
      ...report("server/server/a.ts", [
        [1, 0],
        [2, 0],
        [3, 0],
      ]),
      ...report("server/server/never.ts", [[1, 0]]),
    ]);
    const unit = report("server/server/a.ts", [[1, 5]]);
    // Line 9 isn't code by the list's measure, so it doesn't count.
    const integration = report("../app/server/a.ts", [
      [2, 1],
      [9, 1],
    ]);
    const result = combine(all, [unit, integration]);
    expect([result.hit, result.found]).toEqual([2, 4]);
    expect(result.lcov).toContain(
      "SF:server/server/never.ts\nDA:1,0\nLF:1\nLH:0",
    );
  });
});
