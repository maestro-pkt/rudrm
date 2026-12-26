<#
.SYNOPSIS
  Inspects a built RUDRM MSI's tables without installing anything.
.DESCRIPTION
  Opens the MSI database read-only (WindowsInstaller COM, mode 0) and checks
  the invariants install-time behavior depends on: the feature tree
  TierD > Office > TierE, which feature owns each component/registry key,
  both registry views for each Office bitness, the public properties, the
  launch conditions, the setup dialog and the rudrm-setup.ps1 custom
  actions. This catches a broken .wxs edit at build time instead of on a
  customer's machine; it proves nothing about actually installing (the VM
  test plan does that).

  Called by: the CI workflow when started by hand, after build-msi.ps1, and people.
.PARAMETER Msi
  Path to the .msi. Default: the newest out\rudrm-*.msi beside this script.
.EXAMPLE
  .\deploy\msi\check-msi.ps1
  .\deploy\msi\check-msi.ps1 -Msi out\rudrm-1.0.1.msi
.NOTES
  Prints PASS or FAIL for every check, and exits with 1 if any failed. Read-only, no
  elevation needed.
#>
param([string]$Msi)
$ErrorActionPreference = "Stop"
if (-not $Msi) { $Msi = (Get-ChildItem (Join-Path $PSScriptRoot "out\rudrm-*.msi") | Sort-Object LastWriteTime | Select-Object -Last 1).FullName }
# Windows Installer's own scripting interface. An MSI is a small database that it can query with
# SQL.
$installer = New-Object -ComObject WindowsInstaller.Installer
$db = $installer.GetType().InvokeMember("OpenDatabase", "InvokeMethod", $null, $installer, @($Msi, 0))

<#
.SYNOPSIS
  Runs one SQL query against the MSI's tables.
.DESCRIPTION
  InvokeMember, which calls a method by its name, is used throughout: the WindowsInstaller COM API
  has no typed PowerShell surface.
.PARAMETER sql
  The query. Names go between backticks.
.PARAMETER cols
  How many columns the query asks for.
.OUTPUTS
  One string array per record. The comma before a returned array keeps PowerShell from unrolling it.
.NOTES
  Called by: this script, for every table it checks.
#>
function Rows($sql, [int]$cols) {
  # A table the MSI doesn't have (no launch conditions, say) reads as no rows.
  try { $view = $db.GetType().InvokeMember("OpenView", "InvokeMethod", $null, $db, @($sql)) } catch { return ,@() }
  $view.GetType().InvokeMember("Execute", "InvokeMethod", $null, $view, $null) | Out-Null
  $out = @()
  while ($true) {
    $rec = $view.GetType().InvokeMember("Fetch", "InvokeMethod", $null, $view, $null)
    if (-not $rec) { break }
    $row = @()
    for ($i = 1; $i -le $cols; $i++) { $row += [string]$rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @([int]$i)) }
    $out += ,$row
  }
  $view.GetType().InvokeMember("Close", "InvokeMethod", $null, $view, $null) | Out-Null
  ,$out
}
# How many checks failed; the last lines turn it into the exit code.
$failures = 0
<#
.SYNOPSIS
  Prints PASS or FAIL for one check and counts the failures.
.PARAMETER name
  What must be true.
.PARAMETER ok
  Whether it is.
.PARAMETER detail
  What was found instead, shown on a failure.
.NOTES
  Called by: this script, for every check.
#>
function Check($name, $ok, $detail = "") {
  if ($ok) { Write-Host "PASS  $name" } else { Write-Host "FAIL  $name  $detail"; $script:failures++ }
}

# Features: TierD > Office > TierE
$features = @{}
foreach ($r in (Rows 'SELECT `Feature`, `Feature_Parent` FROM `Feature`' 2)) { $features[$r[0]] = $r[1] }
Check "features TierD, Office, TierE exist" ($features.ContainsKey("TierD") -and $features.ContainsKey("Office") -and $features.ContainsKey("TierE")) ($features.Keys -join ",")
Check "TierD is a root feature" ($features["TierD"] -eq "")
Check "Office is under TierD" ($features["Office"] -eq "TierD")
Check "TierE is under Office" ($features["TierE"] -eq "Office")

