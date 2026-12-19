@echo off
rem Keeps the laptop awake while its window is open. Close the window to allow sleep again.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\keep-awake.ps1"
