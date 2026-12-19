@echo off
rem Facebook Page sign-in for auto-upload (D-080). Uploads never go to Story.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\setup-facebook.ps1"
if errorlevel 1 pause
