# Puts together the draft video of the newest Battle Atlas storyboard that has no draft yet (or the one
# named with -Id). It restarts the office and opens the draft cut page, which draws every frame and saves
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
  if (($last.state -eq "working" -or $last.state -eq "started") -and $age.TotalMinutes -lt 3) {
    Say-Done "A draft video is already being made ($($last.message)). Please wait for it to finish."
  }
}
$boards = Join-Path $repo "content\battle-atlas\studio"
$drafts = Join-Path $repo "content\battle-atlas\drafts"
if ($Id -eq "") {
  $next = Get-ChildItem $boards -Filter *.json -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending |
    Where-Object {
      $draft = Join-Path $drafts ($_.BaseName + ".mp4")
      $timeline = Join-Path $repo ("content\battle-atlas\voice\" + $_.BaseName + "\timeline.json")
      (-not (Test-Path $draft)) -or ((Test-Path $timeline) -and ((Get-Item $timeline).LastWriteTime -gt (Get-Item $draft).LastWriteTime))
    } | Select-Object -First 1
  if (-not $next) {
    Say-Done "Every storyboard already has a draft video. Nothing to do."
  }
  $Id = $next.BaseName
}
if ($Quiet) { Set-Content -Path $pickFile -Value $Id }
& powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File (Join-Path $PSScriptRoot "start-app.ps1") -Page "draft/$($Id)?auto=1&then=my"
