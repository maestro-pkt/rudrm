<# 
  clean-vm.ps1 - run INSIDE the Windows test VM, as the test user.

  1. Removes every RUDRM user certificate (with its private key) from the
     certificate stores. A certificate counts as RUDRM if it chains to a CA
     named by the MSI's CABUNDLE (HKLM\SOFTWARE\RUDRM\Agent, read before
     uninstall) or by C:\RUDRM\ca-bundle.pem, or if its issuer/subject names
     RUDRM. Non-RUDRM certificates are left alone.
  2. Uninstalls the RUDRM MSI silently (/qn /norestart). Needs admin, so the
     script re-launches itself elevated when needed - that UAC prompt is the
     one modal it cannot avoid; everything else runs without interaction.
  3. Removes what the VM guest setup (rudrm-guest.ps1 -Stage machine) added
     outside the MSI: the test root/intermediate CAs from the machine stores,
     the Edge auto-select-certificate policy, and C:\RUDRM itself (including
     the MSI and setup logs). The hosts entry is deliberately left alone.

  Safe to run repeatedly: missing certificates and a missing MSI are not errors.
#>
$ErrorActionPreference = "Stop"
$Dest = "C:\RUDRM"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
Start-Transcript -Append -Path (Join-Path $Dest "clean-vm.log") | Out-Null

