# The automatic night run (D-071). Registers one Windows Task Scheduler task for this Windows user:
#   "AI Agents Company - night run": from 2026-12-05, every day from 08:00 it checks every 30 minutes until
#   midnight, and when you sign in to Windows, and runs scripts\daily.ps1 -Unattended in a hidden window.
#   The first check that finds the laptop on and online (phone hotspot) does the day's run; the others do
#   nothing (once a day). So no fixed home time is needed.
#   - Does not wake a sleeping laptop (checks every 30 minutes would drain the battery while you are out).
#   - Runs only when you are signed in to Windows (the draft video needs your screen session); never as admin.
#   - Runs at most once a day, on battery too, and is stopped if it takes longer than 4 hours.
# It also registers "AI Agents Company - office" (D-077): when you sign in to Windows the office starts in the
#   background with no window (scripts\start-app.ps1 -Background), so the phone bot answers whenever the laptop
#   is on, and it is started again if it stops. It starts now too.
# -Remove turns both off. -At "10:00" changes when the checks begin.
param([switch]$Remove, [string]$At = "08:00", [string]$From = "2026-12-05")

$ErrorActionPreference = "Stop"
$name = "AI Agents Company - night run"
$officeName = "AI Agents Company - office"
$repo = Split-Path -Parent $PSScriptRoot

function Done([string]$message) {
  Write-Host $message
  Read-Host "Press Enter to close" | Out-Null
  exit 0
}

if ($Remove) {
  $removed = $false
  foreach ($task in @($name, $officeName)) {
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskName $task -Confirm:$false
      $removed = $true
    }
  }
  if ($removed) { Done "The automatic night run and the office start at sign-in are turned off. A running office keeps running until you close it or restart Windows." }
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
# And a minute after Windows connects to a network (D-081): when the phone hotspot comes back, the waiting
# night run starts at once instead of at the next half hour.
try {
  $eventClass = Get-CimClass -ClassName MSFT_TaskEventTrigger -Namespace Root/Microsoft/Windows/TaskScheduler
  $netTrigger = New-CimInstance -CimClass $eventClass -ClientOnly
  $netTrigger.Enabled = $true
  $netTrigger.Subscription = '<QueryList><Query Id="0" Path="Microsoft-Windows-NetworkProfile/Operational"><Select Path="Microsoft-Windows-NetworkProfile/Operational">*[System[(EventID=10000)]]</Select></Query></QueryList>'
  $netTrigger.Delay = "PT1M"
  $triggers += $netTrigger
} catch {
  Write-Host "(The start-on-network trigger could not be added; the 30-minute checks still work.)"
}
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 4) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Description "AI Agents Company: plans, writes and drafts the day's video, then sends it to Review. Never posts. See docs\DECISIONS.md D-071." -Force | Out-Null

# The office at sign-in (D-077): no time limit, one copy only.
$officeAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument ("-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"" + (Join-Path $PSScriptRoot "start-app.ps1") + "`" -Background") -WorkingDirectory $repo
$officeSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $officeName -Action $officeAction -Trigger $logon -Settings $officeSettings -Principal $principal -Description "AI Agents Company: starts the office in the background at sign-in so the phone bot answers. Never posts. See docs\DECISIONS.md D-077." -Force | Out-Null
Start-ScheduledTask -TaskName $officeName
Write-Host "The office now starts by itself (no window) when you sign in to Windows, and it is running now."

Write-Host ("The automatic run is on: once a day, at the first moment after " + $At + " that the laptop is on and online, starting " + $start.ToString("yyyy-MM-dd") + ". Use setup\remove-daily-task.cmd to turn it off.")
$answer = Read-Host "Type T and Enter to start one run now as a test (or just Enter to finish)"
if ($answer -eq "T" -or $answer -eq "t") {
  Start-ScheduledTask -TaskName $name
  Done "Test run started in the background. Its log: company\data\daily-runs\<today>.log"
}
Done "Done."
