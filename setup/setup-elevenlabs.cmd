@echo off
rem ElevenLabs voice for AI Atlas videos (D-085). The key is typed hidden and kept in Windows Credential Manager.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\setup-elevenlabs.ps1"
if errorlevel 1 pause