# Which feature owns which component
$owner = @{}
foreach ($r in (Rows 'SELECT `Feature_`, `Component_` FROM `FeatureComponents`' 2)) { $owner[$r[1]] = $r[0] }
$regs = Rows 'SELECT `Root`, `Key`, `Name`, `Value`, `Component_` FROM `Registry`' 5
<#
.SYNOPSIS
  The feature or features that write a registry key, separated by commas.
.PARAMETER keyLike
  The key, where * matches anything.
.PARAMETER name
  Only this value of the key. Without it, any value.
.NOTES
  Called by: the checks below.
#>
function RegOwner($keyLike, $name = $null) {
  ($regs | Where-Object { $_[1] -like $keyLike -and ($null -eq $name -or $_[2] -eq $name) } | ForEach-Object { $owner[$_[4]] } | Select-Object -Unique) -join ","
}
Check "rudrm:// protocol is a TierE component" ((RegOwner "SOFTWARE\Classes\rudrm*") -eq "TierE") (RegOwner "SOFTWARE\Classes\rudrm*")
Check "native-messaging host registration is TierE" ((RegOwner "SOFTWARE\Google\Chrome\NativeMessagingHosts\*") -eq "TierE")
Check "Word add-in registration is Office" ((RegOwner "SOFTWARE\Microsoft\Office\Word\Addins\*") -eq "Office")
# 32-bit Office reads WOW6432Node, 64-bit Office the 64-bit view: both components must write the key.
$wordViews = @($regs | Where-Object { $_[1] -eq "SOFTWARE\Microsoft\Office\Word\Addins\Rudrm.WordAddIn" } | ForEach-Object { $_[4] } | Select-Object -Unique)
Check "Word add-in registered in both registry views" ($wordViews.Count -eq 2) ($wordViews -join ",")
$pptViews = @($regs | Where-Object { $_[1] -eq "SOFTWARE\Microsoft\Office\PowerPoint\Addins\Rudrm.PowerPointAddIn" } | ForEach-Object { $_[4] } | Select-Object -Unique)
Check "PowerPoint add-in registered in both registry views" ($pptViews.Count -eq 2) ($pptViews -join ",")
$olViews = @($regs | Where-Object { $_[1] -eq "SOFTWARE\Microsoft\Office\Outlook\Addins\Rudrm.OutlookAddIn" } | ForEach-Object { $_[4] } | Select-Object -Unique)
Check "Outlook add-in registered in both registry views" ($olViews.Count -eq 2) ($olViews -join ",")
Check "Server setting is TierD" ((RegOwner "SOFTWARE\RUDRM\Agent" "Server") -eq "TierD")
Check "device service files are Office" ((RegOwner "SOFTWARE\RUDRM\Agent" "InstallDir") -eq "Office")
$protocol = @($regs | Where-Object { $_[1] -like "SOFTWARE\Classes\rudrm\shell\open\command" } | ForEach-Object { $_[3] })
Check "protocol command opens a link with the agent" ($protocol.Count -eq 1 -and $protocol[0] -match 'rudrm-agent\.exe" open-link "%1"')

# Properties
$props = @{}
foreach ($r in (Rows 'SELECT `Property`, `Value` FROM `Property`' 2)) { $props[$r[0]] = $r[1] }
$searchRows = Rows 'SELECT `Property` FROM `AppSearch`' 1
$searched = @($searchRows | ForEach-Object { $_[0] })
foreach ($p in "EXISTING_MACHINECERTISSUER", "EXISTING_DEVICEID", "EXISTING_DEVICEKEY", "EXISTING_TRUSTED") {
  Check "upgrade carries over via $p" ($searched -contains $p) ($searched -join ",")
}
Check "WRITEBROWSERPOLICY defaults to 1" ($props["WRITEBROWSERPOLICY"] -eq "1")
$secure = ($props["SecureCustomProperties"] -split ";")
foreach ($p in "SERVER", "CABUNDLE", "TRUSTCA", "MACHINECERTISSUER", "DEVICEID", "DEVICEKEY") {
  Check "property $p exists (secure)" ($secure -contains $p -or $props.ContainsKey($p)) ($secure -join ",")
}

