# GitHub token for the numbers file (D-097). Double-click setup\setup-github-stats.cmd once.
# What it gives you: every morning the company sends ONE file with the channel numbers (no secrets) to the
# private repository's "stats" branch; the Channels HQ dashboard reads it from there.
# Before this (once), on github.com (signed in as minhtetaung20):
#   Settings -> Developer settings -> Personal access tokens -> Fine-grained tokens -> Generate new token
#   - Token name: capy-company-stats      - Expiration: 1 year (GitHub's longest)
#   - Repository access: Only select repositories -> ai-agent-company
#   - Permissions -> Repository permissions -> Contents: Read and write (nothing else)
#   - Generate token, then copy it (it starts with github_pat_).
# This script:
#   1. asks for that token (hidden while typing),
#   2. checks with GitHub that it can read the repository's stats branch (nothing is changed),
#   3. keeps it in Windows Credential Manager ("capy-company/github-stats-token"); it is never written to the
#      repository, a log or the screen.
# To take it back: github.com -> Settings -> Developer settings -> Fine-grained tokens -> Delete.

$ErrorActionPreference = "Stop"
trap {
  $msg = "" + $_.Exception.Message + " (line " + $_.InvocationInfo.ScriptLineNumber + ")"
  try { Add-Content -Path (Join-Path (Split-Path -Parent $PSScriptRoot) "company\data\setup-github-stats.log") -Value ((Get-Date).ToString("s") + " " + $msg) } catch { }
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

Write-Host "GitHub token for the channel numbers"
Write-Host "------------------------------------"
$token = Read-Hidden "The token from GitHub (hidden, starts with github_pat_), then Enter"
if ($token -notmatch '^(github_pat_|ghp_)\w{20,}$') { Stop-Setup "That does not look like a GitHub token. Nothing was saved." }
$headers = @{ "Authorization" = ("Bearer " + $token); "Accept" = "application/vnd.github+json"; "X-GitHub-Api-Version" = "2022-11-28"; "User-Agent" = "capy-company" }
try {
  Invoke-RestMethod -Uri "https://api.github.com/repos/minhtetaung20/ai-agent-company/contents/stats/channel-stats.json?ref=stats" -Headers $headers | Out-Null
} catch {
  Stop-Setup "GitHub did not let this token read the ai-agent-company repository. Check: Only select repositories -> ai-agent-company, Contents: Read and write. Nothing was saved."
}
Set-CapySecret "github-stats-token" $token
$token = $null
Write-Host ""
Write-Host "Saved. The company will send the numbers file every morning."
Write-Host "Open the app again (desktop icon) so the office uses it."
Read-Host "Press Enter to close" | Out-Null
