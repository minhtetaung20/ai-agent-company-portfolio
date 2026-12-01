# Keeps the laptop awake (no sleep, screen stays on) while this window is open, so long jobs can finish.
# It does not change any Windows setting: close this window and normal sleep comes back.
# Closing the laptop lid can still put it to sleep.

Add-Type -Namespace Win32 -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
$ES_CONTINUOUS = [uint32]"0x80000000"
$ES_SYSTEM_REQUIRED = [uint32]"0x00000001"
$ES_DISPLAY_REQUIRED = [uint32]"0x00000002"
$repo = Split-Path -Parent $PSScriptRoot
$beat = Join-Path $repo "company\data\keep-awake.txt"
$Host.UI.RawUI.WindowTitle = "Keep awake - AI Agents Company"
Write-Host "The laptop will stay awake while this window is open."
Write-Host "Close this window to let it sleep normally again. (Closing the lid can still make it sleep.)"
while ($true) {
  [Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED -bor $ES_DISPLAY_REQUIRED) | Out-Null
  Set-Content -Path $beat -Value ("awake " + (Get-Date).ToString("yyyy-MM-dd HH:mm:ss"))
  Start-Sleep -Seconds 60
}
