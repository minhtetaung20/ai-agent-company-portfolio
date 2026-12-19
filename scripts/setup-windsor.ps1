# Windsor.ai API key for TikTok comment replies (D-105). Double-click setup\setup-windsor.cmd once.
# Why: TikTok gives comment access only to approved apps. Windsor.ai's TikTok app is approved, and the TikTok
# accounts are already connected there, so the company reads and answers TikTok comments through Windsor's API.
# Before this (once), on windsor.ai (signed in):
#   Settings -> API Access: turn on "write actions", then copy your API key.
# This script:
#   1. asks for that key (hidden while typing),
#   2. checks with Windsor that it can read the TikTok comments (nothing is changed),
#   3. keeps it in Windows Credential Manager ("capy-company/windsor-api-key"); it is never written to the
#      repository, a log or the screen.
# To take it back: windsor.ai -> Settings -> API Access -> make a new key (the old one stops working).

$ErrorActionPreference = "Stop"
trap {
  $msg = "" + $_.Exception.Message + " (line " + $_.InvocationInfo.ScriptLineNumber + ")"
  try { Add-Content -Path (Join-Path (Split-Path -Parent $PSScriptRoot) "company\data\setup-windsor.log") -Value ((Get-Date).ToString("s") + " " + $msg) } catch { }
  Write-Host ""
  Write-Host ("Something went wrong: " + $msg)
  Write-Host "Nothing new was saved. Send a screenshot of this window to Claude."
  Read-Host "Press Enter to close" | Out-Null
  exit 1
}
function Stop-Setup([string]$message) {
  Write-Host ""
  Write-Host $message
  Read-Host "Press Enter to close" | Out-Null
  exit 1
}
function Read-Hidden([string]$prompt) {
  $secure = Read-Host $prompt -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
. (Join-Path $PSScriptRoot "capy-credential.ps1")
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Write-Host "Windsor.ai key for TikTok comments"
Write-Host "----------------------------------"
$key = Read-Hidden "The API key from Windsor.ai (hidden), then Enter"
if ($key -notmatch '^[\w-]{16,200}$') { Stop-Setup "That does not look like a Windsor.ai API key. Nothing was saved." }
try {
  $r = Invoke-RestMethod -Uri ("https://connectors.windsor.ai/tiktok_organic?api_key=" + [Uri]::EscapeDataString($key) + "&date_preset=last_7d&fields=account_name,comment_id")
} catch {
  Stop-Setup "Windsor.ai did not accept this key, or no TikTok account is connected there. Nothing was saved."
}
$names = @($r.data | ForEach-Object { $_.account_name } | Sort-Object -Unique)
Set-CapySecret "windsor-api-key" $key
$key = $null
Write-Host ""
Write-Host ("Saved. TikTok accounts Windsor can read: " + ($names -join ", "))
Write-Host "Make sure write actions are turned on in Windsor (Settings -> API Access), or replies will fail."
Write-Host "Open the app again (desktop icon) so the office uses it."
Read-Host "Press Enter to close" | Out-Null
