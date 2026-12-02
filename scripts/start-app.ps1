# The desktop app. The "AI Agents Company" icon (made by install-app.cmd) runs this hidden: it starts the
# office in the background on the fixed local port 4317 with the stored key and opens it in its own app
# window. Each click restarts the office first, so the window always shows the newest version.
# There is no console window; if something is wrong a message box says so.
# -Page opens a page of the office instead of the front, e.g. "render/ba-test-001?auto=1" (render-maps.cmd).

param([string]$Page = "")

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms

function Stop-Starter([string]$message) {
  [System.Windows.Forms.MessageBox]::Show($message, "AI Agents Company") | Out-Null
  exit 1
}

$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
$port = 4317
$appUrl = "http://127.0.0.1:$port/" + $Page

function Open-AppWindow {
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) { Start-Process $edge "--app=$appUrl" } else { Start-Process $appUrl }
}

# Restart: stop an office already listening on our port (only if it is Node), so new code is picked up.
$listening = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
foreach ($conn in $listening) {
  $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
  if ($proc -and $proc.ProcessName -eq "node") { Stop-Process -Id $proc.Id -Force }
}
Start-Sleep -Milliseconds 500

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
  Stop-Starter "No stored key yet. Run start-live.cmd once to save it, then open the app again."
}
$env:CAPY_TEXT_RUN_KEY = $plain
Remove-Variable plain
$env:TEXT_RUN_MODE = "live"
$env:OFFICE_PORT = "$port"
# Phone notices (optional, D-070): the bot token for this window only.
$notifyToken = Get-CapyNotifyToken
if (-not [string]::IsNullOrWhiteSpace($notifyToken)) { $env:CAPY_NOTIFY_TOKEN = $notifyToken }
Remove-Variable notifyToken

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

$ErrorActionPreference = "Continue"
$opened = $false
try {
  & node --experimental-strip-types (Join-Path $repo "company\src\office-server.ts") --file $log 2>&1 | ForEach-Object {
    if (-not $opened -and "$_" -match "listening http://127\.0\.0\.1:\d+") {
      $opened = $true
      Open-AppWindow
    }
  }
  if (-not $opened) { Stop-Starter "The office could not start. Port $port may be used by another program." }
} finally {
  Remove-Item Env:CAPY_TEXT_RUN_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:TEXT_RUN_MODE -ErrorAction SilentlyContinue
  Remove-Item Env:OFFICE_PORT -ErrorAction SilentlyContinue
  Remove-Item Env:CAPY_NOTIFY_TOKEN -ErrorAction SilentlyContinue
  Remove-Item Env:OFFICE_LAT -ErrorAction SilentlyContinue
  Remove-Item Env:OFFICE_LON -ErrorAction SilentlyContinue
}
