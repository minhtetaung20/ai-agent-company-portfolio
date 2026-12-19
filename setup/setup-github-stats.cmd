@echo off
rem GitHub token for the channel numbers file (D-097). The token is typed hidden and kept in Windows Credential Manager.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\setup-github-stats.ps1"
if errorlevel 1 pause
