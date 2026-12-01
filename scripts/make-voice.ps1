# Makes the voice for the newest Battle Atlas storyboard that has none yet (or the one named with -Id), with
# the free voice built into Windows (a test voice, not the channel voice), then puts the draft video
# together again with that voice. Free: no credits; nothing is posted.
param([string]$Id = "")

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
$repo = Split-Path -Parent $PSScriptRoot
$nodeDir = Join-Path $env:LOCALAPPDATA "nodejs-v24"
if (-not (Test-Path (Join-Path $nodeDir "node.exe"))) {
  [System.Windows.Forms.MessageBox]::Show("Node 24 was not found. Nothing was made.", "AI Agents Company") | Out-Null
  exit 1
}
$env:Path = "$nodeDir;" + $env:Path
$boards = Join-Path $repo "content\battle-atlas\studio"
$voice = Join-Path $repo "content\battle-atlas\voice"
if ($Id -eq "") {
  $next = Get-ChildItem $boards -Filter *.json -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending |
    Where-Object { -not (Test-Path (Join-Path $voice ($_.BaseName + "\timeline.json"))) } | Select-Object -First 1
  if (-not $next) {
    [System.Windows.Forms.MessageBox]::Show("Every storyboard already has a voice. Nothing to do.", "AI Agents Company") | Out-Null
    exit 0
  }
  $Id = $next.BaseName
}
$log = Join-Path $repo "company\data\voice-last-run.txt"
$ErrorActionPreference = "Continue"
& node --experimental-strip-types (Join-Path $repo "company\src\voice.ts") make $Id windows *> $log
$ok = $LASTEXITCODE -eq 0
$ErrorActionPreference = "Stop"
if (-not $ok) {
  [System.Windows.Forms.MessageBox]::Show("The voice could not be made:`n" + (Get-Content $log -Raw), "AI Agents Company") | Out-Null
  exit 1
}
& powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File (Join-Path $PSScriptRoot "make-draft.ps1") -Id $Id
