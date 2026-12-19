# YouTube sign-in for auto-upload and YouTube Insights (D-080). Double-click setup\setup-youtube.cmd.
# Before this: in Google Cloud Console make a project, turn on "YouTube Data API v3" and "YouTube Analytics API",
# set up the OAuth consent screen (External; add your own Google account as a test user, then press
# "Publish app" so the sign-in does not expire after 7 days), and create an OAuth client of type "Desktop app".
# Download its JSON file.
# This script:
#   1. reads the downloaded JSON file (client id and secret) and keeps them in Windows Credential Manager,
#   2. opens Google's sign-in page in the browser: sign in, choose the Battle Atlas channel, press Allow,
#   3. keeps the refresh token Google gives back in Windows Credential Manager ("capy-company/youtube-refresh"),
#   4. leaves YouTube auto-upload as the owner set it (off the first time; D-099), so the company can read the
#      channel's numbers without uploading anything.
# Nothing secret is shown, written to a file in the repository or sent anywhere but Google.
# Your password is typed only on Google's own page. To take the access back later: myaccount.google.com ->
# Security -> Third-party access, or run this again.
#
# -Channel my (setup\setup-youtube-myanmar.cmd, D-081): the Myanmar Battle Atlas channel (battleatlas.official).
# It uses the same Google app (no JSON file needed if the English channel was set up first) and keeps its own
# refresh token ("capy-company/youtube-refresh-my"). The Burmese long video then goes there too.
param([ValidateSet("en", "my")][string]$Channel = "en")

