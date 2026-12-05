# The status light next to the Windows clock (D-081). Started by start-app.ps1 (the desktop icon and the
# sign-in task); only one copy runs. It reads company\data\activity.json, which the office rewrites every
# 15 seconds:
#   green  = working (drawing a draft, the night run, an upload, a quality check); it blinks while working
#   blue   = ready, waiting for the next job (or for your review)
#   orange = no internet: work that needs it waits and starts again by itself when the internet is back
#   red    = stopped: the office is not running (no heartbeat for 90 seconds)
# Hover for one line of detail; double-click opens the office; right-click for the menu.
# A small pop-up tells you when the company stops, loses or gets back the internet, or finishes a job.

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$created = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\AIAgentsCompanyStatusTray", [ref]$created)
if (-not $created) { exit 0 }

$repo = Split-Path -Parent $PSScriptRoot
$activityFile = Join-Path $repo "company\data\activity.json"

function New-DotIcon([System.Drawing.Color]$color, [bool]$ring) {
  $bmp = New-Object System.Drawing.Bitmap 32, 32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)
  $brush = New-Object System.Drawing.SolidBrush $color
  $g.FillEllipse($brush, 3, 3, 26, 26)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(230, 255, 255, 255)), 2
  if ($ring) { $g.DrawEllipse($pen, 3, 3, 26, 26) }
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}

$icons = @{
  working = New-DotIcon ([System.Drawing.Color]::FromArgb(34, 197, 94)) $true
  working2 = New-DotIcon ([System.Drawing.Color]::FromArgb(21, 128, 61)) $false
  idle = New-DotIcon ([System.Drawing.Color]::FromArgb(59, 130, 246)) $true
  offline = New-DotIcon ([System.Drawing.Color]::FromArgb(245, 158, 11)) $true
  stopped = New-DotIcon ([System.Drawing.Color]::FromArgb(239, 68, 68)) $true
}
$names = @{ working = "Working"; idle = "Ready"; offline = "No internet"; stopped = "Stopped" }

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icons.stopped
$tray.Text = "AI Agents Company: starting"
$tray.Visible = $true

function Open-Office { try { Start-Process "http://127.0.0.1:4317/" } catch { } }
function Start-Office {
  Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", "`"" + (Join-Path $PSScriptRoot "start-app.ps1") + "`"", "-Background")
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$itemState = $menu.Items.Add("Status: starting")
$itemState.Enabled = $false
$itemDetails = $menu.Items.Add("Details...")
$itemOpen = $menu.Items.Add("Open the office")
$itemStart = $menu.Items.Add("Start the office again")
$menu.Items.Add("-") | Out-Null
$itemQuit = $menu.Items.Add("Hide this light")
$tray.ContextMenuStrip = $menu
$tray.add_DoubleClick({ Open-Office })
$itemOpen.add_Click({ Open-Office })
$itemStart.add_Click({ Start-Office; $tray.ShowBalloonTip(4000, "AI Agents Company", "Starting the office...", [System.Windows.Forms.ToolTipIcon]::Info) })
$itemQuit.add_Click({ $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() })

$script:lastState = ""
$script:details = "No news yet."
$script:blink = $false

$itemDetails.add_Click({ [System.Windows.Forms.MessageBox]::Show($script:details, "AI Agents Company") | Out-Null })

function Read-Activity {
  if (-not (Test-Path $activityFile)) { return $null }
  try {
    $raw = [System.IO.File]::ReadAllText($activityFile, [System.Text.Encoding]::UTF8)
    return ($raw | ConvertFrom-Json)
  } catch { return $null }
}

function Update-Light {
  $a = Read-Activity
  $state = "stopped"
  $short = "Stopped: the office is not running"
  if ($null -ne $a) {
    $age = ((Get-Date).ToUniversalTime() - ([DateTime]::Parse($a.time)).ToUniversalTime()).TotalSeconds
    if ($age -lt 90) { $state = [string]$a.state; $short = [string]$a.short }
  }
  if (-not $icons.ContainsKey($state)) { $state = "idle" }
  if ($state -eq "working") {
    $script:blink = -not $script:blink
    $tray.Icon = $(if ($script:blink) { $icons.working } else { $icons.working2 })
  } else {
    $tray.Icon = $icons[$state]
  }
  $tip = "AI Agents: " + $short
  if ($tip.Length -gt 63) { $tip = $tip.Substring(0, 60) + "..." }
  $tray.Text = $tip
  $itemState.Text = "Status: " + $names[$state]
  $itemStart.Visible = ($state -eq "stopped")
  $lines = @($names[$state] + " - " + $short)
  if ($null -ne $a -and $state -ne "stopped") {
    foreach ($d in @($a.doing)) { if ($d) { $lines += [string]$d } }
    $lines += ("Videos waiting for your review: " + $a.waitingReviews)
  }
  if ($state -eq "stopped") { $lines += "Use 'Start the office again' in this menu, or the desktop icon." }
  $script:details = ($lines -join "`r`n")
  if ($script:lastState -ne "" -and $script:lastState -ne $state) {
    $msg = $null
    if ($state -eq "stopped") { $msg = "The office stopped. Right-click this light to start it again." }
    elseif ($state -eq "offline") { $msg = "No internet. Uploads and messages wait; offline work goes on." }
    elseif ($script:lastState -eq "offline") { $msg = "Internet is back. Waiting work starts again now." }
    elseif ($script:lastState -eq "stopped") { $msg = "The office is running." }
    elseif ($script:lastState -eq "working" -and $state -eq "idle") { $msg = "Finished. Ready for the next job." }
    elseif ($state -eq "working") { $msg = $short }
    if ($msg) { $tray.ShowBalloonTip(5000, "AI Agents Company", $msg, [System.Windows.Forms.ToolTipIcon]::Info) }
  }
  $script:lastState = $state
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({ try { Update-Light } catch { } })
$timer.Start()
try { Update-Light } catch { }
[System.Windows.Forms.Application]::Run()
$timer.Stop()
$tray.Dispose()
$mutex.ReleaseMutex()
