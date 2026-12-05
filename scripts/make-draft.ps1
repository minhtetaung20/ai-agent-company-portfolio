# Puts together the draft videos that are waiting, one after another in one window: the weekly long video
# (English, then Burmese), then its clips, then shorts (or only the one named with -Id). It restarts the office and opens the draft cut page, which draws every frame and saves
# content\battle-atlas\drafts\<id>.mp4. Free; nothing is posted.
# -Quiet (the night run): no message boxes; writes the chosen id (or "none") to company\data\draft-pick.txt.
param([string]$Id = "", [switch]$Quiet)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
$repo = Split-Path -Parent $PSScriptRoot
# Only one draft at a time: several drawing windows at once can freeze the graphics card.
$statusFile = Join-Path $repo "company\data\render-status.json"
$pickFile = Join-Path $repo "company\data\draft-pick.txt"
function Say-Done([string]$message) {
  if ($Quiet) { Set-Content -Path $pickFile -Value "none" } else { [System.Windows.Forms.MessageBox]::Show($message, "AI Agents Company") | Out-Null }
  exit 0
}
if (Test-Path $statusFile) {
  $last = Get-Content $statusFile -Raw | ConvertFrom-Json
  $age = (Get-Date) - [datetime]$last.time
  # a window still drawing a storyboard that was since removed or rebuilt does not block the new one (D-080)
  $boardFile = Join-Path $repo ("content\battle-atlas\studio\" + $last.id + ".json")
  $stale = (-not (Test-Path $boardFile)) -or ((Get-Item $boardFile).LastWriteTime -gt [datetime]$last.time)
  if (($last.state -eq "working" -or $last.state -eq "started") -and $age.TotalMinutes -lt 3 -and -not $stale) {
    Say-Done "A draft video is already being made ($($last.message)). Please wait for it to finish."
  }
}
$then = "my"
if ($Id -eq "") {
  # The office picks the next video (D-074): the weekly long video, then its clips, then shorts.
  $nodeDir = Join-Path $env:LOCALAPPDATA "nodejs-v24"
  if (Test-Path (Join-Path $nodeDir "node.exe")) { $env:Path = "$nodeDir;" + $env:Path }
  $ErrorActionPreference = "Continue"
  $answer = (& node --no-warnings --experimental-strip-types (Join-Path $repo "company\src\draft-queue.ts") next 2>$null | Select-Object -Last 1)
  $ErrorActionPreference = "Stop"
  if (-not $answer -or $answer -eq "none") {
    Say-Done "Every storyboard already has a draft video. Nothing to do."
  }
  $parts = "$answer".Trim().Split(" ")
  $Id = $parts[0]
  if ($parts.Count -gt 1) { $then = $parts[1] }
}
if ($Quiet) { Set-Content -Path $pickFile -Value $Id }
& powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File (Join-Path $PSScriptRoot "start-app.ps1") -Page "draft/$($Id)?auto=1&then=$then"
