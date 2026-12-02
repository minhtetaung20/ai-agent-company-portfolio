# The automatic night run (D-071). Registers one Windows Task Scheduler task for this Windows user:
#   "AI Agents Company - night run": every day at the chosen time (default 20:00), first run 2026-12-05,
#   runs scripts\daily.ps1 -Unattended in a hidden window.
#   - Starts as soon as possible if the laptop was off or asleep at that time (a missed run catches up),
#     and tries again every hour until midnight if there was no internet.
#   - Wakes the laptop from sleep for it (not from shut down, and not with the lid closed on some laptops).
#   - Runs only when you are signed in to Windows (the draft video needs your screen session); never as admin.
#   - Runs at most once a day, on battery too, and is stopped if it takes longer than 2 hours.
# -Remove turns it off. -At "21:30" changes the time.
param([switch]$Remove, [string]$At = "20:00", [string]$From = "2026-12-05")

$ErrorActionPreference = "Stop"
$name = "AI Agents Company - night run"
$repo = Split-Path -Parent $PSScriptRoot

function Done([string]$message) {
  Write-Host $message
  Read-Host "Press Enter to close" | Out-Null
  exit 0
}

if ($Remove) {
  if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    Done "The automatic night run is turned off."
  }
  Done "The automatic night run was not turned on. Nothing changed."
}

if ($At -notmatch '^([01]\d|2[0-3]):[0-5]\d$') { Done "The time must look like 20:00. Nothing changed." }
$start = [datetime]::ParseExact("$From $At", "yyyy-MM-dd HH:mm", $null)
if ($start -lt (Get-Date)) { $start = [datetime]::ParseExact(((Get-Date).ToString("yyyy-MM-dd") + " $At"), "yyyy-MM-dd HH:mm", $null) }

$script = Join-Path $PSScriptRoot "daily.ps1"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument ("-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"" + $script + "`" -Unattended") -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Daily -At $start
# Tries again every hour until midnight if the internet was missing (the run itself does nothing twice a day).
$retry = New-ScheduledTaskTrigger -Once -At $start -RepetitionInterval (New-TimeSpan -Hours 1) -RepetitionDuration (New-TimeSpan -Hours 3)
$trigger.Repetition = $retry.Repetition
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "AI Agents Company: plans, writes and drafts the day's video, then sends it to Review. Never posts. See docs\DECISIONS.md D-071." -Force | Out-Null

Write-Host ("The automatic night run is on: every day at " + $At + ", first run " + $start.ToString("yyyy-MM-dd HH:mm") + ". Use remove-daily-task.cmd to turn it off.")
$answer = Read-Host "Type T and Enter to start one run now as a test (or just Enter to finish)"
if ($answer -eq "T" -or $answer -eq "t") {
  Start-ScheduledTask -TaskName $name
  Done "Test run started in the background. Its log: company\data\daily-runs\<today>.log"
}
Done "Done."