$ErrorActionPreference = "Stop"
# Any unexpected error: show it (secrets are never in these messages), keep it in a log, and keep the window open.
trap {
  $msg = "" + $_.Exception.Message + " (line " + $_.InvocationInfo.ScriptLineNumber + ")"
  try { Add-Content -Path (Join-Path (Split-Path -Parent $PSScriptRoot) "company\data\setup-youtube.log") -Value ((Get-Date).ToString("s") + " " + $msg) } catch { }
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
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
. (Join-Path $PSScriptRoot "capy-credential.ps1")

$isMy = ($Channel -eq "my")
if ($isMy) {
  Write-Host "YouTube sign-in for the MYANMAR Battle Atlas channel"
  Write-Host "----------------------------------------------------"
} else {
  Write-Host "YouTube sign-in for auto-upload (English Battle Atlas channel)"
  Write-Host "--------------------------------------------------------------"
}
$client = $null
$stored = Get-CapySecret "youtube-client"
if ($isMy -and -not [string]::IsNullOrWhiteSpace($stored)) {
  try { $saved = $stored | ConvertFrom-Json; $client = [pscustomobject]@{ client_id = $saved.clientId; client_secret = $saved.clientSecret } } catch { $client = $null }
}
if ($null -eq $client) {
  $file = Read-Host "Drag the downloaded client JSON file into this window (or type its path), then press Enter"
  $file = $file.Trim().Trim('"')
  if (-not (Test-Path $file)) { Stop-Setup "That file was not found. Nothing was saved." }
  try { $json = Get-Content -Raw -Path $file | ConvertFrom-Json } catch { Stop-Setup "That file is not a client JSON file. Nothing was saved." }
  $client = $json.installed
  if ($null -eq $client -or [string]::IsNullOrWhiteSpace($client.client_id) -or [string]::IsNullOrWhiteSpace($client.client_secret)) {
    Stop-Setup "That file is not a Desktop app client (it has no 'installed' part). Create the OAuth client as 'Desktop app'."
  }
}

# A one-time local address for Google to send the answer back to, and a PKCE check so nobody else can use it.
$port = Get-Random -Minimum 49200 -Maximum 49900
$redirect = "http://127.0.0.1:$port/"
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$verifier = [Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
$sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::ASCII.GetBytes($verifier))
$challenge = [Convert]::ToBase64String($sha).TrimEnd("=").Replace("+", "-").Replace("/", "_")
$state = [Guid]::NewGuid().ToString("N")
$scope = "https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/yt-analytics.readonly"
$auth = "https://accounts.google.com/o/oauth2/v2/auth?client_id=" + [Uri]::EscapeDataString($client.client_id) + "&redirect_uri=" + [Uri]::EscapeDataString($redirect) + "&response_type=code&scope=" + [Uri]::EscapeDataString($scope) + "&access_type=offline&prompt=consent&code_challenge=" + $challenge + "&code_challenge_method=S256&state=" + $state

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($redirect)
$listener.Start()
if ($isMy) {
  Write-Host "Opening Google's sign-in page. Sign in with battleatlas.official@gmail.com, choose the Myanmar channel and press Allow."
  Write-Host "(If Google says the app is not verified: Advanced -> Go to Battle Atlas Uploader.)"
} else {
  Write-Host "Opening Google's sign-in page. Sign in, choose the Battle Atlas channel and press Allow."
}
Start-Process $auth
$task = $listener.GetContextAsync()
if (-not $task.Wait([TimeSpan]::FromMinutes(5))) { $listener.Stop(); Stop-Setup "No answer from Google within 5 minutes. Nothing was saved." }
$context = $task.Result
Add-Type -AssemblyName System.Web
$query = [System.Web.HttpUtility]::ParseQueryString($context.Request.Url.Query)
$page = [Text.Encoding]::UTF8.GetBytes("<html><body style='font-family:sans-serif'><h2>Done. You can close this tab and go back to the setup window.</h2></body></html>")
$context.Response.ContentType = "text/html; charset=utf-8"
$context.Response.OutputStream.Write($page, 0, $page.Length)
$context.Response.Close()
$listener.Stop()
if ($query["state"] -ne $state) { Stop-Setup "The answer did not match this sign-in. Nothing was saved." }
if ([string]::IsNullOrWhiteSpace($query["code"])) { Stop-Setup ("Google did not give access (" + $query["error"] + "). Nothing was saved.") }

$body = @{ code = $query["code"]; client_id = $client.client_id; client_secret = $client.client_secret; redirect_uri = $redirect; grant_type = "authorization_code"; code_verifier = $verifier }
try { $tokens = Invoke-RestMethod -Method Post -Uri "https://oauth2.googleapis.com/token" -Body $body } catch { Stop-Setup "Google did not accept the sign-in. Nothing was saved." }
if ([string]::IsNullOrWhiteSpace($tokens.refresh_token)) { Stop-Setup "Google gave no lasting sign-in. Remove the app's access at myaccount.google.com and run this again." }

# Which channel was chosen (shown so you can check it is Battle Atlas).
$channelTitle = "(unknown)"  # its own name: PowerShell names ignore case, and the -Channel parameter only takes en or my
try {
  $me = Invoke-RestMethod -Uri "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true" -Headers @{ Authorization = "Bearer " + $tokens.access_token }
  if ($me.items.Count -gt 0) { $channelTitle = $me.items[0].snippet.title }
} catch { }

Set-CapySecret "youtube-client" ((@{ clientId = $client.client_id; clientSecret = $client.client_secret }) | ConvertTo-Json -Compress)
# D-099: signing in never turns uploads on. YouTube is posted by hand until the API audit passes (D-091); a
# channel set up for the first time starts with auto-upload off, and one set up before keeps the owner's choice.
$part = if ($isMy) { "youtubeMy" } else { "youtube" }
$current = $null
try { $current = (Get-Content -Raw -Encoding UTF8 (Join-Path $repo "company\data\publish-settings.json") | ConvertFrom-Json).$part } catch { }
if ($isMy) {
  Set-CapySecret "youtube-refresh-my" $tokens.refresh_token
} else {
  Set-CapySecret "youtube-refresh" $tokens.refresh_token
}
$tokens = $null
if ($null -eq $current -or $null -eq $current.enabled) { Update-PublishSettings $repo $part @{ enabled = $false } }
Write-Host ""
Write-Host ("Saved. Channel: " + $channelTitle)
Write-Host "The company can now read this channel's numbers. Auto-upload stays as you set it (off unless you turned it on)."
Write-Host "Open the app again (desktop icon) so the office uses it."
Write-Host "You can now delete the downloaded client JSON file."
Read-Host "Press Enter to close" | Out-Null
