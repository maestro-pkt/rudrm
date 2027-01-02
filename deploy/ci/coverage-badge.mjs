/**
 * @module deploy/ci/coverage-badge
 * Per-part coverage badges for the README, generated locally or in CI from
 * each toolchain's own summary file. No external service: this instance is
 * private/LAN-only, so badges hosted elsewhere (Codecov, shields.io
 * endpoint) cannot read it back.
 *
 * Parts (percentages are NOT merged across languages - the denominators are
 * incomparable; each badge is labelled with what it measures):
 *   server unit        Vitest v8 json-summary, statements over
 *                      server/server/utils/** (tests/vitest.unit.config.ts)
 *   server integration c8 json-summary over the API suite's server process
 *                      (NODE_V8_COVERAGE in the test stack, see
 *                      deploy/docker-compose.test.yml), statements
 *   server             lines of all of server/server/ that either run reached (coverage-combine.mjs)
 *   agent              cargo-llvm-cov lcov, lines over the Rust workspace
 *   office core        Coverlet cobertura, lines over Rudrm.Office.Core
 *
 * Usage (from the repo root; defaults reproduce the server-unit badge):
 *   node deploy/ci/coverage-badge.mjs [--label <text>] [--input <file>] [--format json|lcov|cobertura] [--output <file.svg>]
 * Refresh commands:
 *   server unit:        (cd tests && npm run test:unit:cov)\
 *                       node deploy/ci/coverage-badge.mjs
 *   server integration: node deploy/ci/stop-test-server.mjs   (flushes V8 coverage)\
 *                       tests/node_modules/.bin/c8 report --allowExternal \
 *                         --temp-directory coverage/server-only \
 *                         --reporter=json-summary --reports-dir coverage/server-integration\
 *                       node deploy/ci/coverage-badge.mjs --label "server integration coverage" \
 *                         --only-prefix "/app/server/" \
 *                         --input coverage/server-integration/coverage-summary.json \
 *                         --output docs/badges/server-integration.svg
 *                       (ci.yml has the full sequence, incl. copying the
 *                       container's .output sourcemaps out for c8.)
 *   agent:              cargo llvm-cov --workspace --lcov --output-path coverage/agent/lcov.info\
 *                       node deploy/ci/coverage-badge.mjs --label agent \
 *                         --input coverage/agent/lcov.info --output docs/badges/agent.svg
 *   office core:        dotnet test office-addin/Rudrm.Office.Tests/... /p:CollectCoverage=true ...\
 *                       node deploy/ci/coverage-badge.mjs --label "office core" \
 *                         --input coverage/office-core/coverage.cobertura.xml --output docs/badges/office-core.svg
 * CI runs the same commands writing into the reports artifacts, and publishes the SVGs to the
 * `badges` branch (publish-badges.sh), which the README shows.
 *
 * Called by: .forgejo/workflows/ci.yml, once per badge.
 * Exits 1 when the input holds no usable percentage.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root, so the defaults work from any working directory. */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Reads one `--name value` option from the command line.
 * Called by: the constants below, and pctFrom() for --only-prefix.
 * @param {string} name - the option, dashes included.
 * @param {string} fallback - returned when it is absent or has no value.
 * @returns {string} the value.
 */
function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const label = arg("--label", "server unit coverage");
const input =
  arg("--input", "") ||
  [
    resolve(process.cwd(), "coverage/unit/coverage-summary.json"),
    resolve(REPO, "coverage/unit/coverage-summary.json"),
    resolve(REPO, "tests/coverage/unit/coverage-summary.json"),
  ].find((p) => existsSync(p)) ||
  resolve(REPO, "coverage/unit/coverage-summary.json");
const output = resolve(
  arg("--output", resolve(REPO, "docs/badges/server-unit.svg")),
);
const raw = readFileSync(input, "utf8");

/**
 * The coverage percentage in the input file (`raw`).
 * Called by: this script, once.
 * @param {string} format - "lcov", "cobertura" or "json".
 * @returns {number | undefined} 0-100; NaN or undefined when the report has none, refused below.
 */
