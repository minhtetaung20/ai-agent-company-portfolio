# Runs the owner-approved script requests in company\data\script-requests once, live, with the stored key.
# Double-click write-script.cmd in the repository root. Each request has its own money ceiling (at most 0.50 USD)
# and runs once; a stopped request is never retried by itself. Writes text only: no media, no posting.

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

$ErrorActionPreference = "Continue"
try {
  & node --experimental-strip-types (Join-Path $repo "company\src\script-desk.ts") run-pending 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
} finally {
  Remove-Item Env:CAPY_TEXT_RUN_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:TEXT_RUN_MODE -ErrorAction SilentlyContinue
  Write-Host "Finished. The key was removed from this window."
}
Read-Host "Press Enter to close" | Out-Null
