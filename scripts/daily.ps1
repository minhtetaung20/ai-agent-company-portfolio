# The daily run: plans today's script requests from the owner-approved topic queue (inside the daily cap and
# the monthly budget), writes them live with the stored key, makes the storyboards, the map specs, the voice
# (free Windows test voice for now) and then opens the draft cut, which saves the video and sends it to the
# owner's Review page at least one day before its posting slot. Double-click tools\daily.cmd.
# No Higgsfield credits, no ElevenLabs credits, no posting.
#
# -Unattended (the scheduled run, D-071): no questions, no pauses; runs at most once a day, at the first check
# after 08:00 (-FromHour) that finds the internet (phone hotspot); keeps the laptop awake while it works and until the draft video
# is saved; writes company\data\daily-runs\<day>.log; tells the owner's phone how it went (if set up).
param([switch]$Unattended, [int]$FromHour = 8)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
$runs = Join-Path $repo "company\data\daily-runs"
New-Item -ItemType Directory -Force $runs | Out-Null
$day = (Get-Date).ToString("yyyy-MM-dd")
$doneMark = Join-Path $runs "$day.done"

# What the night run is doing now, for the status light, the office badge and the phone (D-081).
$busyDir = Join-Path $repo "company\data\busy"
function Set-Busy([string]$label) {
  try { New-Item -ItemType Directory -Force $busyDir | Out-Null; Set-Content -Path (Join-Path $busyDir "daily.txt") -Value $label -Encoding UTF8 } catch { }
}
function Clear-Busy { Remove-Item (Join-Path $busyDir "daily.txt") -ErrorAction SilentlyContinue }

function Send-Notice([string]$what) {
  # Phone notice (only if set up). Never fails the run.
  try {
    & node --experimental-strip-types (Join-Path $repo "company\src\notify.ts") event $what --file (Join-Path $repo "company\data\events.jsonl") 2>&1 | ForEach-Object {
      if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
    }
  } catch { }
}

function Stop-Starter([string]$message) {
  Write-Host $message
  if ($Unattended) {
    Send-Notice "daily-failed"
    try { Stop-Transcript | Out-Null } catch { }
    exit 1
  }
  Read-Host "Press Enter to close" | Out-Null
  exit 1
}

if ($Unattended) {
  if (Test-Path $doneMark) { exit 0 } # already ran today (a missed run that caught up, or a second trigger)
  if ((Get-Date).Hour -lt $FromHour) { exit 0 } # before the daily window (for example a morning sign-in)
  # Quick internet check first, so a check while the phone is away ends at once (no log, no notice).
  $quick = $false
  try { $quick = (Test-NetConnection -ComputerName "api.anthropic.com" -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue) } catch { }
  if (-not $quick) {
    # No internet (D-081): do the work that needs none. A draft video that is ready to be drawn is drawn now
    # (make-draft does nothing if none is waiting or one is already drawing). Writing scripts waits for the
    # internet; the next check (every 30 minutes, and as soon as Windows connects to a network) runs it.
    Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $PSScriptRoot "make-draft.ps1"), "-Quiet")
    exit 0
  }
  Start-Transcript -Path (Join-Path $runs "$day.log") -Append | Out-Null
  # Keep the laptop awake (not the screen) while this window works; normal sleep returns when it closes.
  Add-Type -Namespace Win32 -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
  [Win32.Power]::SetThreadExecutionState([uint32]"0x80000000" -bor [uint32]"0x00000001") | Out-Null
  Write-Host ("Night run started " + (Get-Date).ToString("yyyy-MM-dd HH:mm"))
  # The internet was there a moment ago; allow up to 3 minutes for a hotspot that drops briefly.
  $online = $false
  for ($i = 0; $i -lt 3 -and -not $online; $i++) {
    try { $online = (Test-NetConnection -ComputerName "api.anthropic.com" -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue) } catch { $online = $false }
    if (-not $online) { Start-Sleep -Seconds 60 }
  }
  if (-not $online) {
    Write-Host "The internet dropped. Nothing was run; the next check (in 30 minutes) tries again."
    try { Stop-Transcript | Out-Null } catch { }
    exit 1
  }
}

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
  Stop-Starter "No stored key. Run tools\start-live.cmd once to save it. Nothing was run."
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
  Set-Busy "Planning today's videos"
  & node --experimental-strip-types (Join-Path $repo "company\src\daily.ts") plan 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  Set-Busy "Writing scripts"
  & node --experimental-strip-types (Join-Path $repo "company\src\script-desk.ts") run-pending 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  Set-Busy "Making storyboards"
  & node --experimental-strip-types (Join-Path $repo "company\src\video-studio.ts") mock-all 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  Set-Busy "Planning maps"
  & node --experimental-strip-types (Join-Path $repo "company\src\map-planner.ts") plan-all 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  Set-Busy "Making voices"
  & node --experimental-strip-types (Join-Path $repo "company\src\voice.ts") make-missing windows 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  Set-Busy "Checking analytics, policy news and reports"
  & node --experimental-strip-types (Join-Path $repo "company\src\analytics.ts") due 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
  # Policy watch (D-075): new rule and monetization headlines to the phone. A failure here does not fail the run.
  & node --experimental-strip-types (Join-Path $repo "company\src\policy-watch.ts") check 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  & node --experimental-strip-types (Join-Path $repo "company\src\report.ts") weekly-if-sunday 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  if ($LASTEXITCODE -ne 0) { $failed = $true }
} finally {
  Clear-Busy
  Remove-Item Env:CAPY_TEXT_RUN_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:TEXT_RUN_MODE -ErrorAction SilentlyContinue
  Write-Host "Finished. The key was removed from this window."
}
# The draft video is drawn in its own window (one at a time); it goes to Review by itself when saved.
Write-Host "Opening the draft cut for the newest video..."
$started = Get-Date
$pickFile = Join-Path $repo "company\data\draft-pick.txt"
Remove-Item $pickFile -ErrorAction SilentlyContinue
$draftArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $PSScriptRoot "make-draft.ps1"))
if ($Unattended) { $draftArgs += "-Quiet" }
Start-Process powershell.exe -WindowStyle Hidden -ArgumentList $draftArgs

