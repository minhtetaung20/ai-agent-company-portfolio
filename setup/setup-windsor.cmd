@echo off
rem Windsor.ai API key for TikTok comment replies (D-105). The key is typed hidden and kept in Windows Credential Manager.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\setup-windsor.ps1"
if errorlevel 1 pause
