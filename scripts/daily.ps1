# The daily run: plans today's script requests from the owner-approved topic queue (inside the daily cap and
# the monthly budget), writes them live with the stored key, makes the storyboards, the map specs, the voice
# (free Windows test voice for now) and then opens the draft cut, which saves the video and sends it to the
# owner's Review page at least one day before its posting slot. Double-click daily.cmd.
# No Higgsfield credits, no ElevenLabs credits, no posting.

$ErrorActionPreference = "Stop"

function Stop-Starter([string]$message) {
  Write-Host $message
  Read-Host "Press Enter to close" | Out-Null
  exit 1
}

$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$nodeDir = Join-Path $env:LOCALAPPDATA "nodejs-v24"
if (-not (Test-Path (Join-Path $nodeDir "node.exe"))) {
  Stop-Starter "Node 24 was not found at $nodeDir. Nothing was run."
}
$env:Path = "$nodeDir;" + $env:Path
$nodeVersion = & node --version
if (-not "$nodeVersion".StartsWith("v24")) {
  Stop-Starter "Expected Node 24 but found $nodeVersion. Nothing was run."
}

. (Join-Path $PSScriptRoot "capy-credential.ps1")
$plain = Get-CapyStoredKey
if ([string]::IsNullOrWhiteSpace($plain)) {
  Stop-Starter "No stored key. Run start-live.cmd once to save it. Nothing was run."
}
$env:CAPY_TEXT_RUN_KEY = $plain
Remove-Variable plain
$env:TEXT_RUN_MODE = "live"
# Phone notices (optional, D-070): the bot token for this window only.
$notifyToken = Get-CapyNotifyToken
if (-not [string]::IsNullOrWhiteSpace($notifyToken)) { $env:CAPY_NOTIFY_TOKEN = $notifyToken }
Remove-Variable notifyToken

$ErrorActionPreference = "Continue"
$failed = $false
try {
  & node --experimental-strip-types (Join-Path $repo "company\src\daily.ts") plan 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  & node --experimental-strip-types (Join-Path $repo "company\src\script-desk.ts") run-pending 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  & node --experimental-strip-types (Join-Path $repo "company\src\video-studio.ts") mock-all 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  & node --experimental-strip-types (Join-Path $repo "company\src\map-planner.ts") plan-all 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  & node --experimental-strip-types (Join-Path $repo "company\src\voice.ts") make-missing windows 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  & node --experimental-strip-types (Join-Path $repo "company\src\analytics.ts") due 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  & node --experimental-strip-types (Join-Path $repo "company\src\report.ts") weekly-if-sunday 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  # Phone notice (only if set up): the daily run finished, or something failed.
  $step = if ($failed) { "daily-failed" } else { "daily-done" }
  & node --experimental-strip-types (Join-Path $repo "company\src\notify.ts") event $step --file (Join-Path $repo "company\data\events.jsonl") 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
} finally {
  Remove-Item Env:CAPY_TEXT_RUN_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:TEXT_RUN_MODE -ErrorAction SilentlyContinue
  Remove-Item Env:CAPY_NOTIFY_TOKEN -ErrorAction SilentlyContinue
  Write-Host "Finished. The key was removed from this window."
}
# The draft video is drawn in its own window (one at a time); it goes to Review by itself when saved.
Write-Host "Opening the draft cut for the newest video..."
Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $PSScriptRoot "make-draft.ps1"))
Read-Host "Press Enter to close" | Out-Null
