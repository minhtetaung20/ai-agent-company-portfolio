# Phone notices setup (D-070). Double-click setup\setup-notify.cmd.
# 1. Paste the bot token from @BotFather (hidden while typing). It is checked, then stored in Windows
#    Credential Manager as "capy-company/notify-bot-token" for this Windows user only. It is never shown,
#    written to a file or a log.
# 2. Finds YOUR chat with the bot (send the bot any message first) and saves only its number in
#    company\data\notify-settings.json.
# 3. Sends one test message to your phone.
# The bot only sends. It never reads or acts on messages sent to it after this setup.

$ErrorActionPreference = "Stop"
function Stop-Setup([string]$message) {
  Write-Host ""
  Write-Host $message
  Read-Host "Press Enter to close" | Out-Null
  exit 1
}

$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
$nodeDir = Join-Path $env:LOCALAPPDATA "nodejs-v24"
if (-not (Test-Path (Join-Path $nodeDir "node.exe"))) { Stop-Setup "Node 24 was not found at $nodeDir." }
$env:Path = "$nodeDir;" + $env:Path
. (Join-Path $PSScriptRoot "capy-credential.ps1")

Write-Host "Phone notices setup"
Write-Host "-------------------"
$existing = Get-CapyNotifyToken
$token = $null
if (-not [string]::IsNullOrWhiteSpace($existing)) {
  $answer = Read-Host "A bot token is already saved. Press Enter to keep it, or type N to paste a new one"
  if ($answer -ne "N" -and $answer -ne "n") { $token = $existing }
}
if ($null -eq $token) {
  $secure = Read-Host "Paste the bot token from BotFather (it stays hidden), then press Enter" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  $token = $token.Trim()
  if ($token -notmatch '^\d{6,12}:[A-Za-z0-9_-]{30,60}$') { Stop-Setup "That does not look like a bot token. Nothing was saved." }
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try {
  $me = Invoke-RestMethod -Uri ("https://api.telegram.org/bot" + $token + "/getMe") -Method Get -TimeoutSec 15
} catch {
  Stop-Setup "Telegram did not accept the token (or there is no internet). Nothing was saved."
}
if (-not $me.ok) { Stop-Setup "Telegram did not accept the token. Nothing was saved." }
Set-CapyNotifyToken $token
Write-Host ("Token saved for bot @" + $me.result.username + ".")

Write-Host ""
Write-Host ("Now open Telegram on your phone, find @" + $me.result.username + ", press START (or send any message).")
Read-Host "When done, press Enter here" | Out-Null

$chatId = $null
for ($i = 0; $i -lt 3 -and $null -eq $chatId; $i++) {
  try {
    $updates = Invoke-RestMethod -Uri ("https://api.telegram.org/bot" + $token + "/getUpdates") -Method Get -TimeoutSec 15
    $private = @($updates.result | Where-Object { $_.message -and $_.message.chat.type -eq "private" })
    if ($private.Count -gt 0) { $chatId = [string]$private[-1].message.chat.id }
  } catch { }
  if ($null -eq $chatId) { Start-Sleep -Seconds 3 }
}
if ($null -eq $chatId) {
  Remove-Variable token
  Stop-Setup "No message to the bot was found. Send the bot a message, then run setup\setup-notify.cmd again (the token is kept)."
}

$data = Join-Path $repo "company\data"
New-Item -ItemType Directory -Force $data | Out-Null
$settings = @{ enabled = $true; chatId = $chatId } | ConvertTo-Json -Compress
[IO.File]::WriteAllText((Join-Path $data "notify-settings.json"), $settings, (New-Object Text.UTF8Encoding($false)))
Write-Host "Your chat was found and saved."

$env:CAPY_NOTIFY_TOKEN = $token
Remove-Variable token
try {
  & node --experimental-strip-types (Join-Path $repo "company\src\notify.ts") test --file (Join-Path $data "events.jsonl") 2>&1 | ForEach-Object {
    if ("$_" -notmatch "ExperimentalWarning|trace-warnings") { Write-Host $_ }
  }
  $ok = $LASTEXITCODE -eq 0
} finally {
  Remove-Item Env:CAPY_NOTIFY_TOKEN -ErrorAction SilentlyContinue
}
Write-Host ""
if ($ok) { Write-Host "Done. A test message was sent to your phone. Restart the office app to turn notices on." }
else { Write-Host "The test message was not sent. Check the internet and run setup\setup-notify.cmd again." }
Read-Host "Press Enter to close" | Out-Null