try {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) {
    Write-Output "Not elevated; re-launching with a UAC prompt..."
    $args = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"")
    $p = Start-Process powershell.exe -ArgumentList $args -Verb RunAs -Wait -PassThru
    Write-Output "Elevated run finished, exit code $($p.ExitCode)"
    exit $p.ExitCode
  }

  # --- Which CA names count as "RUDRM"? Read them before uninstall removes the registry keys.
  $issuerCns = New-Object System.Collections.Generic.HashSet[string]
  $bundlePaths = @()
  $agentKey = "HKLM:\SOFTWARE\RUDRM\Agent"
  if (Test-Path $agentKey) {
    $caBundle = (Get-ItemProperty $agentKey -ErrorAction SilentlyContinue).CaBundle
    if ($caBundle) { $bundlePaths += $caBundle }
  }
  $bundlePaths += (Join-Path $Dest "ca-bundle.pem")
  foreach ($bundle in ($bundlePaths | Select-Object -Unique)) {
    if (-not (Test-Path $bundle)) { continue }
    $pem = Get-Content $bundle -Raw
    foreach ($m in [regex]::Matches($pem, "-----BEGIN CERTIFICATE-----(.+?)-----END CERTIFICATE-----", "Singleline")) {
      $der = [Convert]::FromBase64String(($m.Groups[1].Value -replace "\s", ""))
      $ca = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList @(,$der)
      if ($ca.Subject -match "CN=([^,]+)") { [void]$issuerCns.Add($Matches[1].Trim()) }
    }
  }
  Write-Output ("RUDRM issuer CNs: " + (($issuerCns | Sort-Object) -join "; "))

  function Test-RudrmCert($cert) {
    if ($cert.Issuer -match "CN=([^,]+)" -and $issuerCns.Contains($Matches[1].Trim())) { return $true }
    return ($cert.Issuer -match "RUDRM" -or $cert.Subject -match "RUDRM|@rudrm\.test\b")
  }

  # --- 1. Remove RUDRM user certificates (current user, plus every other profile's store we can reach).
  $stores = @("Cert:\CurrentUser\My")
  foreach ($profile in (Get-ChildItem "Cert:\Users" -ErrorAction SilentlyContinue)) {
    $path = "Cert:\Users\$($profile.PSChildName)\My"
    if ($path -notin $stores) { $stores += $path }
  }
  $removed = 0
  foreach ($store in $stores) {
    $certs = Get-ChildItem $store -ErrorAction SilentlyContinue | Where-Object { Test-RudrmCert $_ }
    foreach ($cert in $certs) {
      Write-Output "Removing $store\$($cert.Thumbprint)  $($cert.Subject)  (issuer: $($cert.Issuer))"
      # certutil deletes the private key too, with no confirmation modal, unlike Remove-Item.
      if ($store -eq "Cert:\CurrentUser\My") {
        certutil.exe -user -delstore My $cert.Thumbprint | Out-Null
      } else {
        Remove-Item "$store\$($cert.Thumbprint)" -DeleteKey -Force -ErrorAction Stop
      }
      $removed++
    }
  }
  Write-Output "Removed $removed RUDRM user certificate(s)"

  # --- 2. Stop the agent so the uninstall does not hit locked files (which is where MSI modals come from).
  Get-Process rudrm-agent -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Stop-Service RudrmDevice -Force -ErrorAction SilentlyContinue

  # --- 3. Uninstall the MSI, silently. Found by UpgradeCode, so any version goes.
  $upgradeCode = "A47BBE16-56C9-47F0-BD73-9E9E6279C340"
  $productCodes = @()
  foreach ($root in @("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*")) {
    foreach ($entry in (Get-ItemProperty $root -ErrorAction SilentlyContinue)) {
      if ($entry.PSChildName -eq "{$upgradeCode}" -or $entry.UpgradeCode -eq "{$upgradeCode}") { $productCodes += $entry.PSChildName }
    }
  }
  # The Uninstall key is named by ProductCode, not UpgradeCode: fall back to the display name.
  if ($productCodes.Count -eq 0) {
    foreach ($root in @("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*")) {
      foreach ($entry in (Get-ItemProperty $root -ErrorAction SilentlyContinue)) {
        if ($entry.DisplayName -eq "RUDRM endpoint") { $productCodes += $entry.PSChildName }
      }
    }
  }
  if ($productCodes.Count -eq 0) {
    Write-Output "RUDRM MSI is not installed; nothing to uninstall"
  } else {
    foreach ($code in ($productCodes | Select-Object -Unique)) {
      $log = Join-Path $Dest "msi-uninstall.log"
      Write-Output "Uninstalling $code (/qn /norestart, log: $log)"
      $p = Start-Process msiexec.exe -ArgumentList @("/x", "$code", "/qn", "/norestart", "/l*v", "`"$log`"") -Wait -PassThru
      Write-Output "msiexec exit code $($p.ExitCode)"
      if ($p.ExitCode -notin @(0, 1605, 3010)) { throw "MSI uninstall failed with exit code $($p.ExitCode) (log: $log)" }
      if ($p.ExitCode -eq 3010) { Write-Output "A reboot is pending; the uninstall itself completed" }
    }
  }
  # --- 4. Undo the guest setup's own additions (rudrm-guest.ps1 -Stage machine).
  # Its config.json names the Edge policy rule; read it before step 5 deletes it.
  $cfg = $null
  $cfgPath = Join-Path $Dest "config.json"
  if (Test-Path $cfgPath) { $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json }

  # The CAs it imported into the machine stores, matched by thumbprint against its own .crt files.
  foreach ($crt in @("root.crt", "intermediate.crt")) {
    $crtPath = Join-Path $Dest $crt
    if (-not (Test-Path $crtPath)) { continue }
    $caCert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $crtPath
    foreach ($store in @("Root", "CA")) {
      $found = Get-ChildItem "Cert:\LocalMachine\$store" -ErrorAction SilentlyContinue | Where-Object Thumbprint -eq $caCert.Thumbprint
      foreach ($c in $found) {
        Write-Output "Removing Cert:\LocalMachine\$store\$($c.Thumbprint)  $($c.Subject)"
        certutil.exe -delstore $store $c.Thumbprint | Out-Null
      }
    }
  }

  # The Edge auto-select rule it added, matched on the server origin in config.json.
  if ($cfg -and $cfg.serverOrigin) {
    $policy = "HKLM:\SOFTWARE\Policies\Microsoft\Edge\AutoSelectCertificateForUrls"
    if (Test-Path $policy) {
      $props = (Get-ItemProperty $policy -ErrorAction SilentlyContinue).PSObject.Properties | Where-Object Name -notlike "PS*"
      foreach ($prop in $props) {
        if ([string]$prop.Value -like "*$($cfg.serverOrigin)*") {
          Write-Output "Removing Edge AutoSelectCertificateForUrls value $($prop.Name)"
          Remove-ItemProperty $policy -Name $prop.Name -ErrorAction SilentlyContinue
        }
      }
    }
  }

  # --- 5. Delete C:\RUDRM (payload, logs). The transcript log and this script, if it lives
  # there, go in the finally block / are left for the caller; everything else goes now.
  Get-ChildItem $Dest -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -ne "clean-vm.log" -and $_.FullName -ne $PSCommandPath } |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  Write-Output "clean-vm done"
} catch {
  Write-Output "FAILED: $_"
  throw
} finally {
  Stop-Transcript | Out-Null
  # Now that the transcript has closed its file, take the log and the folder too -
  # unless this script itself is inside it, in which case it is the caller's to delete.
  try {
    if ($PSCommandPath -and -not $PSCommandPath.StartsWith($Dest, [StringComparison]::OrdinalIgnoreCase)) {
      Remove-Item $Dest -Recurse -Force -ErrorAction SilentlyContinue
    }
  } catch { }
}