function pctFrom(format) {
  if (format === "lcov") {
    // Lines: sum LF (lines found) and LH (lines hit) over every record.
    let found = 0,
      hit = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith("LF:")) found += Number(line.slice(3));
      else if (line.startsWith("LH:")) hit += Number(line.slice(3));
    }
    return found > 0 ? (hit / found) * 100 : NaN;
  }
  if (format === "cobertura") {
    const m = raw.match(/<coverage[^>]*\bline-rate="([\d.]+)"/);
    return m ? Number(m[1]) * 100 : NaN;
  }
  // json-summary (Vitest, c8): total.statements.pct, optionally recomputed
  // over entries whose path contains --only-prefix (c8's unfiltered report
  // also counts bundled node_modules and client code).
  const j = JSON.parse(raw);
  const only = arg("--only-prefix", "");
  if (!only) return j?.total?.statements?.pct;
  let covered = 0,
    total = 0;
  for (const [path, v] of Object.entries(j)) {
    // The seed script runs on the same server but isn't part of it.
    if (
      path !== "total" &&
      path.includes(only) &&
      !path.endsWith("db/seed.ts")
    ) {
      covered += v.statements.covered;
      total += v.statements.total;
    }
  }
  return total > 0 ? (covered / total) * 100 : NaN;
}

const format =
  arg("--format", "") ||
  (input.endsWith(".info") || input.endsWith(".lcov")
    ? "lcov"
    : input.endsWith(".xml")
      ? "cobertura"
      : "json");
const pct = pctFrom(format);
if (typeof pct !== "number" || !Number.isFinite(pct) || pct < 0 || pct > 100) {
  console.error(`no coverage percentage (${format}) in ${input}`);
  process.exit(1);
}

const value = `${Math.round(pct)}%`;
const color =
  pct >= 80
    ? "#4c1"
    : pct >= 70
      ? "#97ca00"
      : pct >= 60
        ? "#dfb317"
        : pct >= 50
          ? "#fe7d37"
          : "#e05d44";

// Verdana-ish advance widths at 11px, good enough for a flat badge; the
// textLength attributes below pin the rendered text to the segment width.
const WIDTHS = {
  " ": 3.5,
  "%": 10.5,
  i: 3,
  l: 3,
  j: 3,
  f: 3.5,
  t: 4,
  ".": 3.5,
  "-": 4,
};
/**
 * Estimated width of a text in pixels.
 * Called by: the two widths below.
 * @param {string} s - the text.
 * @returns {number} the width.
 */
const textWidth = (s) =>
  [...s].reduce(
    (n, c) => n + (WIDTHS[c] ?? (c >= "A" && c <= "Z" ? 7.5 : 6.2)),
    0,
  );
const leftW = Math.ceil(textWidth(label)) + 10;
const rightW = Math.ceil(textWidth(value)) + 10;
/**
 * Escapes &, < and > for XML. Quotes stay as they are, so a label must not contain one.
 * Called by: the SVG template.
 * @param {string} s - the text.
 * @returns {string} the escaped text.
 */
const esc = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${leftW + rightW}" height="20" role="img" aria-label="${esc(label)}: ${esc(value)}">
  <title>${esc(label)}: ${esc(value)}</title>
  <rect width="${leftW}" height="20" fill="#555"/>
  <rect x="${leftW}" width="${rightW}" height="20" fill="${color}"/>
  <g fill="#fff" font-family="Verdana,Geneva,sans-serif" font-size="11">
    <text x="5" y="14" textLength="${leftW - 10}" lengthAdjust="spacingAndGlyphs">${esc(label)}</text>
    <text x="${leftW + 5}" y="14" textLength="${rightW - 10}" lengthAdjust="spacingAndGlyphs">${esc(value)}</text>
  </g>
</svg>
`;

mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, svg);
console.log(`${label}: ${value} -> ${output}`);
