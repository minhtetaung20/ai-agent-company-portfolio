# Generates narration WAV files and word timings using the Windows System.Speech
# synthesizer (built into Windows, no account or network needed).
#
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/generate-narration.ps1
# Output: public/audio/narration-<id>.wav and public/audio/narration-words.json

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$segmentsPath = Join-Path $root "narration\segments.json"
$outDir = Join-Path $root "public\audio"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$config = Get-Content $segmentsPath -Raw | ConvertFrom-Json

Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SelectVoice($config.voice)
$synth.Rate = [int]$config.rate

$results = New-Object System.Collections.ArrayList

foreach ($segment in $config.segments) {
  $script:words = New-Object System.Collections.ArrayList
  $handler = {
    param($sender, $e)
    [void]$script:words.Add([pscustomobject]@{
      startMs = [math]::Round($e.AudioPosition.TotalMilliseconds, 1)
      text = $e.Text
      charPos = $e.CharacterPosition
      charCount = $e.CharacterCount
    })
  }
  $synth.add_SpeakProgress($handler)

  $fileName = "narration-$($segment.id).wav"
  $outPath = Join-Path $outDir $fileName
  $synth.SetOutputToWaveFile($outPath)
  $synth.Speak($segment.text)
  $synth.SetOutputToNull()
  $synth.remove_SpeakProgress($handler)

  # Read WAV duration from the header (PCM): dataBytes / byteRate
  $bytes = [System.IO.File]::ReadAllBytes($outPath)
  $byteRate = [BitConverter]::ToInt32($bytes, 28)
  $dataSize = $bytes.Length - 44
  $durationMs = [math]::Round(($dataSize / $byteRate) * 1000, 1)

  [void]$results.Add([pscustomobject]@{
    id = $segment.id
    scene = $segment.scene
    nominalSeconds = $segment.nominalSeconds
    text = $segment.text
    file = "audio/$fileName"
    durationMs = $durationMs
    words = @($script:words)
  })
  Write-Output ("{0,-14} {1,8} ms  {2} words" -f $segment.id, $durationMs, $script:words.Count)
}

$synth.Dispose()

$json = [pscustomobject]@{
  voice = $config.voice
  rate = $config.rate
  generatedAt = (Get-Date).ToString("s")
  segments = @($results)
} | ConvertTo-Json -Depth 6
Set-Content -Path (Join-Path $outDir "narration-words.json") -Value $json -Encoding UTF8
Write-Output "Wrote $outDir\narration-words.json"
