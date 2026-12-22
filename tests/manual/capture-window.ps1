<#
.SYNOPSIS
  Screen-captures a window's rectangle the way screenshot tools do (BitBlt
  from the screen) - the capture-exclusion proof for the protected viewer.
.DESCRIPTION
  -Backdrop opens a full-screen magenta window (a separate process; prints
  its pid) so the area behind the target window is a known colour. -Title
  finds the window by title, lifts it above the backdrop, captures its
  rectangle and prints JSON with the magenta share (backdrop showing
  through = window excluded from capture, T-20) and white share (page).
  Driven by viewer-tier-e.mjs; raise the backdrop directly behind the
  window first, or the capture contains whatever else is on the desktop.
.PARAMETER Title
  Window title to find (capture mode).
.PARAMETER Out
  Optional PNG path for the captured rectangle.
.PARAMETER Backdrop
  Open the magenta backdrop instead of capturing (blocks until closed).
.EXAMPLE
  pwsh tests/manual/capture-window.ps1 -Backdrop
  pwsh tests/manual/capture-window.ps1 -Title "RUDRM protected viewer" -Out shot.png
.NOTES
  Interactive desktop session only (GUI/WinSta); DPI-aware so coordinates match
  GetWindowRect on scaled displays. No comment lines may go inside the
  Add-Type here-string below - it is C# code, not PowerShell comments.
#>
# Screen-captures a window's rectangle the way screenshot tools do
# (BitBlt from the screen), for tests/manual/viewer-protected.mjs (T-20).
#
#   -Backdrop  opens a full-screen magenta window and prints its process id
#   -Title     finds the window with that title, lifts it above everything,
#              captures its rectangle, and prints JSON: the share of magenta
#              pixels (the backdrop showing through, i.e. the window was left
#              out of the capture) and of white ones (the viewer page).
param([string]$Title, [string]$Out, [switch]$Backdrop)

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class W {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
}
"@
[void][W]::SetProcessDPIAware()

if ($Backdrop) {
  $f = New-Object System.Windows.Forms.Form
  $f.BackColor = [System.Drawing.Color]::Magenta
  $f.FormBorderStyle = 'None'
  $f.WindowState = 'Maximized'
  $f.ShowInTaskbar = $false
  $f.Text = 'rudrm-capture-backdrop'
  [System.Windows.Forms.Application]::Run($f)
  return
}

# [NullString]: PowerShell would pass $null as "" and match no class.
$h = [W]::FindWindow([NullString]::Value, $Title)
if ($h -eq [IntPtr]::Zero) { '{"error":"window not found"}'; exit 1 }
# The backdrop topmost, then the window above it (and both back afterwards):
# only magenta is behind the window, and nothing of the desktop is captured.
$bd = [W]::FindWindow([NullString]::Value, 'rudrm-capture-backdrop')
if ($bd -eq [IntPtr]::Zero) { '{"error":"backdrop not found"}'; exit 1 }
[void][W]::SetWindowPos($bd, [IntPtr](-1), 0, 0, 0, 0, 0x43)
[void][W]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x43)
Start-Sleep -Milliseconds 700
$r = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$r)
# Inside the frame only: the client area holds the page.
$x = $r.L + 12; $y = $r.T + 40; $w = $r.R - $r.L - 24; $hgt = $r.B - $r.T - 52
$bmp = New-Object System.Drawing.Bitmap $w, $hgt
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
[void][W]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, 0x43)
[void][W]::SetWindowPos($bd, [IntPtr](-2), 0, 0, 0, 0, 0x43)
if ($Out) { $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png) }
$magenta = 0; $white = 0; $n = 0
for ($py = 0; $py -lt $hgt; $py += 6) { for ($px = 0; $px -lt $w; $px += 6) {
  $c = $bmp.GetPixel($px, $py); $n++
  if ($c.R -gt 230 -and $c.G -lt 30 -and $c.B -gt 230) { $magenta++ }
  elseif ($c.R -gt 240 -and $c.G -gt 240 -and $c.B -gt 240) { $white++ }
} }
$g.Dispose(); $bmp.Dispose()
'{{"magenta":{0:F3},"white":{1:F3},"w":{2},"h":{3}}}' -f ($magenta / $n), ($white / $n), $w, $hgt
