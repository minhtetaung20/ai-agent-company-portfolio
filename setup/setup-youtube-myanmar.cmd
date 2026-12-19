@echo off
rem YouTube sign-in for the Myanmar Battle Atlas channel (D-081). The password is typed only on Google's page.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\setup-youtube.ps1" -Channel my
if errorlevel 1 pause
