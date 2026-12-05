# Keeps one secret in Windows Credential Manager (D-081). The office runs this when TikTok hands out a new
# refresh token. The secret comes in on standard input, so it is never on a command line or in a log.
# Only the names below can be written.
param([Parameter(Mandatory = $true)][string]$Name)

$ErrorActionPreference = "Stop"
$allowed = @("tiktok-refresh-battle-atlas", "tiktok-refresh-ai-atlas")
if ($allowed -notcontains $Name) { exit 2 }
$value = [Console]::In.ReadToEnd().Trim()
if ($value.Length -lt 10 -or $value.Length -gt 4000) { exit 3 }
. (Join-Path $PSScriptRoot "capy-credential.ps1")
Set-CapySecret $Name $value
exit 0
