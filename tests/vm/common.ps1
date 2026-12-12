# Shared by windows-vm.ps1 and linux-browser.ps1 (dot-sourced). Builds a
# throwaway folder holding one person's keys in the form both test machines
# import: a .p12 (key + certificate + intermediate) with a fresh random
# password, and the classical root and intermediate CA certificates.
#
# The keys come from one of:
#   -User alice | bob | carol | <email>   pki/out/classical/users/<name>.{crt,key}
#   -CertPath x.crt -KeyPath x.key         any PEM pair issued by the classical intermediate
#   -P12Path x.p12 -P12Password ...        an existing bundle (re-wrapped with a new password)
#
# Needs Docker (OpenSSL runs in the alpine/openssl image, as for the PKI).

$ErrorActionPreference = "Stop"
$script:Repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$script:PkiOut = Join-Path $script:Repo "pki\out\classical"
$script:OpenSslImage = "alpine/openssl:latest"

function New-RandomSecret([int]$Bytes = 18) {
  $b = [byte[]]::new($Bytes)
  # RandomNumberGenerator::Fill(Span) is .NET Core/5+ only (fails in Windows
  # PowerShell 5.1 / .NET Framework). Create()+GetBytes works on both.
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($b) } finally { $rng.Dispose() }
  # Base64url without padding: safe in cmd, PowerShell, sh and file names.
  [Convert]::ToBase64String($b).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

function Resolve-UserKeys {
  param([string]$User, [string]$CertPath, [string]$KeyPath, [string]$P12Path, [string]$P12Password)

  $sources = @([bool]$User, [bool]($CertPath -or $KeyPath), [bool]$P12Path) | Where-Object { $_ }
  if (@($sources).Count -ne 1) {
    throw "Give the keys one way: -User <name>, or -CertPath with -KeyPath, or -P12Path with -P12Password."
  }
  if ($User) {
    $users = Join-Path $script:PkiOut "users"
    $CertPath = Join-Path $users "$User.crt"
    $KeyPath = Join-Path $users "$User.key"
    if (-not (Test-Path $CertPath) -or -not (Test-Path $KeyPath)) {
      throw "No certificate and key for '$User' in $users. Sample users are alice, bob, carol; people added later are <email> (pki\user-pki.ps1 add <email>)."
    }
  }
  if ($CertPath -and -not $KeyPath) { throw "-CertPath needs -KeyPath." }
  if ($KeyPath -and -not $CertPath) { throw "-KeyPath needs -CertPath." }
  if ($P12Path -and -not $P12Password) { throw "-P12Path needs -P12Password." }
  foreach ($f in @($CertPath, $KeyPath, $P12Path) | Where-Object { $_ }) {
    if (-not (Test-Path $f)) { throw "Not found: $f" }
  }
  foreach ($f in "ca\root.crt", "intermediate\intermediate.crt") {
    if (-not (Test-Path (Join-Path $script:PkiOut $f))) { throw "Missing pki\out\classical\$f. Build the PKI first (pki\README.md)." }
  }

  $stage = Join-Path ([IO.Path]::GetTempPath()) ("rudrm-keys-" + [guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $stage | Out-Null
  $in = Join-Path $stage "in"
  New-Item -ItemType Directory -Path $in | Out-Null
  Copy-Item (Join-Path $script:PkiOut "ca\root.crt") (Join-Path $stage "root.crt")
  Copy-Item (Join-Path $script:PkiOut "intermediate\intermediate.crt") (Join-Path $stage "intermediate.crt")

  $pass = New-RandomSecret
  $env:RUDRM_NEW_PASS = $pass
  try {
    if ($P12Path) {
      Copy-Item $P12Path (Join-Path $in "src.p12")
      $env:RUDRM_OLD_PASS = $P12Password
      $sh = 'openssl pkcs12 -in /w/in/src.p12 -nodes -passin env:RUDRM_OLD_PASS -out /w/in/all.pem && ' +
            'openssl pkcs12 -export -in /w/in/all.pem -certfile /w/intermediate.crt -passout env:RUDRM_NEW_PASS -out /w/user.p12'
    } else {
      Copy-Item $CertPath (Join-Path $in "user.crt")
      Copy-Item $KeyPath (Join-Path $in "user.key")
      $sh = 'openssl pkcs12 -export -in /w/in/user.crt -inkey /w/in/user.key -certfile /w/intermediate.crt ' +
            '-passout env:RUDRM_NEW_PASS -out /w/user.p12'
    }
    # Print the subject so the caller can say whose keys these are.
    $sh += ' && openssl pkcs12 -in /w/user.p12 -passin env:RUDRM_NEW_PASS -nokeys -clcerts | openssl x509 -noout -subject -enddate'
    $out = & docker run --rm -v "${stage}:/w" -e RUDRM_NEW_PASS -e RUDRM_OLD_PASS --entrypoint sh $script:OpenSslImage -c $sh 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Couldn't build the .p12 (is Docker running?):`n$($out -join "`n")" }
  } finally {
    Remove-Item Env:RUDRM_NEW_PASS, Env:RUDRM_OLD_PASS -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $in -ErrorAction SilentlyContinue
  }
  Set-Content -Path (Join-Path $stage "p12pass.txt") -Value $pass -NoNewline -Encoding ascii
  $subject = ($out | Where-Object { $_ -match '^subject=' }) -replace '^subject=\s*', ''
  $expires = ($out | Where-Object { $_ -match '^notAfter=' }) -replace '^notAfter=', ''
  [pscustomobject]@{ Dir = $stage; Subject = "$subject"; Expires = "$expires" }
}
