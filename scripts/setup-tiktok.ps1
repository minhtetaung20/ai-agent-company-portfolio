# TikTok sign-in for TikTok inbox drafts (D-081). Double-click setup-tiktok.cmd, once per TikTok account
# (Battle Atlas, then AI Atlas Myanmar).
# What it gives you: about 90 minutes before a TikTok posting time the company puts the approved video into
# that account's TikTok inbox as a draft; TikTok shows a notification; you open it, paste the caption (the
# phone bot sends it at the same time) and press Post. TikTok allows apps to post publicly only after an
# app audit, so the last tap stays yours.
# Before this (once): at developers.tiktok.com sign in, Manage apps -> Connect an app, then
#   - Platform: Desktop. Terms of Service URL and Privacy Policy URL: the Battle Atlas pages
#     https://minhtetaung20.github.io/ai-agent-company-portfolio/terms.html and .../privacy.html
#   - Add products: Login Kit (Desktop redirect URI: http://127.0.0.1:49251/callback/) and Content Posting API
#     (leave "Direct Post" off). Scopes: user.info.basic and video.upload.
#   - Sandbox: create a sandbox and add both TikTok accounts as target users (works without TikTok's review),
#     or submit the app for review.
#   - Copy the Client key and Client secret (of the sandbox if you use it).
# This script:
#   1. asks for the Client key and Client secret (hidden) the first time, and keeps them in Windows Credential
#      Manager ("capy-company/tiktok-client"),
#   2. opens TikTok's sign-in page: log in to the right TikTok account and press Authorize,
#   3. keeps that account's refresh token in Windows Credential Manager
#      ("capy-company/tiktok-refresh-battle-atlas" or "...-ai-atlas"),
#   4. turns TikTok drafts on in company\data\publish-settings.json.
# Your TikTok password is typed only on TikTok's own page. To take the access back: TikTok app -> Settings ->
# Security -> Manage app permissions.

