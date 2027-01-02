/**
 * @module tests/unit/setup-acl.test
 * setup.ps1's Protect-Private: on Windows, keys and passwords in the checkout are given to this
 * account, the system and administrators only (threat model T-63). Loads just that function through
 * PowerShell's parser, so nothing of setup itself runs.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const setup = resolve(__dirname, "../../setup.ps1");

const ps = (script: string) =>
  execFileSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    // Windows PowerShell can't load its own modules with PowerShell 7's PSModulePath inherited.
    {
      encoding: "utf8",
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([k]) => k.toLowerCase() !== "psmodulepath",
        ),
      ),
    },
  );

/** PowerShell that defines just the two functions out of setup.ps1. */
const load = `
        $ast = [Management.Automation.Language.Parser]::ParseFile('${setup}', [ref]$null, [ref]$null)
        foreach ($name in 'Assert-Native', 'Protect-Private') {
          $fn = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
          if (-not $fn) { throw "setup.ps1 has no $name" }
          . ([scriptblock]::Create($fn.Extent.Text))
        }`;

describe.skipIf(process.platform !== "win32")("Protect-Private", () => {
  it(
    "leaves a folder, what is in it and a single file to three accounts",
    { timeout: 60_000 },
    () => {
      const dir = mkdtempSync(join(tmpdir(), "rudrm-acl-"));
      try {
        const file = join(mkdtempSync(join(dir, "f-")), ".env");
        writeFileSync(file, "secret");
        const folder = mkdtempSync(join(dir, "d-"));
        writeFileSync(join(folder, "before.key"), "secret");
        const out = ps(`
        $ErrorActionPreference = 'Stop'
        $onWindows = $true
        ${load}
        # Entries set on the items themselves, which dropping inheritance alone would leave.
        icacls '${folder}' /grant '*S-1-5-32-545:(OI)(CI)R' | Out-Null
        icacls '${join(folder, "before.key")}' /grant '*S-1-5-32-545:R' | Out-Null
        icacls '${file}' /grant '*S-1-5-32-545:R' | Out-Null
        Protect-Private '${folder}'
        Protect-Private '${file}'
        # A second run of setup finds them already closed.
        Protect-Private '${folder}'
        Protect-Private '${file}'
        Set-Content -LiteralPath '${join(folder, "after.key")}' -Value x
        "me=$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)"
        foreach ($p in '${folder}', '${join(folder, "before.key")}', '${join(folder, "after.key")}', '${file}') {
          (Get-Acl -LiteralPath $p).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]).IdentityReference.Value -join ','
        }`)
          .trim()
          .split(/\r?\n/);
        const allowed = [out[0].slice(3), "S-1-5-18", "S-1-5-32-544"].sort();
        expect(out.slice(1).map((line) => line.split(",").sort())).toEqual([
          allowed,
          allowed,
          allowed,
          allowed,
        ]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it(
    "refuses a folder holding a link, and changes nothing behind it",
    { timeout: 60_000 },
    () => {
      const dir = mkdtempSync(join(tmpdir(), "rudrm-acl-"));
      try {
        const outside = mkdtempSync(join(dir, "outside-"));
        writeFileSync(join(outside, "theirs.txt"), "x");
        const folder = mkdtempSync(join(dir, "d-"));
        symlinkSync(outside, join(folder, "planted"), "junction");
        const out = ps(`
        $ErrorActionPreference = 'Stop'
        $onWindows = $true
        ${load}
        icacls '${outside}' /grant '*S-1-5-32-545:(OI)(CI)R' | Out-Null
        try { Protect-Private '${folder}'; 'allowed' } catch { 'refused' }
        (Get-Acl -LiteralPath '${join(outside, "theirs.txt")}').GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]).IdentityReference.Value -join ','`)
          .trim()
          .split(/\r?\n/);
        expect(out[0]).toBe("refused");
        expect(out[1]).toContain("S-1-5-32-545");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
