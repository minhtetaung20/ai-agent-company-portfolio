# The automatic night run (D-071). Registers one Windows Task Scheduler task for this Windows user:
#   "AI Agents Company - night run": from 2026-12-05, every day from 15:00 it checks every 30 minutes until
#   midnight, and when you sign in to Windows, and runs scripts\daily.ps1 -Unattended in a hidden window.
#   The first check that finds the laptop on and online (phone hotspot) does the day's run; the others do
#   nothing (once a day). So no fixed home time is needed.
#   - Does not wake a sleeping laptop (checks every 30 minutes would drain the battery while you are out).
#   - Runs only when you are signed in to Windows (the draft video needs your screen session); never as admin.
#   - Runs at most once a day, on battery too, and is stopped if it takes longer than 2 hours.
# -Remove turns it off. -At "17:00" changes when the checks begin.
param([switch]$Remove, [string]$At = "15:00", [string]$From = "2026-12-05")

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
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument ("-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"" + $script + "`" -Unattended -FromHour " + [int]$At.Substring(0, 2)) -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Daily -At $start
# Checks again every 30 minutes until midnight (the run itself does nothing twice a day).
$hoursLeft = 24 - $start.Hour - ($start.Minute / 60)
$retry = New-ScheduledTaskTrigger -Once -At $start -RepetitionInterval (New-TimeSpan -Minutes 30) -RepetitionDuration (New-TimeSpan -Minutes ([int]($hoursLeft * 60) - 1))
$trigger.Repetition = $retry.Repetition
# Also when you sign in to Windows (the run itself waits for the time window).
$logon = New-ScheduledTaskTrigger -AtLogOn -User ([Security.Principal.WindowsIdentity]::GetCurrent().Name)
$triggers = @($trigger, $logon)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Description "AI Agents Company: plans, writes and drafts the day's video, then sends it to Review. Never posts. See docs\DECISIONS.md D-071." -Force | Out-Null

Write-Host ("The automatic run is on: once a day, at the first moment after " + $At + " that the laptop is on and online, starting " + $start.ToString("yyyy-MM-dd") + ". Use remove-daily-task.cmd to turn it off.")
$answer = Read-Host "Type T and Enter to start one run now as a test (or just Enter to finish)"
if ($answer -eq "T" -or $answer -eq "t") {
  Start-ScheduledTask -TaskName $name
  Done "Test run started in the background. Its log: company\data\daily-runs\<today>.log"
}
Done "Done."
