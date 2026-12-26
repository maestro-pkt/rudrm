<#
.SYNOPSIS
  Screen-captures a window's rectangle the way screenshot tools do (BitBlt
  from the screen) - the capture-exclusion proof for the protected viewer.
.DESCRIPTION
  -Backdrop opens a full-screen magenta window (run it as a process of
  its own: it blocks until ended) so the area behind the target window is a
  known color. -Title finds the window by title, lifts it above the backdrop,
  captures its rectangle and prints JSON with the magenta share (backdrop showing
  through = window excluded from capture, T-20) and white share (page).
  When a window is missing it prints JSON with "error" and exits 1.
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
param([string]$Title, [string]$Out, [switch]$Backdrop)

# Windows Forms draws the backdrop window; System.Drawing holds the captured picture.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
# Compile a small C# class that calls the Windows API (user32.dll) directly: PowerShell has no
# commands for these. FindWindow finds a window by title, GetWindowRect gives its position,
# SetWindowPos changes its place in the stack of windows, and SetProcessDPIAware makes Windows give
# real pixels on a scaled display. An IntPtr holds a window's handle, the number that names it.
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
  # A window without a border, filling the screen. Run() returns only when it is closed.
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
# -1 = HWND_TOPMOST and -2 = HWND_NOTOPMOST. Flags 0x43 = keep the size (1), keep the position (2)
# and show the window (0x40), so only the stacking order changes. [void] drops the return value.
[void][W]::SetWindowPos($bd, [IntPtr](-1), 0, 0, 0, 0, 0x43)
[void][W]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x43)
# Let the screen be redrawn first.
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
# Look at every 6th pixel in each direction: GetPixel is slow, and shares are all we need.
$magenta = 0; $white = 0; $n = 0
for ($py = 0; $py -lt $hgt; $py += 6) { for ($px = 0; $px -lt $w; $px += 6) {
  $c = $bmp.GetPixel($px, $py); $n++
  if ($c.R -gt 230 -and $c.G -lt 30 -and $c.B -gt 230) { $magenta++ }
  elseif ($c.R -gt 240 -and $c.G -gt 240 -and $c.B -gt 240) { $white++ }
} }
$g.Dispose(); $bmp.Dispose()
# In a -f format string, {{ and }} are literal braces and {0:F3} is argument 0 with 3 decimals.
'{{"magenta":{0:F3},"white":{1:F3},"w":{2},"h":{3}}}' -f ($magenta / $n), ($white / $n), $w, $hgt
