@echo off
rem Opens one PowerShell window for one live text run. See docs\LIVE_RUN.md.
rem The key is typed hidden in that window, kept only in that window, and gone when it closes.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\start-live.ps1"
