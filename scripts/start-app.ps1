# The desktop app. The "AI Agents Company" icon (made by setup\install-app.cmd) runs this hidden: it starts the
# office in the background on the fixed local port 4317 with the stored key and opens it in its own app
# window. Each click restarts the office first, so the window always shows the newest version.
# There is no console window; if something is wrong a message box says so.
# -Page opens a page of the office instead of the front, e.g. "render/ba-test-001?auto=1" (tools\render-maps.cmd).
# -Background (D-077, the "AI Agents Company - office" task at Windows sign-in): starts the office with no
# window and does nothing if an office is already running, so the phone bot answers whenever the laptop is on.
# In both modes the office is watched: if it stops by itself it is started again (at most 5 times an hour).
# If the icon restarts it, the older watcher sees the new office and steps aside. Log: company\data\office-runs.log

param([string]$Page = "", [switch]$Background)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms

$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
$port = 4317
$appUrl = "http://127.0.0.1:$port/" + $Page
$runLog = Join-Path $repo "company\data\office-runs.log"

function Write-RunLog([string]$message) {
  try { Add-Content -Path $runLog -Value ((Get-Date).ToString("yyyy-MM-dd HH:mm:ss") + " " + $message) -Encoding UTF8 } catch { }
}

function Stop-Starter([string]$message) {
  Write-RunLog $message
  if (-not $Background) { [System.Windows.Forms.MessageBox]::Show($message, "AI Agents Company") | Out-Null }
  exit 1
}

function Get-OfficeNode {
  $listening = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
  foreach ($conn in $listening) {
    $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
    if ($proc -and $proc.ProcessName -eq "node") { return $proc }
  }
  return $null
}

