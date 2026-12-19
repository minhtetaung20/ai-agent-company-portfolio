@echo off
rem Turns off the automatic night run. Nothing else is changed or deleted.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\install-daily-task.ps1" -Remove