if ($Unattended) {
  # Wait (awake) until every waiting draft is saved (the weekly long video in English and Burmese and its
  # clips can take over an hour), a draft fails, or 150 minutes pass.
  $pick = $null
  for ($i = 0; $i -lt 60 -and $null -eq $pick; $i++) {
    if (Test-Path $pickFile) { $pick = (Get-Content $pickFile -Raw).Trim() } else { Start-Sleep -Seconds 2 }
  }
  if ($pick -and $pick -ne "none") {
    $statusFile = Join-Path $repo "company\data\render-status.json"
    $deadline = $started.AddMinutes(150)
    $result = "waiting"
    while ($result -eq "waiting" -and (Get-Date) -lt $deadline) {
      Start-Sleep -Seconds 30
      $left = (& node --no-warnings --experimental-strip-types (Join-Path $repo "company\src\draft-queue.ts") count 2>$null | Select-Object -Last 1)
      if ("$left".Trim() -eq "0") { $result = "saved" }
      elseif (Test-Path $statusFile) {
        try {
          $st = Get-Content $statusFile -Raw | ConvertFrom-Json
          if ($st.state -eq "failed" -and [datetime]$st.time -gt $started) { $result = "failed" }
        } catch { }
      }
    }
    Write-Host ("Drafts from " + $pick + ": " + $result)
    if ($result -ne "saved") { $failed = $true }
  } else {
    Write-Host "No storyboard needed a draft video today."
  }
  if ($failed) { Send-Notice "daily-failed" } else { Send-Notice "daily-done" }
  Remove-Item Env:CAPY_NOTIFY_TOKEN -ErrorAction SilentlyContinue
  Set-Content -Path $doneMark -Value ("finished " + (Get-Date).ToString("yyyy-MM-dd HH:mm") + $(if ($failed) { " with problems" } else { "" }))
  Write-Host ("Night run finished " + (Get-Date).ToString("yyyy-MM-dd HH:mm"))
  try { Stop-Transcript | Out-Null } catch { }
  exit 0
}

if ($failed) { Send-Notice "daily-failed" } else { Send-Notice "daily-done" }
Remove-Item Env:CAPY_NOTIFY_TOKEN -ErrorAction SilentlyContinue
Read-Host "Press Enter to close" | Out-Null
