/**
 * @module deploy/ci/coverage-combine
 * One line-coverage figure from several lcov reports of the same sources.
 *
 *   node deploy/ci/coverage-combine.mjs --lines all.info --hits unit.info --hits e2e.info --output out.info
 *
 * `--lines` says which lines count: a report that lists every source, run or not. A line is covered
 * when any `--hits` report ran it. The reports may come from different tools, which disagree about
 * which lines are code, so only `--lines` decides that.
 *
 * Called by: .forgejo/workflows/ci.yml, before coverage-badge.mjs.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A source path as the same repository-relative name, however a tool wrote it. In CI the server's
 * directory `server/` is also linked as /app, which the server's source maps use.
 * @param {string} path - the path after `SF:`.
 * @returns {string} e.g. `server/server/utils/audit.ts`.
 */
export function normalize(path) {
  const p = path.replaceAll("\\", "/");
  const at = p.indexOf("server/server/");
  if (at >= 0) return p.slice(at);
  // c8 writes the linked path as it is, relative to where it ran: ../app/server/...
  const linked = /(?:^|\/)app\/server\/(.*)$/.exec(p);
  return linked ? `server/server/${linked[1]}` : p;
}

/**
 * @param {string} lcov - a report's text.
 * @returns {Map<string, Map<number, number>>} per source, each listed line and how often it ran.
 */
export function parseLcov(lcov) {
  const files = new Map();
  let lines;
  for (const row of lcov.split(/\r?\n/)) {
    if (row.startsWith("SF:")) {
      const name = normalize(row.slice(3));
      lines = files.get(name) ?? new Map();
      files.set(name, lines);
    } else if (row.startsWith("DA:") && lines) {
      const [line, count] = row.slice(3).split(",").map(Number);
      lines.set(line, Math.max(count, lines.get(line) ?? 0));
    }
  }
  return files;
}

/**
 * @param {Map<string, Map<number, number>>} all - which lines count.
 * @param {Map<string, Map<number, number>>[]} hits - the runs.
 * @returns {{ lcov: string, found: number, hit: number }} the combined report.
 */
export function combine(all, hits) {
  let lcov = "";
  let found = 0;
  let hit = 0;
  for (const [name, lines] of all) {
    let fileHit = 0;
    let rows = "";
    for (const line of lines.keys()) {
      const covered = hits.some((run) => (run.get(name)?.get(line) ?? 0) > 0)
        ? 1
        : 0;
      rows += `DA:${line},${covered}\n`;
      fileHit += covered;
    }
    lcov += `SF:${name}\n${rows}LF:${lines.size}\nLH:${fileHit}\nend_of_record\n`;
    found += lines.size;
    hit += fileHit;
  }
  return { lcov, found, hit };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const options = { "--lines": [], "--hits": [], "--output": [] };
  for (let i = 2; i < process.argv.length; i += 2)
    options[process.argv[i]]?.push(process.argv[i + 1]);
  const [linesFile] = options["--lines"];
  const [output] = options["--output"];
  if (!linesFile || !output || !options["--hits"].length) {
    console.error(
      "usage: coverage-combine.mjs --lines <lcov> --hits <lcov> [--hits <lcov>] --output <lcov>",
    );
    process.exit(2);
  }
  const read = (file) => parseLcov(readFileSync(file, "utf8"));
  // A missing report would quietly lower the figure, so it is an error instead.
  const result = combine(read(linesFile), options["--hits"].map(read));
  mkdirSync(dirname(resolve(output)), { recursive: true });
  writeFileSync(output, result.lcov);
  console.log(`combined: ${result.hit} of ${result.found} lines -> ${output}`);
}
