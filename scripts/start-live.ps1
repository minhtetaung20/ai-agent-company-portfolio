# Starts the office for one live text run. Run it by double-clicking start-live.cmd in the repository root.
#
# The key is kept in Windows Credential Manager for this Windows user (owner decision D-036). The first run asks
# for it once, hidden, and saves it there. Later runs read it from there. It is never printed, never written to the
# repository or a log, and it is removed from this window when the office stops. To replace or remove it,
# double-click forget-key.cmd. Do not start Claude Code in this window.

$ErrorActionPreference = "Stop"

function Stop-Starter([string]$message) {
  Write-Host $message
  Read-Host "Press Enter to close" | Out-Null
  exit 1
}

$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

# Isolated Node 24 first on PATH, for this window only. System Node 20 cannot run the office.
$nodeDir = Join-Path $env:LOCALAPPDATA "nodejs-v24"
if (-not (Test-Path (Join-Path $nodeDir "node.exe"))) {
  Stop-Starter "Node 24 was not found at $nodeDir. Nothing was started."
}
$env:Path = "$nodeDir;" + $env:Path
$nodeVersion = & node --version
if (-not "$nodeVersion".StartsWith("v24")) {
  Stop-Starter "Expected Node 24 but found $nodeVersion. Nothing was started."
}

if (-not [string]::IsNullOrEmpty($env:ANTHROPIC_API_KEY)) {
  Write-Host "Warning: ANTHROPIC_API_KEY is set on this computer. The office ignores it, but it switches Claude Code to paid API billing. Remove it from Windows settings."
}

# The office log must exist. company\data is git-ignored.
$log = Join-Path $repo "company\data\events.jsonl"
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
if (-not (Test-Path $log)) {
  New-Item -ItemType File $log | Out-Null
}

. (Join-Path $PSScriptRoot "capy-credential.ps1")

# Use the key stored in Windows Credential Manager. Ask once, hidden, only when none is stored yet.
$plain = Get-CapyStoredKey
if ([string]::IsNullOrWhiteSpace($plain)) {
  Write-Host "No stored key yet. Paste it once; it will be saved in Windows Credential Manager for this Windows user."
  $secure = Read-Host "CAPY_TEXT_RUN_KEY (typing is hidden)" -AsSecureString
  $plain = [Net.NetworkCredential]::new("", $secure).Password
  Remove-Variable secure
  if ([string]::IsNullOrWhiteSpace($plain)) {
    Remove-Variable plain
    Stop-Starter "No key was entered. Nothing was started."
  }
  $plain = $plain.Trim()
  Set-CapyStoredKey $plain
  Write-Host "Key saved in Windows Credential Manager. Next time no key is asked."
} else {
  Write-Host "Using the key stored in Windows Credential Manager."
}
$env:CAPY_TEXT_RUN_KEY = $plain
Remove-Variable plain
$env:TEXT_RUN_MODE = "live"

Write-Host "Starting the office in live mode with Node $nodeVersion."
Write-Host "The browser opens the live office when it is ready. Stop it with Ctrl+C, then close this window."

$ErrorActionPreference = "Continue"
$opened = $false
try {
  & node --experimental-strip-types (Join-Path $repo "company\src\office-server.ts") --file $log | ForEach-Object {
    Write-Host $_
    if (-not $opened -and $_ -match "listening (http://127\.0\.0\.1:\d+)") {
      $opened = $true
      Start-Process "$($Matches[1])/"
    }
  }
} finally {
  Remove-Item Env:CAPY_TEXT_RUN_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:TEXT_RUN_MODE -ErrorAction SilentlyContinue
  Write-Host "The office stopped. The key was removed from this window."
}
Read-Host "Press Enter to close" | Out-Null
