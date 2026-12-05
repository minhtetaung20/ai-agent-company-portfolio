# Facebook Page sign-in for auto-upload (D-080). Double-click setup-facebook.cmd.
# Before this: at developers.facebook.com create an app (use case: "Manage everything on your Page") with your
# own Facebook account, which manages the Battle Atlas Page. Keep the app in Development mode (only you use it).
# Then open Tools -> Graph API Explorer, pick your app, add the permissions pages_show_list,
# pages_read_engagement, pages_manage_posts and publish_video, press "Generate Access Token", allow it, and copy
# the token.
# This script:
#   1. asks for the App ID, the App Secret and that token (hidden while typing),
#   2. turns the token into a long-lasting one and finds your Pages,
#   3. you choose the Battle Atlas Page and the AI Atlas Myanmar Page (D-081; press Enter to skip one); their
#      Page tokens are kept in Windows Credential Manager ("capy-company/facebook-page-token" and
#      "capy-company/facebook-page-token-aiatlas"); the App Secret and your user token are not kept anywhere,
#   4. turns Facebook auto-upload on in company\data\publish-settings.json.
# Uploads never go to your Story. To take the access back later: Facebook -> Settings -> Business integrations.

$ErrorActionPreference = "Stop"
# Any unexpected error: show it (secrets are never in these messages), keep it in a log, and keep the window open.
trap {
  $msg = "" + $_.Exception.Message + " (line " + $_.InvocationInfo.ScriptLineNumber + ")"
  try { Add-Content -Path (Join-Path (Split-Path -Parent $PSScriptRoot) "company\data\setup-facebook.log") -Value ((Get-Date).ToString("s") + " " + $msg) } catch { }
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
$graph = "https://graph.facebook.com/v23.0"

Write-Host "Facebook Page sign-in for auto-upload"
Write-Host "-------------------------------------"
$appId = (Read-Host "App ID (numbers only)").Trim()
if ($appId -notmatch '^\d{5,30}$') { Stop-Setup "That does not look like an App ID. Nothing was saved." }
$appSecret = Read-Hidden "App Secret (hidden), then Enter"
$userToken = Read-Hidden "The token from Graph API Explorer (hidden), then Enter"
if ($appSecret.Length -lt 16 -or $userToken.Length -lt 20) { Stop-Setup "Something was missing. Nothing was saved." }

try {
  $long = Invoke-RestMethod -Uri ($graph + "/oauth/access_token?grant_type=fb_exchange_token&client_id=" + $appId + "&client_secret=" + [Uri]::EscapeDataString($appSecret) + "&fb_exchange_token=" + [Uri]::EscapeDataString($userToken))
} catch { Stop-Setup "Facebook did not accept the App ID, App Secret or token. Nothing was saved." }
$appSecret = $null
$userToken = $null
try { $pages = Invoke-RestMethod -Uri ($graph + "/me/accounts?fields=id,name,access_token,tasks&access_token=" + [Uri]::EscapeDataString($long.access_token)) } catch { Stop-Setup "Could not list your Pages. Check the permissions in Graph API Explorer. Nothing was saved." }
$long = $null
$list = @($pages.data | Where-Object { $_.tasks -contains "CREATE_CONTENT" })
if ($list.Count -eq 0) { Stop-Setup "No Page where you can post was found. Nothing was saved." }
for ($i = 0; $i -lt $list.Count; $i++) { Write-Host ("  " + ($i + 1) + ". " + $list[$i].name) }
function Read-PageNumber([string]$what) {
  $pick = (Read-Host ("Type the number of the " + $what + " Page (or just Enter to skip), then Enter")).Trim()
  if ($pick -eq "") { return $null }
  $n = 0
  if (-not [int]::TryParse($pick, [ref]$n) -or $n -lt 1 -or $n -gt $list.Count) { Stop-Setup "That is not one of the numbers. Nothing was saved." }
  return $list[$n - 1]
}
$page = Read-PageNumber "Battle Atlas"
$aiPage = Read-PageNumber "AI Atlas Myanmar"
if ($null -eq $page -and $null -eq $aiPage) { Stop-Setup "No Page was chosen. Nothing was saved." }
if ($null -ne $page -and $null -ne $aiPage -and $page.id -eq $aiPage.id) { Stop-Setup "The same Page was chosen twice. Nothing was saved." }

$fb = @{ enabled = $true }
if ($null -ne $page) { Set-CapySecret "facebook-page-token" $page.access_token; $fb.pageId = [string]$page.id }
if ($null -ne $aiPage) { Set-CapySecret "facebook-page-token-aiatlas" $aiPage.access_token; $fb.aiAtlasPageId = [string]$aiPage.id }
Update-PublishSettings $repo "facebook" $fb
Write-Host ""
if ($null -ne $page) { Write-Host ("Saved. Battle Atlas Page: " + $page.name) }
if ($null -ne $aiPage) { Write-Host ("Saved. AI Atlas Myanmar Page: " + $aiPage.name) }
Write-Host "Facebook auto-upload is on. Open the app again (desktop icon) so the office uses it."
Read-Host "Press Enter to close" | Out-Null
