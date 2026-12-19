@echo off
rem Sets up phone notices: saves the Telegram bot token in Windows Credential Manager and sends a test message.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\setup-notify.ps1"
