<#
.SYNOPSIS
  Renders dialog.svg and banner.svg to the 24-bit BMPs that Windows Installer needs.
.DESCRIPTION
  Run it after editing either SVG, and commit the BMPs: build-msi.ps1 only uses them.
  Needs Microsoft Edge. The sizes are the ones WixUI expects. Run by hand only.
#>
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
# Edge without a window ("headless") opens each picture and saves a screenshot.
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$tmp = Join-Path ([IO.Path]::GetTempPath()) "rudrm-art-$PID"
New-Item -ItemType Directory $tmp | Out-Null
try {
  foreach ($a in @{ n = "dialog"; w = 493; h = 312 }, @{ n = "banner"; w = 493; h = 58 }) {
    # A taller window than the picture: Edge enforces a minimum size. The BMP is cropped from it.
    $png = Join-Path $tmp "$($a.n).png"
    $url = ([Uri](Join-Path $PSScriptRoot "$($a.n).svg")).AbsoluteUri
    Start-Process $edge -Wait -WindowStyle Hidden -ArgumentList "--headless", "--disable-gpu", "--force-device-scale-factor=1",
      "--disable-lcd-text", "--window-size=800,600", "--user-data-dir=`"$tmp\profile`"", "--screenshot=`"$png`"", "`"$url`""
    if (-not (Test-Path $png)) { throw "Edge did not render $($a.n).svg" }
    $src = [Drawing.Bitmap]::new($png)
    $rect = [Drawing.Rectangle]::new(0, 0, $a.w, $a.h)
    # Cut the picture out of the top left corner, without transparency: 24 bits per pixel.
    $bmp = $src.Clone($rect, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $bmp.Save((Join-Path $PSScriptRoot "$($a.n).bmp"), [Drawing.Imaging.ImageFormat]::Bmp)
    $bmp.Dispose(); $src.Dispose()
  }
} finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