# Conditions that stop a wrong install
$launchRows = Rows 'SELECT `Condition`, `Description` FROM `LaunchCondition`' 2
$launch = ($launchRows | ForEach-Object { $_[0] }) -join " | "
Check "no launch condition stops the setup UI before the setup page" ($launch -notmatch 'SERVER') $launch
# Actions whose names start with Need stop the install with a message (see Rudrm.wxs).
$seqAll = Rows 'SELECT `Action`, `Condition` FROM `InstallExecuteSequence`' 2
$needServer = @($seqAll | Where-Object { $_[0] -eq "NeedServer" } | ForEach-Object { $_[1] })
Check "a silent install needs an https:// SERVER (execute sequence only)" ($needServer.Count -eq 1 -and $needServer[0] -match 'https://' -and $needServer[0] -match 'NOT Installed') ($needServer -join "")
$uiRows = Rows 'SELECT `Action`, `Condition` FROM `InstallUISequence`' 2
$uiNeeds = @($uiRows | Where-Object { $_[0] -like 'Need*' } | ForEach-Object { $_[0] })
Check "no Need* error runs in the UI sequence (the setup page enforces them)" ($uiNeeds.Count -eq 0) ($uiNeeds -join ",")
$seqRows = Rows 'SELECT `Action`, `Condition` FROM `InstallExecuteSequence`' 2
$errors = @($seqRows | Where-Object { $_[0] -like 'Need*' })
Check "a reinstall with no recorded CA bundle is refused" (@($errors | Where-Object { $_[0] -eq "NeedCaBundleOnReinstall" }).Count -eq 1)
Check "CA bundle is required for Office and TierE" (@($errors | Where-Object { $_[0] -eq "NeedCaBundle" -and $_[1] -match 'CABUNDLE' } | ForEach-Object { $_[0] }).Count -eq 1)
Check "WebView2 is required for TierE" (@($errors | Where-Object { $_[0] -eq "NeedWebView2" } | ForEach-Object { $_[0] }).Count -eq 1)

