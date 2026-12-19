@echo off
rem YouTube sign-in for auto-upload and insights (D-080). The password is typed only on Google's page.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\setup-youtube.ps1"
if errorlevel 1 pause
