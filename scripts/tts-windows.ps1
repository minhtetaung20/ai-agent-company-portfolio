# Speaks each chunk with the voice built into Windows (System.Speech; free, no account, no network).
# Called by company/src/voice.ts with a JSON list of { text, file }. Test and draft voice only.
param([Parameter(Mandatory = $true)][string]$List)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$items = Get-Content $List -Raw -Encoding UTF8 | ConvertFrom-Json
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$english = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like "en-*" } | Select-Object -First 1
if ($english) { $synth.SelectVoice($english.VoiceInfo.Name) }
$synth.Rate = 0
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(24000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($item in $items) {
  $synth.SetOutputToWaveFile($item.file, $format)
  $synth.Speak([string]$item.text)
  $synth.SetOutputToNull()
}
$synth.Dispose()