$ErrorActionPreference = "Stop"
trap {
  $msg = "" + $_.Exception.Message + " (line " + $_.InvocationInfo.ScriptLineNumber + ")"
  try { Add-Content -Path (Join-Path (Split-Path -Parent $PSScriptRoot) "company\data\setup-tiktok.log") -Value ((Get-Date).ToString("s") + " " + $msg) } catch { }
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
$api = "https://open.tiktokapis.com/v2"

Write-Host "TikTok sign-in for TikTok inbox drafts"
Write-Host "--------------------------------------"
Write-Host "  1. Battle Atlas (battleatlas.official)"
Write-Host "  2. AI Atlas Myanmar (aiatlas.mm)"
$which = (Read-Host "Which TikTok account? Type 1 or 2, then Enter").Trim()
if ($which -eq "1") { $secretName = "tiktok-refresh-battle-atlas"; $accountName = "Battle Atlas" }
elseif ($which -eq "2") { $secretName = "tiktok-refresh-ai-atlas"; $accountName = "AI Atlas Myanmar" }
else { Stop-Setup "Please type 1 or 2. Nothing was saved." }

$client = $null
$stored = Get-CapySecret "tiktok-client"
if (-not [string]::IsNullOrWhiteSpace($stored)) {
  $again = (Read-Host "Use the TikTok app you saved before? Enter = yes, n = type a new Client key").Trim()
  if ($again -ne "n") { try { $client = $stored | ConvertFrom-Json } catch { $client = $null } }
}
if ($null -eq $client) {
  $key = (Read-Host "Client key").Trim()
  $secret = Read-Hidden "Client secret (hidden), then Enter"
  if ($key -notmatch '^[A-Za-z0-9]{8,64}$' -or $secret.Length -lt 16) { Stop-Setup "The Client key or Client secret does not look right. Nothing was saved." }
  $client = [pscustomobject]@{ clientKey = $key; clientSecret = $secret }
  $secret = $null
}

# A one-time local address for TikTok to send the answer back to, and a PKCE check (TikTok desktop: hex SHA-256).
$redirect = "http://127.0.0.1:49251/callback/"
$chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
$bytes = New-Object byte[] 64
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$verifier = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
$sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::ASCII.GetBytes($verifier))
$challenge = -join ($sha | ForEach-Object { $_.ToString("x2") })
$state = [Guid]::NewGuid().ToString("N")
$auth = "https://www.tiktok.com/v2/auth/authorize/?client_key=" + [Uri]::EscapeDataString($client.clientKey) + "&scope=" + [Uri]::EscapeDataString("user.info.basic,video.upload") + "&response_type=code&redirect_uri=" + [Uri]::EscapeDataString($redirect) + "&state=" + $state + "&code_challenge=" + $challenge + "&code_challenge_method=S256&disable_auto_auth=1"

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($redirect)
try { $listener.Start() } catch { Stop-Setup "The local address 127.0.0.1:49251 is busy. Close other setup windows and try again." }
Write-Host ("Opening TikTok's page. Log in to the " + $accountName + " TikTok account and press Authorize.")
Start-Process $auth
$task = $listener.GetContextAsync()
if (-not $task.Wait([TimeSpan]::FromMinutes(5))) { $listener.Stop(); Stop-Setup "No answer from TikTok within 5 minutes. Nothing was saved." }
$context = $task.Result
Add-Type -AssemblyName System.Web
$query = [System.Web.HttpUtility]::ParseQueryString($context.Request.Url.Query)
$page = [Text.Encoding]::UTF8.GetBytes("<html><body style='font-family:sans-serif'><h2>Done. You can close this tab and go back to the setup window.</h2></body></html>")
$context.Response.ContentType = "text/html; charset=utf-8"
$context.Response.OutputStream.Write($page, 0, $page.Length)
$context.Response.Close()
$listener.Stop()
if ($query["state"] -ne $state) { Stop-Setup "The answer did not match this sign-in. Nothing was saved." }
if ([string]::IsNullOrWhiteSpace($query["code"])) { Stop-Setup ("TikTok did not give access (" + $query["error"] + " " + $query["error_description"] + "). Nothing was saved.") }

$body = @{ client_key = $client.clientKey; client_secret = $client.clientSecret; code = $query["code"]; grant_type = "authorization_code"; redirect_uri = $redirect; code_verifier = $verifier }
try { $tokens = Invoke-RestMethod -Method Post -Uri ($api + "/oauth/token/") -ContentType "application/x-www-form-urlencoded" -Body $body } catch { Stop-Setup "TikTok did not accept the sign-in. Check the Client key and secret. Nothing was saved." }
if ([string]::IsNullOrWhiteSpace($tokens.refresh_token)) { Stop-Setup ("TikTok gave no lasting sign-in (" + $tokens.error + "). Nothing was saved.") }
if ([string]$tokens.scope -notmatch "video\.upload") { Stop-Setup "The video.upload permission was not given. Add Content Posting API to the app and try again. Nothing was saved." }

$name = "(unknown)"
try {
  $me = Invoke-RestMethod -Uri ($api + "/user/info/?fields=display_name") -Headers @{ Authorization = "Bearer " + $tokens.access_token }
  if ($me.data.user.display_name) { $name = $me.data.user.display_name }
} catch { }

Set-CapySecret "tiktok-client" ((@{ clientKey = $client.clientKey; clientSecret = $client.clientSecret }) | ConvertTo-Json -Compress)
Set-CapySecret $secretName $tokens.refresh_token
$tokens = $null
Update-PublishSettings $repo "tiktok" @{ enabled = $true }
Write-Host ""
Write-Host ("Saved. TikTok account: " + $name + " (" + $accountName + ")")
Write-Host "TikTok drafts are on. Open the app again (desktop icon) so the office uses it."
Write-Host "For the other TikTok account, run setup-tiktok.cmd again and choose the other number."
Read-Host "Press Enter to close" | Out-Null