# The setup page: server address, CA file, trust box, between the feature tree and Install
$dialogRows = Rows 'SELECT `Dialog` FROM `Dialog`' 1
$dialogs = ($dialogRows | ForEach-Object { $_[0] })
Check "ServerDlg exists" ($dialogs -contains "ServerDlg") ($dialogs -join ",")
$controlRows = Rows 'SELECT `Dialog_`, `Control`, `Type`, `Property` FROM `Control`' 4
$serverControls = @($controlRows | Where-Object { $_[0] -eq "ServerDlg" })
Check "an edit box on ServerDlg is bound to SERVER" (@($serverControls | Where-Object { $_[3] -eq "SERVER" -and $_[2] -eq "Edit" } | ForEach-Object { $_[1] }).Count -eq 1)
Check "an edit box on ServerDlg is bound to CABUNDLE" (@($serverControls | Where-Object { $_[3] -eq "CABUNDLE" } | ForEach-Object { $_[1] }).Count -eq 1)
Check "a check box on ServerDlg is bound to TRUSTCA" (@($serverControls | Where-Object { $_[3] -eq "TRUSTCA" -and $_[2] -eq "CheckBox" } | ForEach-Object { $_[1] }).Count -eq 1)
$warnText = ((Rows "SELECT `Text` FROM `Control` WHERE `Dialog_`='ServerDlg' AND `Control`='TrustWarn'" 1) | ForEach-Object { $_[0] }) -join " "
Check "the trust box warns that an untrusted CA means browser certificate errors" ($warnText -match "isn't private") $warnText
$tpmWarnControls = @($controlRows | Where-Object { $_[0] -eq "ServerDlg" -and $_[1] -eq "TpmWarn" })
Check "the setup page says that a PC without a TPM needs approval" ($tpmWarnControls.Count -eq 1)
$licText = ((Rows "SELECT `Text` FROM `Control` WHERE `Dialog_`='LicenseAgreementDlg' AND `Control`='LicenseText'" 1) | ForEach-Object { $_[0] }) -join " "
Check "the license page shows the Apache license, not WiXUI placeholder text" ($licText -match 'Apache License' -and $licText -notmatch 'Lorem') $licText.Substring(0, [Math]::Min(60, $licText.Length))
Check "a check box on ServerDlg is bound to WRITEBROWSERPOLICY" (@($serverControls | Where-Object { $_[3] -eq "WRITEBROWSERPOLICY" -and $_[2] -eq "CheckBox" }).Count -eq 1)
Check "an edit box on ServerDlg is bound to MACHINECERTISSUER" (@($serverControls | Where-Object { $_[3] -eq "MACHINECERTISSUER" -and $_[2] -eq "Edit" }).Count -eq 1)
Check "DEVICEID and DEVICEKEY are not on any dialog" (@($controlRows | Where-Object { $_[3] -eq "DEVICEID" -or $_[3] -eq "DEVICEKEY" } | ForEach-Object { $_[1] }).Count -eq 0)
$events = Rows 'SELECT `Dialog_`, `Control_`, `Event`, `Argument`, `Condition` FROM `ControlEvent`' 5
$serverEvents = @($events | Where-Object { $_[0] -eq "ServerDlg" -and $_[1] -eq "Next" })
Check "Next on ServerDlg is blocked unless SERVER starts with https://" (@($serverEvents | Where-Object { $_[2] -eq "NewDialog" -and $_[4] -match 'SERVER' -and $_[4] -match 'https://' } | ForEach-Object { $_[1] }).Count -eq 1 -and @($serverEvents | Where-Object { $_[2] -eq "SpawnDialog" } | ForEach-Object { $_[1] }).Count -ge 1)
$custEvents = @($events | Where-Object { $_[0] -eq "CustomizeDlg" -and $_[1] -eq "Next" -and $_[3] -eq "ServerDlg" } | ForEach-Object { $_[4] })
Check "ServerDlg is shown on install, not on Modify" ($custEvents.Count -ge 1 -and $custEvents[0] -match 'NOT Installed') ($custEvents -join "")
Check "the feature tree leads to ServerDlg, which leads to VerifyReadyDlg" (@($events | Where-Object { $_[0] -eq "CustomizeDlg" -and $_[1] -eq "Next" -and $_[3] -eq "ServerDlg" } | ForEach-Object { $_[1] }).Count -ge 1 -and @($serverEvents | Where-Object { $_[3] -eq "VerifyReadyDlg" } | ForEach-Object { $_[1] }).Count -ge 1)
Check "Next on ServerDlg blocks a bad server and a missing CA bundle, then goes to VerifyReadyDlg" (@($serverEvents | Where-Object { $_[2] -eq "NewDialog" -and $_[4] -match 'SERVER' -and $_[4] -match 'https://' } | ForEach-Object { $_[1] }).Count -eq 1 -and @($serverEvents | Where-Object { $_[2] -eq "SpawnDialog" } | ForEach-Object { $_[1] }).Count -ge 1 -and @($serverEvents | Where-Object { $_[3] -eq "VerifyReadyDlg" -and $_[4] -notmatch 'CABUNDLE_ERROR' }).Count -ge 1)
Check "no managed custom action runs at install time (SFXCA/CLR hosting fails on clean Windows 11)" (@($seqRows | Where-Object { $_[0] -eq "CheckCaBundle" }).Count -eq 0 -and -not ($dialogs -contains "BadCaDlg")) ($seqRows | Where-Object { $_[0] -match 'CaBundle' } | ForEach-Object { $_[0] })
$logProp = $props["MsiLogging"]
Check "MsiLogging is on, so every install writes a verbose log even when nobody passes /l" ($logProp -match 'v') "MsiLogging=$logProp"

# The last page: TPM and enrollment result, after a successful install
Check "SummaryDlg exists" ($dialogs -contains "SummaryDlg") ($dialogs -join ",")
$uiSeq = @{}
foreach ($r in (Rows 'SELECT `Action`, `Sequence` FROM `InstallUISequence`' 2)) { $uiSeq[$r[0]] = [int]$r[1] }
Check "the page is filled in, then shown, after the install" ($uiSeq["ExecuteAction"] -lt $uiSeq["RudrmSummary"] -and $uiSeq["RudrmSummary"] -lt $uiSeq["SummaryDlg"]) "$($uiSeq['ExecuteAction']),$($uiSeq['RudrmSummary']),$($uiSeq['SummaryDlg'])"
$summaryText = ((Rows "SELECT `Text` FROM `Control` WHERE `Dialog_`='SummaryDlg'" 1) | ForEach-Object { $_[0] }) -join " "
Check "SummaryDlg shows the TPM, the enrollment status and the reason" ($summaryText -match '\[RudrmTpm\]' -and $summaryText -match '\[RudrmStatus\]' -and $summaryText -match '\[RudrmDetail\]') $summaryText

