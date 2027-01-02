/**
 * @module tests/unit/reset.test
 * reset.ps1 starts an instance over and must leave the test stack usable: its PKI (pki/out-test),
 * the tracked certificate script in deploy/tls and the empty server/.env.keys the compose files
 * require. Runs the script in a throwaway checkout and declines at the prompt, so it only lists.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = resolve(__dirname, "../..");
const SCRIPT = "deploy/tls/make-internal-certs.sh";

describe("reset.ps1", () => {
  it("the certificate script compose mounts is in git", () => {
    expect(
      execFileSync("git", ["-C", REPO, "ls-files", SCRIPT], {
        encoding: "utf8",
      }).trim(),
    ).toBe(SCRIPT);
  });

  it.skipIf(process.platform !== "win32")(
    "lists what an instance made, and nothing of the test stack",
    { timeout: 60_000 },
    () => {
      const dir = mkdtempSync(join(tmpdir(), "rudrm-reset-"));
      try {
        for (const folder of [
          "deploy/tls",
          "deploy/data",
          "pki/out",
          "pki/out-test",
          "server",
        ])
          mkdirSync(join(dir, folder), { recursive: true });
        for (const file of [
          SCRIPT,
          "deploy/tls/server.key",
          "server/.env.keys",
        ])
          writeFileSync(join(dir, file), "");
        copyFileSync(join(REPO, "reset.ps1"), join(dir, "reset.ps1"));
        execFileSync("git", ["-C", dir, "init", "-q"]);
        execFileSync("git", ["-C", dir, "add", SCRIPT]);
        // Windows PowerShell can't load its own modules with PowerShell 7's PSModulePath inherited.
        const env = Object.fromEntries(
          Object.entries(process.env).filter(
            ([k]) =>
              !["psmodulepath", "drm_data_dir", "rudrm_keys_dir"].includes(
                k.toLowerCase(),
              ),
          ),
        );
        const out = spawnSync(
          "powershell",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            join(dir, "reset.ps1"),
          ],
          { input: "no\n", encoding: "utf8", env },
        ).stdout;
        expect(out).toContain("Nothing was changed.");
        const listed = out
          .split(/\r?\n/)
          .filter((l) => l.startsWith("   "))
          .map((l) => l.trim().replaceAll("\\", "/"));
        const names = listed
          .map((l) =>
            l
              .slice(l.toLowerCase().indexOf("rudrm-reset-"))
              .replace(/^[^/]+\//, ""),
          )
          .sort();
        expect(names).toEqual([
          "deploy/data",
          "deploy/tls/server.key",
          "pki/out",
        ]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
