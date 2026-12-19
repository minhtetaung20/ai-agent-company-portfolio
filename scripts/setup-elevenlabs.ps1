# ElevenLabs voice for the AI Atlas studio (D-085). Double-click setup\setup-elevenlabs.cmd.
# Before this: on elevenlabs.io (signed in) open your profile -> API Keys -> Create API key. Give it
# "Text to Speech" access, and read access to "Voices", "Models" and "User" (the company reads how many
# characters are left before it spends any), then copy it.
# This script:
#   1. asks for the key (hidden while typing),
#   2. finds the "Yan" voice in your voices (or lets you pick another one, or paste a voice ID),
#   3. picks a model that speaks Burmese,
#   4. keeps the key in Windows Credential Manager ("capy-company/elevenlabs-key") and writes the voice and
#      model to company\data\voice-settings.json (no key in that file).
# Characters are used only after you approve an AI Atlas plan; at most 6,000 a day (change dailyCharacters
# in voice-settings.json). To take the access back: delete the key on elevenlabs.io.

$ErrorActionPreference = "Stop"
trap {
  $msg = "" + $_.Exception.Message + " (line " + $_.InvocationInfo.ScriptLineNumber + ")"
  try { Add-Content -Path (Join-Path (Split-Path -Parent $PSScriptRoot) "company\data\setup-elevenlabs.log") -Value ((Get-Date).ToString("s") + " " + $msg) } catch { }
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
$api = "https://api.elevenlabs.io/v1"

Write-Host "ElevenLabs voice for AI Atlas videos"
Write-Host "------------------------------------"
$key = Read-Hidden "ElevenLabs API key (hidden), then Enter"
if ($key.Length -lt 20) { Stop-Setup "That does not look like an API key. Nothing was saved." }
$headers = @{ "xi-api-key" = $key }

try { $voices = Invoke-RestMethod -Uri ($api + "/voices") -Headers $headers } catch { Stop-Setup "ElevenLabs did not accept the key (or it has no Voices read access). Nothing was saved." }
$all = @($voices.voices)
$match = @($all | Where-Object { $_.name -match '(?i)\byan\b' })
$voice = $null
if ($match.Count -eq 1) {
  $voice = $match[0]
  Write-Host ("Found the voice: " + $voice.name)
} else {
  Write-Host ""
  Write-Host "Your voices:"
  for ($i = 0; $i -lt $all.Count; $i++) { Write-Host ("  " + ($i + 1) + ". " + $all[$i].name) }
  Write-Host "  (If Yan is not in the list: on elevenlabs.io open Voices, find Yan and press 'Add to my voices',"
  Write-Host "   then run this again. Or paste Yan's voice ID here.)"
  $pick = (Read-Host "Number of the voice, or a voice ID").Trim()
  if ($pick -match '^\d{1,3}$' -and [int]$pick -ge 1 -and [int]$pick -le $all.Count) { $voice = $all[[int]$pick - 1] }
  elseif ($pick -match '^[A-Za-z0-9]{8,40}$') { $voice = [pscustomobject]@{ voice_id = $pick; name = "(pasted ID)" } }
  else { Stop-Setup "No voice chosen. Nothing was saved." }
}

$left = $null
try {
  $sub = Invoke-RestMethod -Uri ($api + "/user/subscription") -Headers $headers
  $left = [int]$sub.character_limit - [int]$sub.character_count
  $reset = ""
  if ($sub.next_character_count_reset_unix) { $reset = ([DateTimeOffset]::FromUnixTimeSeconds([int64]$sub.next_character_count_reset_unix)).LocalDateTime.ToString("yyyy-MM-dd") }
  Write-Host ("Characters left: " + $left + " of " + $sub.character_limit + $(if ($reset) { " (new month on " + $reset + ")" } else { "" }))
} catch {
  Stop-Setup "The key cannot read your account (User read access). Give the key 'User: Read' on elevenlabs.io and run this again. Nothing was saved."
}

$modelId = ""
try {
  # Windows PowerShell 5.1 hands a top-level JSON array back as ONE object: unroll it (2026-12-10 bug: every
  # model ID was saved as a list)
  $models = @(Invoke-RestMethod -Uri ($api + "/models") -Headers $headers | ForEach-Object { $_ })
  $burmese = @($models | Where-Object { $_.can_do_text_to_speech -and (@($_.languages | Where-Object { $_.language_id -eq "my" -or $_.name -match '(?i)burmese|myanmar' }).Count -gt 0) })
  $order = @($burmese | Where-Object { $_.model_id -match 'v4' }) + @($burmese | Where-Object { $_.model_id -match 'v3' }) + $burmese
  if ($order.Count -gt 0) { $modelId = [string]@($order[0].model_id)[0] }
  else {
    Write-Host ""
    Write-Host "No model says it speaks Burmese. Text-to-speech models:"
    $tts = @($models | Where-Object { $_.can_do_text_to_speech })
    for ($i = 0; $i -lt $tts.Count; $i++) { Write-Host ("  " + ($i + 1) + ". " + $tts[$i].model_id + "  " + $tts[$i].name) }
    $pick = (Read-Host "Number of the model").Trim()
    if ($pick -match '^\d{1,3}$' -and [int]$pick -ge 1 -and [int]$pick -le $tts.Count) { $modelId = $tts[[int]$pick - 1].model_id } else { Stop-Setup "No model chosen. Nothing was saved." }
  }
} catch {
  $modelId = (Read-Host "The models list could not be read. Type the model ID to use (for example eleven_v3)").Trim()
}
$modelId = [string]$modelId
if ($modelId -notmatch '^[a-z0-9_]{3,40}$') { Stop-Setup "That model ID does not look right. Nothing was saved." }

Set-CapySecret "elevenlabs-key" $key
$key = $null
$settingsFile = Join-Path $repo "company\data\voice-settings.json"
$daily = 6000
if (Test-Path $settingsFile) { try { $old = Get-Content $settingsFile -Raw | ConvertFrom-Json; if ($old.dailyCharacters) { $daily = [int]$old.dailyCharacters } } catch { } }
$settings = [ordered]@{ voiceId = [string]$voice.voice_id; voiceName = [string]$voice.name; modelId = $modelId; dailyCharacters = $daily }
[IO.File]::WriteAllText($settingsFile, ($settings | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
Write-Host ""
Write-Host ("Saved. Voice: " + $voice.name + ", model: " + $modelId + ", at most " + $daily + " characters a day.")
Write-Host "Now click the AI Agents Company icon once so the office picks it up."
Read-Host "Press Enter to close" | Out-Null
