@echo off
rem Runs the owner-approved script requests once, live. See docs\DECISIONS.md D-042.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\write-script.ps1"
