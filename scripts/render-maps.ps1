# Makes the free map clips for every Battle Atlas video that has a map spec (content\battle-atlas\maps)
# but no saved clips yet. It restarts the office and opens the map renderer, which draws each shot and
# saves it to content\battle-atlas\renders\<id>\. Nothing is paid for and nothing is posted.

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
$repo = Split-Path -Parent $PSScriptRoot
$specs = Join-Path $repo "content\battle-atlas\maps"
$renders = Join-Path $repo "content\battle-atlas\renders"
$todo = @()
if (Test-Path $specs) {
  foreach ($file in Get-ChildItem $specs -Filter *.json) {
    $id = $file.BaseName
    $done = Join-Path $renders $id
    if (-not (Test-Path $done) -or -not (Get-ChildItem $done -Filter "shot-*" -ErrorAction SilentlyContinue)) { $todo += $id }
  }
}
if ($todo.Count -eq 0) {
  [System.Windows.Forms.MessageBox]::Show("Every map spec already has its clips. Nothing to draw.", "AI Agents Company") | Out-Null
  exit 0
}
# one video at a time: the renderer window draws all its map shots, then says Done
$id = $todo[0]
& powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File (Join-Path $PSScriptRoot "start-app.ps1") -Page "render/$($id)?auto=1"