function Open-AppWindow {
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $edge) { Start-Process $appUrl; return }
  if ($Page -match '^(draft|render)/') {
    # Drawing a video (D-080): its own Edge profile, so these switches take effect even while Edge is open,
    # and Windows does not slow the drawing down when the window is behind others, minimized or the screen
    # is off (a hidden window drew a 10-minute video at about 1% every 10 minutes).
    $profileDir = Join-Path $env:LOCALAPPDATA "AIAgentsCompany\edge-draw"
    New-Item -ItemType Directory -Force $profileDir | Out-Null
    Start-Process $edge @("--app=$appUrl", "--user-data-dir=`"$profileDir`"", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--no-first-run")
  } else {
    Start-Process $edge "--app=$appUrl"
  }
}

if ($Background) {
  # Sign-in start: an office that is already running is left alone.
  if (Get-OfficeNode) { exit 0 }
}

$nodeDir = Join-Path $env:LOCALAPPDATA "nodejs-v24"
if (-not (Test-Path (Join-Path $nodeDir "node.exe"))) {
  Stop-Starter "Node 24 was not found at $nodeDir. The office was not started."
}
$env:Path = "$nodeDir;" + $env:Path

$log = Join-Path $repo "company\data\events.jsonl"
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
if (-not (Test-Path $log)) { New-Item -ItemType File $log | Out-Null }

. (Join-Path $PSScriptRoot "capy-credential.ps1")
$plain = Get-CapyStoredKey
if ([string]::IsNullOrWhiteSpace($plain)) {
  Stop-Starter "No stored key yet. Run tools\start-live.cmd once to save it, then open the app again."
}
$env:CAPY_TEXT_RUN_KEY = $plain
Remove-Variable plain
$env:TEXT_RUN_MODE = "live"
$env:OFFICE_PORT = "$port"
# Phone notices (optional, D-070): the bot token for this window only.
$notifyToken = Get-CapyNotifyToken
if (-not [string]::IsNullOrWhiteSpace($notifyToken)) { $env:CAPY_NOTIFY_TOKEN = $notifyToken }
Remove-Variable notifyToken
# Auto-upload (optional, D-080, D-081): YouTube (English and Myanmar channels), the two Facebook Pages and the
# two TikTok accounts, for this window only.
$uploadSecrets = @(
  @("youtube-client", "CAPY_YT_CLIENT"), @("youtube-refresh", "CAPY_YT_REFRESH"), @("youtube-refresh-my", "CAPY_YT_REFRESH_MY"),
  @("facebook-page-token", "CAPY_FB_PAGE_TOKEN"), @("facebook-page-token-aiatlas", "CAPY_FB_PAGE_TOKEN_AIATLAS"),
  @("tiktok-client", "CAPY_TT_CLIENT"), @("tiktok-refresh-battle-atlas", "CAPY_TT_REFRESH_BA"), @("tiktok-refresh-ai-atlas", "CAPY_TT_REFRESH_AIA"),
  @("elevenlabs-key", "CAPY_ELEVEN_KEY"), @("github-stats-token", "CAPY_GH_STATS_TOKEN"), @("windsor-api-key", "CAPY_WINDSOR_KEY"))
foreach ($pair in $uploadSecrets) {
  $secret = Get-CapySecret $pair[0]
  if (-not [string]::IsNullOrWhiteSpace($secret)) { Set-Item -Path ("Env:" + $pair[1]) -Value $secret }
}
Remove-Variable secret -ErrorAction SilentlyContinue

# The laptop's own location, for the live weather in the city view. Windows asks for it only if location is
# turned on for apps; it is rounded to about 1 km and never leaves the laptop except to the weather service.
try {
  Add-Type -AssemblyName System.Device
  $watcher = New-Object System.Device.Location.GeoCoordinateWatcher
  $watcher.Start()
  $deadline = (Get-Date).AddSeconds(8)
  while ($watcher.Position.Location.IsUnknown -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
  if (-not $watcher.Position.Location.IsUnknown) {
    $env:OFFICE_LAT = [string][math]::Round($watcher.Position.Location.Latitude, 2)
    $env:OFFICE_LON = [string][math]::Round($watcher.Position.Location.Longitude, 2)
  }
  $watcher.Stop()
} catch {
  # No location: the office uses data\weather-settings.json if present, otherwise the season.
}

# The icon: stop an office already listening on our port (only if it is Node), so new code is picked up.
# Done just before the start, so the older watcher finds the new office when it looks (15 s later).
if (-not $Background) {
  $old = Get-OfficeNode
  # A video is being drawn right now (D-081 fix): leave the office running and only open the window, so the
  # drawing is not disturbed. The new code is picked up at the next start.
  $statusFile = Join-Path $repo "company\data\render-status.json"
  if ($old -and (Test-Path $statusFile) -and $Page -notmatch '^(draft|render)/') {
    try {
      $last = Get-Content $statusFile -Raw | ConvertFrom-Json
      if (($last.state -eq "working" -or $last.state -eq "started") -and ((Get-Date) - [datetime]$last.time).TotalMinutes -lt 3) {
        Write-RunLog "a draft is being drawn; the office was left running and only the window was opened"
        Open-AppWindow
        exit 0
      }
    } catch { }
  }
  if ($old) { Stop-Process -Id $old.Id -Force; Start-Sleep -Milliseconds 500 }
}

# The status light next to the Windows clock (D-081): green working, blue ready, orange offline, red stopped.
try {
  $tray = Join-Path $PSScriptRoot "status-tray.ps1"
  if (Test-Path $tray) { Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden", "-File", "`"$tray`"") }
} catch { Write-RunLog "status light did not start" }

$ErrorActionPreference = "Continue"
$first = $true
$restarts = @()
try {
  while ($true) {
    $opened = $false
    & node --experimental-strip-types (Join-Path $repo "company\src\office-server.ts") --file $log 2>&1 | ForEach-Object {
      if (-not $opened -and "$_" -match "listening http://127\.0\.0\.1:\d+") {
        $opened = $true
        if ($first) {
          Write-RunLog ("office started" + $(if ($Background) { " (at sign-in)" } else { "" }))
          if (-not $Background) { Open-AppWindow }
        }
      }
    }
    $code = $LASTEXITCODE
    if ($first -and -not $opened) { Stop-Starter "The office could not start. Port $port may be used by another program." }
    $first = $false
    Write-RunLog "office stopped (exit $code)"
    Start-Sleep -Seconds 15
    if (Get-OfficeNode) { Write-RunLog "a newer office is running; this watcher stops"; break }
    $restarts = @($restarts | Where-Object { $_ -gt (Get-Date).AddHours(-1) })
    if ($restarts.Count -ge 5) { Write-RunLog "stopped restarting: 5 restarts in one hour"; break }
    $restarts += Get-Date
    Write-RunLog "restarting the office"
  }
} finally {
  Remove-Item Env:CAPY_TEXT_RUN_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:TEXT_RUN_MODE -ErrorAction SilentlyContinue
  Remove-Item Env:OFFICE_PORT -ErrorAction SilentlyContinue
  Remove-Item Env:CAPY_NOTIFY_TOKEN -ErrorAction SilentlyContinue
  foreach ($pair in $uploadSecrets) { Remove-Item ("Env:" + $pair[1]) -ErrorAction SilentlyContinue }
  Remove-Item Env:OFFICE_LAT -ErrorAction SilentlyContinue
  Remove-Item Env:OFFICE_LON -ErrorAction SilentlyContinue
}