# The wizard pictures are the RUDRM ones (art\), byte for byte, not the stock WiX ones.
# They are binary data, so this reads the records itself instead of through Rows.
foreach ($art in "Dialog", "Banner") {
  $view = $db.GetType().InvokeMember("OpenView", "InvokeMethod", $null, $db, @("SELECT ``Data`` FROM ``Binary`` WHERE ``Name``='WixUI_Bmp_$art'"))
  $view.GetType().InvokeMember("Execute", "InvokeMethod", $null, $view, $null) | Out-Null
  $rec = $view.GetType().InvokeMember("Fetch", "InvokeMethod", $null, $view, $null)
  $same = $false
  if ($rec) {
    $size = $rec.GetType().InvokeMember("DataSize", "GetProperty", $null, $rec, @(1))
    # msiReadStreamBytes (1): one byte per character, which is what Latin-1 (28591) decodes to.
    $data = $rec.GetType().InvokeMember("ReadStream", "InvokeMethod", $null, $rec, @(1, $size, 1))
    $want = [Text.Encoding]::GetEncoding(28591).GetString([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot "art\$art.bmp")))
    $same = [string]::Equals($data, $want, [StringComparison]::Ordinal)
  }
  $view.GetType().InvokeMember("Close", "InvokeMethod", $null, $view, $null) | Out-Null
  Check "the $($art.ToLower()) picture is the RUDRM one" $same
}

$arpIcon = ((Rows "SELECT `Value` FROM `Property` WHERE `Property`='ARPPRODUCTICON'" 1) | ForEach-Object { $_[0] }) -join ""
$icons = @((Rows 'SELECT `Name` FROM `Icon`' 1) | ForEach-Object { $_[0] })
Check "Installed apps shows the RUDRM icon" ($arpIcon -eq "rudrm.ico" -and $icons -contains $arpIcon) $arpIcon

# The setup script and its actions
$actionRows = Rows 'SELECT `Action` FROM `CustomAction`' 1
$actions = ($actionRows | ForEach-Object { $_[0] }) -join ","
Check "a rollback action undoes configure, and a policy-only cleanup exists" ($actions -match "RudrmRollback" -and $actions -match "RudrmDropPolicy") $actions
Check "configure and unconfigure actions exist" ($actions -match "RudrmConfigure" -and $actions -match "RudrmUnconfigure") $actions
$configureTarget = ((Rows "SELECT `Target` FROM `CustomAction` WHERE `Action`='RudrmConfigure'" 1) | ForEach-Object { $_[0] }) -join " "
Check "configure receives the Office flag (for the no-TPM note)" ($configureTarget -match '-Office') $configureTarget
$fileRows = Rows 'SELECT `FileName` FROM `File`' 1
$files = ($fileRows | ForEach-Object { $_[0] }) -join ","
$seq = Rows 'SELECT `Action`, `Condition` FROM `InstallExecuteSequence`' 2
$configure = @($seq | Where-Object { $_[0] -eq "RudrmConfigure" } | ForEach-Object { $_[1] })
Check "RudrmConfigure runs on install and upgrade, not on repair or modify" ($configure.Count -eq 1 -and $configure[0] -match 'NOT Installed') ($configure -join "")
Check "setup script is installed" ($files -match "rudrm-setup\.ps1")
Check "LICENSE and NOTICE ship in the MSI" ($files -match "LICENSE" -and $files -match "NOTICE") $files
Check "the license files are TierD components" ($owner["LicenseFiles"] -eq "TierD") $owner["LicenseFiles"]
if ($files -match "ca-bundle\.pem") {
  $caSet = ((Rows "SELECT `Target` FROM `CustomAction` WHERE `Action`='SetBundledCaBundle'" 1) | ForEach-Object { $_[0] }) -join " "
  Check "a bundled CA ships in the MSI and CABUNDLE defaults to it" ($caSet -match 'CommonAppDataFolder') $caSet
  Check "the bundled CA file is a TierD component" ($owner["BundledCaFile"] -eq "TierD") $owner["BundledCaFile"]
}

if ($failures) { Write-Host "$failures check(s) failed"; exit 1 }
Write-Host "all checks passed"
