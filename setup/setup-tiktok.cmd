@echo off
rem TikTok sign-in for TikTok inbox drafts (D-081). The password is typed only on TikTok's page.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\setup-tiktok.ps1"
if errorlevel 1 pause
