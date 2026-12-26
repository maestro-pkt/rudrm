<#
.SYNOPSIS
Fetches the TPM makers' certificates, so the server can check that a PC's TPM is genuine.

.DESCRIPTION
Microsoft collects the root and intermediate certificates of the TPM makers (AMD, Infineon,
Intel, Nuvoton, STMicroelectronics and others) in one signed file, TrustedTpm.cab. This script
downloads it, checks Microsoft's signature (on Windows; elsewhere it relies on HTTPS), and writes
the certificates to pki/<out>/ek-ca/tpm-makers.pem, which DEVICE_EK_CA_DIR points at. It also
refreshes the committed snapshot in pki/tpm-makers.pem beside this script, which make-pki.sh
copies into every fresh PKI's ek-ca, so a new PKI verifies TPMs even offline or before this
script is ever run. The snapshot goes stale as makers add certificates for new chips; run this
script again now and then and commit the refreshed snapshot.

Other files in ek-ca are left alone. The server reads the folder for every request, so there is
nothing to restart.

Needs Docker, like the other scripts here. Works on Windows and Linux (PowerShell 7).

.PARAMETER Out
The PKI folder under pki/. Default: PKI_OUT_DIR, or "out".

.EXAMPLE
.\pki\tpm-makers.ps1
#>
param([ValidatePattern('^[A-Za-z0-9._-]+$')][string]$Out = $(if ($env:PKI_OUT_DIR) { $env:PKI_OUT_DIR } else { 'out' }))
# Any PowerShell error ends the script. Programs such as docker report errors by exit code instead,
# so $LASTEXITCODE is checked after them.
$ErrorActionPreference = 'Stop'

# Microsoft's own link to the current file: https://learn.microsoft.com/windows-server/security/guarded-fabric-shielded-vm/guarded-fabric-install-trusted-tpm-root-certificates
$source = 'https://go.microsoft.com/fwlink/?linkid=2097925'
$pki = Join-Path $PSScriptRoot $Out
if (-not (Test-Path $pki -PathType Container)) { throw "There is no $pki. Build the PKI first." }

# A new temporary folder for the download; "finally" below deletes it whatever happens.
$work = Join-Path ([IO.Path]::GetTempPath()) "rudrm-tpm-makers-$([Guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory $work | Out-Null
try {
  $cab = Join-Path $work 'TrustedTpm.cab'
  Invoke-WebRequest $source -OutFile $cab -TimeoutSec 120
  # Windows PowerShell (before version 6) has no $IsWindows, but it only runs on Windows.
  if ($IsWindows -or $PSVersionTable.PSVersion.Major -lt 6) {
    $signature = Get-AuthenticodeSignature $cab
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') {
      throw "The downloaded file is not signed by Microsoft ($($signature.Status)). Nothing was changed."
    }
  }
  # The Microsoft folder is left out: those sign attestation identities, not TPMs, and are most of the file.
  # A few STMicroelectronics certificates have a malformed serial number that OpenSSL refuses; they are skipped.
  # The shell script the container runs. A .cab is Microsoft's archive format. Each certificate is
  # read as PEM (text) or else as DER (binary) and written as PEM. A count below 100 is treated as a
  # failure, and the result is renamed into place only when complete, so the server never reads half
  # a file. The files get the owner of the PKI folder instead of root.
  $convert = @'
set -e
apk add -q --no-progress cabextract openssl
mkdir /tmp/x && cabextract -q -d /tmp/x /work/TrustedTpm.cab
cd /tmp/x && rm -rf Microsoft
find . -type f \( -iname '*.cer' -o -iname '*.crt' -o -iname '*.der' \) | sort | while read -r f; do
  openssl x509 -in "$f" 2>/dev/null || openssl x509 -inform DER -in "$f" 2>/dev/null || echo "skipped (unreadable): $f" >&2
done > /tmp/makers.pem
n=$(grep -c 'BEGIN CERTIFICATE' /tmp/makers.pem)
[ "$n" -ge 100 ] || { echo "only $n certificates found: the file's layout may have changed" >&2; exit 1; }
mkdir -p /out/ek-ca
cp /tmp/makers.pem /out/ek-ca/tpm-makers.tmp
chown -R "$(stat -c %u:%g /out)" /out/ek-ca
mv /out/ek-ca/tpm-makers.tmp /out/ek-ca/tpm-makers.pem
echo "$n TPM maker certificates written to ek-ca/tpm-makers.pem"
'@ -replace "`r", ''
  # Run from a file, not sh -c: Windows PowerShell 5.1 drops the double quotes inside an argument.
  [IO.File]::WriteAllText((Join-Path $work 'convert.sh'), $convert)
  docker run --rm -v "${work}:/work:ro" -v "${pki}:/out" --entrypoint sh alpine:3.22 /work/convert.sh
  if ($LASTEXITCODE) { throw 'Converting the TPM maker certificates failed. Nothing was changed.' }
  # Refresh the committed snapshot make-pki.sh seeds from (same download, so
  # -Out only chooses which PKI folder is filled as well).
  Copy-Item -LiteralPath (Join-Path $pki 'ek-ca/tpm-makers.pem') -Destination (Join-Path $PSScriptRoot 'tpm-makers.pem') -Force
  Write-Host 'Refreshed the committed snapshot pki/tpm-makers.pem (commit it).'
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force
}
