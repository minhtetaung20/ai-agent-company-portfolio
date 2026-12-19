# Puts an "AI Agents Company" icon on the desktop and in the Start menu. Run once: double-click setup\install-app.cmd.
# The icon starts the office (scripts\start-app.ps1) and opens it in its own window. Nothing is downloaded.

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$icon = Join-Path $repo "assets\app\app-icon.ico"
$starter = Join-Path $repo "scripts\start-app.ps1"
$shell = New-Object -ComObject WScript.Shell
$places = @([Environment]::GetFolderPath("Desktop"), (Join-Path ([Environment]::GetFolderPath("Programs")) ""))
foreach ($place in $places) {
  $link = $shell.CreateShortcut((Join-Path $place "AI Agents Company.lnk"))
  $link.TargetPath = (Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe")
  $link.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$starter`""
  $link.WorkingDirectory = $repo
  $link.IconLocation = "$icon,0"
  $link.Description = "AI Agents Company - New York HQ"
  $link.WindowStyle = 7
  $link.Save()
  Write-Host "Shortcut made in $place"
}
Write-Host "Done. Open AI Agents Company from the desktop or the Start menu."
Start-Sleep -Seconds 3
